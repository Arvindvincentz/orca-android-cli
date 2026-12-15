import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http'
import { connect as netConnect, createServer, type Socket } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib'
import type { OrcaWorkerApi } from 'orca/worker'
import type { CliStatus, CommandResult, DeviceInfo, SidecarInfo, SidecarName } from './protocol'

const MAX_OUTPUT_CHARS = 32_000
const DEFAULT_TIMEOUT_MS = 15_000
const INSTALL_TIMEOUT_MS = 120_000

const SIDECAR_TITLES: Record<SidecarName, string> = {
  'device-hub': 'Android Device Hub',
  'compose-preview': 'Android Compose Preview'
}

export type ExecOutput = {
  exitCode: number | null
  stdout: string
  stderr: string
  notFound: boolean
}

export type CommandRunner = (
  binary: string,
  args: string[],
  options?: { cwd?: string; timeoutMs?: number }
) => Promise<ExecOutput>

export type ScreenshotRunner = (adbBinary: string, deviceId: string) => Promise<Buffer>

export type SidecarController = {
  list: () => SidecarInfo[]
  start: (name: SidecarName, binary: string) => Promise<SidecarInfo>
  stop: (name: SidecarName) => SidecarInfo
}

function truncateOutput(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n... [truncated ${text.length - MAX_OUTPUT_CHARS} chars]`
}

export function getCliCandidates(): string[] {
  const isWin = process.platform === 'win32'
  const candidates = [isWin ? 'android.exe' : 'android']
  const installed = isWin
    ? join(homedir(), 'AppData', 'AndroidCLI', 'android.exe')
    : join(homedir(), '.local', 'bin', 'android')
  if (existsSync(installed)) {
    candidates.push(installed)
  }
  return candidates
}

// Why: the Orca CLI launcher (resources\bin\orca.exe) is a few hundred KB, while the Electron
// desktop app (Orca.exe in the install root) is >100 MB. Both share the name "orca.exe" on
// Windows (case-insensitive), so we use size to make sure we never pick the GUI binary.
const MAX_ORCA_CLI_BYTES = 20 * 1024 * 1024

function isOrcaCliLauncher(path: string): boolean {
  try {
    const stat = statSync(path)
    return stat.isFile() && stat.size < MAX_ORCA_CLI_BYTES
  } catch {
    return false
  }
}

export function getOrcaCandidates(): string[] {
  if (process.platform !== 'win32') {
    return ['orca']
  }
  // Why: the plugin host's cwd is Orca's install dir, which contains the Electron app Orca.exe.
  // libuv searches the cwd before PATH, so a bare "orca.exe" resolved to the GUI app and failed
  // with "[single-instance] Another Orca instance is already running". Prefer absolute paths.
  const candidates: string[] = []
  const seen = new Set<string>()
  const add = (path: string): void => {
    const key = path.toLowerCase()
    if (seen.has(key) || !isOrcaCliLauncher(path)) return
    seen.add(key)
    candidates.push(path)
  }

  const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  const roots = [join(local, 'Programs', 'Orca'), join(local, 'Programs', 'orca')]
  if (process.env.ProgramFiles) roots.push(join(process.env.ProgramFiles, 'Orca'))
  for (const root of roots) {
    add(join(root, 'resources', 'bin', 'orca.exe'))
  }
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    const trimmed = dir.trim().replace(/^"|"$/g, '')
    if (trimmed) add(join(trimmed, 'orca.exe'))
  }
  // Last resort only. Callers must run it from a neutral cwd (see orca.openTab) so the cwd
  // lookup cannot resolve to the desktop app.
  candidates.push('orca.exe')
  return candidates
}

export function getAdbCandidates(): string[] {
  const isWin = process.platform === 'win32'
  const candidates = [isWin ? 'adb.exe' : 'adb']
  const sdkAdb = isWin
    ? join(
        process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'),
        'Android',
        'Sdk',
        'platform-tools',
        'adb.exe'
      )
    : process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Android', 'sdk', 'platform-tools', 'adb')
      : join(homedir(), 'Android', 'Sdk', 'platform-tools', 'adb')
  if (existsSync(sdkAdb)) {
    candidates.push(sdkAdb)
  }
  return candidates
}

export const defaultCommandRunner: CommandRunner = (binary, args, options) =>
  new Promise((resolve) => {
    execFile(
      binary,
      args,
      {
        cwd: options?.cwd || undefined,
        timeout: options?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
        windowsHide: true
      },
      (error, stdout, stderr) => {
        const out = typeof stdout === 'string' ? stdout : String(stdout ?? '')
        const err = typeof stderr === 'string' ? stderr : String(stderr ?? '')

        if (!error) {
          resolve({ exitCode: 0, stdout: out, stderr: err, notFound: false })
          return
        }

        const errWithCode = error as NodeJS.ErrnoException & { status?: number | null }
        if (errWithCode.code === 'ENOENT') {
          resolve({
            exitCode: null,
            stdout: '',
            stderr:
              'android CLI was not found on PATH or in the default install folder. Click "Install Android CLI".',
            notFound: true
          })
          return
        }

        const exitCode =
          typeof errWithCode.code === 'number' ? errWithCode.code : (errWithCode.status ?? 1)
        resolve({
          exitCode,
          stdout: out,
          stderr: err || error.message,
          notFound: false
        })
      }
    )
  })

export const defaultScreenshotRunner: ScreenshotRunner = (adbBinary, deviceId) =>
  new Promise((resolve, reject) => {
    execFile(
      adbBinary,
      ['-s', deviceId, 'exec-out', 'screencap', '-p'],
      { encoding: 'buffer', maxBuffer: 20 * 1024 * 1024, timeout: 10_000, windowsHide: true },
      (error, stdout) => {
        if (error) {
          reject(error)
          return
        }
        resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout))
      }
    )
  })

async function runFirstFound(
  runner: CommandRunner,
  candidates: string[],
  args: string[],
  options?: { cwd?: string; timeoutMs?: number }
): Promise<{ binary: string; output: ExecOutput }> {
  let lastOutput: ExecOutput = {
    exitCode: null,
    stdout: '',
    stderr: 'Command not found.',
    notFound: true
  }
  for (const candidate of candidates) {
    const output = await runner(candidate, args, options)
    if (!output.notFound) {
      return { binary: candidate, output }
    }
    lastOutput = output
  }
  return { binary: candidates[0] ?? 'android', output: lastOutput }
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Failed to allocate port')))
        return
      }
      const { port } = address
      server.close((err) => {
        if (err) reject(err)
        else resolve(port)
      })
    })
  })
}

function waitForHttpReady(url: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve, reject) => {
    const attempt = async () => {
      try {
        const res = await fetch(url)
        if (res.ok || res.status < 500) {
          resolve()
          return
        }
      } catch {
        // Server not listening yet
      }
      if (Date.now() >= deadline) {
        reject(new Error(`Timed out waiting for sidecar at ${url}`))
        return
      }
      setTimeout(attempt, 150)
    }
    void attempt()
  })
}

function killTree(proc: ChildProcess): void {
  if (process.platform === 'win32' && proc.pid) {
    execFile('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true }, () => {})
    return
  }
  proc.kill()
}

const DEVICE_HUB_COPY_SCRIPT = `<script>
(() => {
  if (window.__orcaCopyScreenshotInstalled) return;
  window.__orcaCopyScreenshotInstalled = true;

  const BTN_ID = 'orca-copy-screenshot-btn';

  function getSerialFromContext(anchor) {
    const keys = ['serial', 'device', 'deviceId', 'udid'];
    const sources = [window.location.search];
    const hashIdx = window.location.hash.indexOf('?');
    if (hashIdx !== -1) sources.push(window.location.hash.slice(hashIdx));
    for (const raw of sources) {
      try {
        const params = new URLSearchParams(raw);
        for (const k of keys) {
          const val = params.get(k);
          if (val && val.trim()) return val.trim();
        }
      } catch {}
    }
    const candidates = [anchor, document.querySelector('[data-serial]'), document.querySelector('[data-device-id]')];
    for (const el of candidates) {
      if (!el) continue;
      const s = el.getAttribute('data-serial') || el.getAttribute('data-device-id');
      if (s && s.trim()) return s.trim();
    }
    return undefined;
  }

  function findDeviceAnchor() {
    const selectors = [
      'header select',
      'header [role="combobox"]',
      'header [aria-haspopup]',
      '[role="toolbar"] select',
      '[role="toolbar"] [role="combobox"]',
      '[role="toolbar"] [aria-haspopup]',
      'select',
      '[role="combobox"]',
      '[aria-haspopup="listbox"]',
      '[aria-haspopup="menu"]',
      'header button',
      '[role="toolbar"] button',
      'button'
    ];
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const el of nodes) {
        if (el.id === BTN_ID) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (rect.top > 120 || rect.left > window.innerWidth * 0.75) continue;
        const aria = (el.getAttribute('aria-label') || '').toLowerCase();
        if (aria.includes('back') || aria.includes('close')) continue;
        const text = (el.textContent || '').trim();
        if (sel.endsWith('button') && text.length < 2) continue;
        return el;
      }
    }
    return null;
  }

  async function captureVisibleMirrorBlob() {
    const media = Array.from(document.querySelectorAll('canvas, img'))
      .map((el) => ({ el, rect: el.getBoundingClientRect() }))
      .filter(({ rect }) => rect.width > 50 && rect.height > 50)
      .sort((a, b) => (b.rect.width * b.rect.height) - (a.rect.width * a.rect.height))[0];

    if (!media) {
      throw new Error('No visible device mirror canvas or image found.');
    }

    const { el } = media;
    if (el.tagName === 'CANVAS') {
      return new Promise((resolve, reject) => {
        el.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Failed to export mirror canvas as PNG.'));
        }, 'image/png');
      });
    }

    const width = el.naturalWidth || Math.round(media.rect.width);
    const height = el.naturalHeight || Math.round(media.rect.height);
    const offscreen = document.createElement('canvas');
    offscreen.width = width;
    offscreen.height = height;
    const ctx = offscreen.getContext('2d');
    if (!ctx) throw new Error('Could not create 2D canvas context.');
    ctx.drawImage(el, 0, 0, width, height);
    return new Promise((resolve, reject) => {
      offscreen.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to export mirror image as PNG.'));
      }, 'image/png');
    });
  }

  async function handleCopyClick(btn, anchor) {
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = 'Copying...';
    btn.removeAttribute('title');

    let resetDelay = 2000;
    try {
      const serial = getSerialFromContext(anchor);
      const res = await fetch('/__orca/copy-screenshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(serial ? { serial } : {})
      });
      const data = await res.json().catch(() => ({ ok: false, error: 'Invalid server response' }));

      if (data && data.ok) {
        btn.textContent = 'Copied!';
      } else if (data && data.fallbackCanvas) {
        if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
          throw new Error(data.error || 'Clipboard image API unavailable in browser.');
        }
        const blob = await captureVisibleMirrorBlob();
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        btn.textContent = 'Copied!';
      } else {
        throw new Error((data && data.error) || 'Failed to copy screenshot.');
      }
    } catch (err) {
      resetDelay = 2500;
      btn.textContent = 'Failed';
      btn.title = err instanceof Error ? err.message : String(err);
    } finally {
      btn.disabled = false;
      window.setTimeout(() => {
        if (document.body.contains(btn)) {
          btn.textContent = 'Copy Screenshot';
        }
      }, resetDelay);
    }
  }

  function ensureButton() {
    if (document.getElementById(BTN_ID)) return;
    const anchor = findDeviceAnchor();
    if (!anchor) return;

    const btn = document.createElement('button');
    btn.id = BTN_ID;
    btn.type = 'button';
    btn.textContent = 'Copy Screenshot';
    btn.style.cssText = [
      'display:inline-flex',
      'align-items:center',
      'gap:6px',
      'margin-left:8px',
      'padding:4px 10px',
      'border-radius:6px',
      'border:1px solid rgba(128,128,128,0.35)',
      'background:rgba(128,128,128,0.14)',
      'color:inherit',
      'font:inherit',
      'font-size:12px',
      'font-weight:500',
      'line-height:1.4',
      'cursor:pointer',
      'white-space:nowrap',
      'flex-shrink:0'
    ].join(';');
    btn.addEventListener('click', () => void handleCopyClick(btn, anchor));
    anchor.insertAdjacentElement('afterend', btn);
  }

  const observer = new MutationObserver(() => ensureButton());
  const start = () => {
    ensureButton();
    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true });
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
</script>`

export function injectScriptIntoHtml(html: string): string {
  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, () => `${DEVICE_HUB_COPY_SCRIPT}</body>`)
  }
  return `${html}${DEVICE_HUB_COPY_SCRIPT}`
}

async function readJsonBody(req: IncomingMessage, maxBytes = 65_536): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) {
      throw new Error('Request body too large.')
    }
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  const parsed: unknown = JSON.parse(text)
  return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
}

async function resolveSingleOnlineSerial(
  runner: CommandRunner
): Promise<{ serial: string | null; error: string | null }> {
  const adbRes = await runFirstFound(runner, getAdbCandidates(), ['devices'], { timeoutMs: 4000 })
  if (adbRes.output.notFound || adbRes.output.exitCode !== 0) {
    return { serial: null, error: 'adb not found or failed.' }
  }
  const onlineSerials = adbRes.output.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('List of devices'))
    .map((l) => l.split(/\s+/))
    .filter((parts) => Boolean(parts[0]) && parts[1] === 'device')
    .map((parts) => parts[0])

  if (onlineSerials.length === 1) {
    return { serial: onlineSerials[0], error: null }
  }
  return {
    serial: null,
    error:
      onlineSerials.length === 0
        ? 'No online adb device found.'
        : `Multiple online adb devices (${onlineSerials.length}) found.`
  }
}

export async function copyScreenshotToClipboard(
  deviceId: string,
  runner: CommandRunner = defaultCommandRunner,
  screenshotter: ScreenshotRunner = defaultScreenshotRunner
): Promise<{ copied: true; bytes: number }> {
  const adbRes = await runFirstFound(runner, getAdbCandidates(), ['version'], {
    timeoutMs: 3000
  })
  if (adbRes.output.notFound) {
    throw invalidParams('adb not found. Check Android SDK platform-tools.')
  }
  const pngBuffer = await screenshotter(adbRes.binary, deviceId)
  const tempPath = join(tmpdir(), `orca-android-shot-${Date.now()}.png`)
  writeFileSync(tempPath, pngBuffer)
  try {
    if (process.platform === 'win32') {
      const escaped = tempPath.replace(/'/g, "''")
      const ps = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $img = [System.Drawing.Image]::FromFile('${escaped}'); [System.Windows.Forms.Clipboard]::SetImage($img); $img.Dispose()`
      const res = await runner('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], {
        timeoutMs: 8000
      })
      if (res.notFound || res.exitCode !== 0) {
        throw invalidParams(res.stderr.trim() || 'Failed to copy screenshot to clipboard.')
      }
    } else if (process.platform === 'darwin') {
      const escaped = tempPath.replace(/"/g, '\\"')
      const res = await runner(
        'osascript',
        ['-e', `set the clipboard to (read (POSIX file "${escaped}") as «class PNGf»)`],
        { timeoutMs: 8000 }
      )
      if (res.notFound || res.exitCode !== 0) {
        throw invalidParams(res.stderr.trim() || 'Failed to copy screenshot to clipboard.')
      }
    } else {
      const res = await runner(
        'sh',
        ['-c', `wl-copy < "${tempPath}" || xclip -selection clipboard -t image/png -i "${tempPath}"`],
        { timeoutMs: 8000 }
      )
      if (res.notFound || res.exitCode !== 0) {
        throw invalidParams(res.stderr.trim() || 'Failed to copy screenshot to clipboard.')
      }
    }
  } finally {
    try {
      unlinkSync(tempPath)
    } catch {
      // ignore cleanup failure
    }
  }
  return { copied: true as const, bytes: pngBuffer.length }
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(payload.length),
    'cache-control': 'no-store'
  })
  res.end(payload)
}

function decompressBody(buf: Buffer, encoding: string | undefined): Buffer {
  const enc = (encoding ?? '').toLowerCase().trim()
  if (!enc || enc === 'identity') return buf
  if (enc === 'gzip') return gunzipSync(buf)
  if (enc === 'deflate') return inflateSync(buf)
  if (enc === 'br') return brotliDecompressSync(buf)
  return buf
}

// Why: the Device Hub sidecar rejects any request (including the WebSocket upgrade) whose Origin
// does not match its own loopback address with 403. Browsers send Origin = the proxy's address,
// so Host, Origin and Referer must be rewritten to the upstream sidecar's address.
export function rewriteProxyHeader(key: string, value: string, targetPort: number): string {
  const name = key.toLowerCase()
  if (name === 'host') return `127.0.0.1:${targetPort}`
  if (name === 'origin' && value && value !== 'null') return `http://127.0.0.1:${targetPort}`
  if (name === 'referer' && value) {
    try {
      const u = new URL(value)
      return `http://127.0.0.1:${targetPort}${u.pathname}${u.search}`
    } catch {
      return value
    }
  }
  return value
}

export function createDeviceHubProxy(
  targetPort: number,
  options?: { runner?: CommandRunner; screenshotter?: ScreenshotRunner }
): Promise<{ port: number; close: () => Promise<void> }> {
  const runner = options?.runner ?? defaultCommandRunner
  const screenshotter = options?.screenshotter ?? defaultScreenshotRunner

  return new Promise((resolve, reject) => {
    const server = createHttpServer(async (req, res) => {
      const reqPath = req.url ?? '/'
      if (req.method === 'POST' && (reqPath === '/__orca/copy-screenshot' || reqPath.startsWith('/__orca/copy-screenshot?'))) {
        try {
          const body = await readJsonBody(req)
          let serial = typeof body.serial === 'string' && body.serial.trim() ? body.serial.trim() : null
          if (!serial) {
            const resolved = await resolveSingleOnlineSerial(runner)
            if (!resolved.serial) {
              sendJson(res, 200, {
                ok: false,
                fallbackCanvas: true,
                error: resolved.error ?? 'Could not determine target device.'
              })
              return
            }
            serial = resolved.serial
          }
          const result = await copyScreenshotToClipboard(serial, runner, screenshotter)
          sendJson(res, 200, { ok: true, bytes: result.bytes, serial })
        } catch (err) {
          sendJson(res, 200, {
            ok: false,
            error: err instanceof Error ? err.message : String(err)
          })
        }
        return
      }

      const headers: IncomingHttpHeaders = { ...req.headers, 'accept-encoding': 'identity' }
      for (const key of Object.keys(headers)) {
        const raw = headers[key]
        if (typeof raw === 'string') {
          headers[key] = rewriteProxyHeader(key, raw, targetPort)
        }
      }
      headers.host = `127.0.0.1:${targetPort}`

      const proxyReq = httpRequest(
        {
          hostname: '127.0.0.1',
          port: targetPort,
          method: req.method,
          path: reqPath,
          headers,
          agent: false
        },
        (proxyRes) => {
          const contentType = String(proxyRes.headers['content-type'] ?? '').toLowerCase()
          if (contentType.includes('text/html')) {
            const chunks: Buffer[] = []
            proxyRes.on('data', (chunk) => {
              chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
            })
            proxyRes.on('end', () => {
              try {
                const raw = Buffer.concat(chunks)
                const encodingHeader = Array.isArray(proxyRes.headers['content-encoding'])
                  ? proxyRes.headers['content-encoding'][0]
                  : proxyRes.headers['content-encoding']
                const decoded = decompressBody(raw, encodingHeader)
                const injected = Buffer.from(injectScriptIntoHtml(decoded.toString('utf8')), 'utf8')
                const outHeaders: IncomingHttpHeaders = { ...proxyRes.headers }
                delete outHeaders['content-encoding']
                delete outHeaders['transfer-encoding']
                outHeaders['content-length'] = String(injected.length)
                res.writeHead(proxyRes.statusCode ?? 200, outHeaders)
                res.end(injected)
              } catch (err) {
                if (!res.headersSent) {
                  res.writeHead(502)
                  res.end(err instanceof Error ? err.message : 'Proxy HTML error')
                } else {
                  res.destroy()
                }
              }
            })
            return
          }

          res.writeHead(proxyRes.statusCode ?? 200, proxyRes.headers)
          proxyRes.pipe(res)
        }
      )

      proxyReq.on('error', () => {
        if (!res.headersSent) {
          res.writeHead(502)
          res.end('Bad Gateway')
        } else {
          res.destroy()
        }
      })

      req.on('aborted', () => {
        proxyReq.destroy()
      })

      req.pipe(proxyReq)
    })

    const upgradeSockets = new Set<Socket>()

    server.on('upgrade', (req, clientSocket: Socket, head) => {
      upgradeSockets.add(clientSocket)
      // Why: a tunnelled WebSocket must never hit an idle/keep-alive timeout, and small frames
      // (control messages, input events) must not be delayed by Nagle.
      clientSocket.setTimeout(0)
      clientSocket.setNoDelay(true)
      clientSocket.setKeepAlive(true, 30_000)
      const upstream = netConnect({ host: '127.0.0.1', port: targetPort }, () => {
        upstream.setNoDelay(true)
        const lines: string[] = [`${req.method ?? 'GET'} ${req.url ?? '/'} HTTP/${req.httpVersion}`]
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          const key = req.rawHeaders[i]
          const val = req.rawHeaders[i + 1] ?? ''
          lines.push(`${key}: ${rewriteProxyHeader(key, val, targetPort)}`)
        }
        lines.push('', '')
        upstream.write(lines.join('\r\n'))
        if (head.length > 0) upstream.write(head)
        upstream.pipe(clientSocket)
        clientSocket.pipe(upstream)
      })
      upstream.setTimeout(0)
      upgradeSockets.add(upstream)

      const cleanup = () => {
        upgradeSockets.delete(upstream)
        upgradeSockets.delete(clientSocket)
        upstream.destroy()
        clientSocket.destroy()
      }
      upstream.on('error', cleanup)
      upstream.on('close', cleanup)
      clientSocket.on('error', cleanup)
      clientSocket.on('close', cleanup)
    })

    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Failed to bind Device Hub proxy port')))
        return
      }
      resolve({
        port: address.port,
        close: () =>
          new Promise<void>((resClose) => {
            for (const sock of upgradeSockets) {
              sock.destroy()
            }
            upgradeSockets.clear()
            server.closeAllConnections?.()
            server.close(() => resClose())
          })
      })
    })
  })
}

export function createDefaultSidecarController(options?: {
  runner?: CommandRunner
  screenshotter?: ScreenshotRunner
}): SidecarController {
  const procs = new Map<
    SidecarName,
    {
      proc: ChildProcess
      port: number
      proxy: { port: number; close: () => Promise<void> } | null
      error: string | null
    }
  >()

  const cleanupAll = () => {
    for (const [name, entry] of procs.entries()) {
      void entry.proxy?.close()
      killTree(entry.proc)
      procs.delete(name)
    }
  }
  process.once('exit', cleanupAll)

  const toInfo = (name: SidecarName): SidecarInfo => {
    const entry = procs.get(name)
    return {
      name,
      title: SIDECAR_TITLES[name],
      running: Boolean(entry && entry.proc.exitCode === null && !entry.proc.killed),
      url: entry ? `http://127.0.0.1:${entry.port}` : null,
      port: entry ? entry.port : null,
      error: entry?.error ?? null
    }
  }

  return {
    list: () => (['device-hub', 'compose-preview'] as SidecarName[]).map(toInfo),
    start: async (name, binary) => {
      const existing = procs.get(name)
      if (existing && existing.proc.exitCode === null && !existing.proc.killed) {
        return toInfo(name)
      }
      const targetPort = await findFreePort()
      const proc = spawn(binary, ['sidecar', 'run', name], {
        env: { ...process.env, ANTIGRAVITY_SIDECAR_WEB_PORT: String(targetPort) },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      })
      const entry = {
        proc,
        port: targetPort,
        proxy: null as { port: number; close: () => Promise<void> } | null,
        error: null as string | null
      }
      procs.set(name, entry)

      proc.on('error', (err) => {
        entry.error = err.message
      })
      proc.stderr?.on('data', (chunk) => {
        const msg = chunk.toString().trim()
        if (msg) entry.error = msg.slice(-400)
      })
      proc.on('exit', (code) => {
        if (code !== 0 && code !== null && !entry.error) {
          entry.error = `Sidecar exited with code ${code}`
        }
        void entry.proxy?.close()
        procs.delete(name)
      })

      try {
        await waitForHttpReady(`http://127.0.0.1:${targetPort}/`, 12_000)
        if (name === 'device-hub') {
          const proxy = await createDeviceHubProxy(targetPort, options)
          entry.proxy = proxy
          entry.port = proxy.port
        }
      } catch (err) {
        const detail = entry.error
        void entry.proxy?.close()
        killTree(proc)
        procs.delete(name)
        throw new Error(detail || (err instanceof Error ? err.message : 'Sidecar failed to start.'))
      }
      return toInfo(name)
    },
    stop: (name) => {
      const existing = procs.get(name)
      if (existing) {
        void existing.proxy?.close()
        killTree(existing.proc)
        procs.delete(name)
      }
      return toInfo(name)
    }
  }
}

export async function runOfficialInstaller(
  runner: CommandRunner = defaultCommandRunner
): Promise<ExecOutput> {
  if (process.platform === 'win32') {
    const cmd =
      'curl -fsSL https://dl.google.com/android/cli/latest/windows_x86_64/install.cmd -o "%TEMP%\\android-cli-install.cmd" && "%TEMP%\\android-cli-install.cmd"'
    return runner('cmd.exe', ['/d', '/s', '/c', cmd], { timeoutMs: INSTALL_TIMEOUT_MS })
  }
  const archPath =
    process.platform === 'darwin'
      ? process.arch === 'arm64'
        ? 'darwin_arm64'
        : 'darwin_x86_64'
      : 'linux_x86_64'
  const sh = `curl -fsSL https://dl.google.com/android/cli/latest/${archPath}/install.sh | bash`
  return runner('bash', ['-c', sh], { timeoutMs: INSTALL_TIMEOUT_MS })
}

export async function discoverDevices(
  runner: CommandRunner,
  cliAvailable: boolean
): Promise<DeviceInfo[]> {
  const devices: DeviceInfo[] = []
  const adbRes = await runFirstFound(runner, getAdbCandidates(), ['devices', '-l'], {
    timeoutMs: 4000
  })

  if (!adbRes.output.notFound && adbRes.output.exitCode === 0) {
    const lines = adbRes.output.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('List of devices'))

    const onlineSerials: Array<{ serial: string; modelHint: string }> = []
    for (const line of lines) {
      const parts = line.split(/\s+/)
      const serial = parts[0]
      const state = parts[1]
      if (!serial || state !== 'device') continue
      const modelToken = parts.find((p) => p.startsWith('model:'))
      const modelHint = modelToken ? modelToken.slice(6).replace(/_/g, ' ') : serial
      onlineSerials.push({ serial, modelHint })
    }

    const detailed = await Promise.all(
      onlineSerials.map(async ({ serial, modelHint }): Promise<DeviceInfo> => {
        const isEmulator = serial.startsWith('emulator-')
        const [modelRes, relRes, sdkRes, abiRes] = await Promise.all([
          runner(adbRes.binary, ['-s', serial, 'shell', 'getprop', 'ro.product.model'], { timeoutMs: 2500 }),
          runner(adbRes.binary, ['-s', serial, 'shell', 'getprop', 'ro.build.version.release'], { timeoutMs: 2500 }),
          runner(adbRes.binary, ['-s', serial, 'shell', 'getprop', 'ro.build.version.sdk'], { timeoutMs: 2500 }),
          runner(adbRes.binary, ['-s', serial, 'shell', 'getprop', 'ro.product.cpu.abi'], { timeoutMs: 2500 })
        ])
        const model = modelRes.stdout.trim()
        const release = relRes.stdout.trim()
        const sdk = sdkRes.stdout.trim()
        const abi = abiRes.stdout.trim()
        const shortAbi = abi ? (abi.startsWith('arm64') ? 'arm64' : abi) : 'unknown'
        return {
          id: serial,
          name: model || modelHint,
          androidVersion: release ? `Android ${release}` : 'Android',
          apiLevel: sdk || '?',
          abi: shortAbi,
          kind: isEmulator ? 'Emulator' : 'Physical',
          online: true
        }
      })
    )
    devices.push(...detailed)
  }

  if (cliAvailable) {
    const emuRes = await runFirstFound(runner, getCliCandidates(), ['emulator', 'list'], {
      timeoutMs: 5000
    })
    if (!emuRes.output.notFound && emuRes.output.exitCode === 0) {
      const avds = emuRes.output.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('INFO'))
      for (const avd of avds) {
        if (!devices.some((d) => d.name === avd || d.id === avd)) {
          devices.push({
            id: avd,
            name: avd,
            androidVersion: 'AVD',
            apiLevel: '-',
            abi: '-',
            kind: 'Emulator',
            online: false
          })
        }
      }
    }
  }

  return devices
}

function invalidParams(message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string }
  err.code = 'invalid_params'
  return err
}

export function createWorker(
  runner: CommandRunner = defaultCommandRunner,
  sidecars?: SidecarController,
  installer: () => Promise<ExecOutput> = () => runOfficialInstaller(runner),
  screenshotter: ScreenshotRunner = defaultScreenshotRunner
) {
  const resolvedSidecars = sidecars ?? createDefaultSidecarController({ runner, screenshotter })
  return function activate(_orca: OrcaWorkerApi): void {
    _orca.panels.handle('cli.status', async (): Promise<CliStatus> => {
      const { binary, output: probe } = await runFirstFound(
        runner,
        getCliCandidates(),
        ['--version'],
        { timeoutMs: 8000 }
      )
      const available = !probe.notFound && probe.exitCode === 0
      const versionLine = available ? probe.stdout.trim().split(/\r?\n/)[0] || null : null
      const devices = await discoverDevices(runner, available)

      return {
        available,
        version: versionLine,
        binary,
        devices,
        sidecars: resolvedSidecars.list()
      }
    })

    _orca.panels.handle('cli.install', async (): Promise<CommandResult> => {
      const started = Date.now()
      const execResult = await installer()
      const durationMs = Math.max(0, Date.now() - started)

      return {
        id: `${started}-${Math.random().toString(36).slice(2, 8)}`,
        command: 'install android cli',
        args: ['install'],
        exitCode: execResult.exitCode,
        stdout: truncateOutput(execResult.stdout),
        stderr: truncateOutput(execResult.stderr),
        durationMs,
        notFound: execResult.notFound,
        ranAt: started
      }
    })

    _orca.panels.handle('device.hub', async () => {
      const { binary, output: probe } = await runFirstFound(
        runner,
        getCliCandidates(),
        ['--version'],
        { timeoutMs: 8000 }
      )
      if (probe.notFound || probe.exitCode !== 0) {
        throw invalidParams('Android CLI is not ready. Install or update it first.')
      }
      const proc = spawn(binary, ['device', 'hub'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      })
      proc.on('error', () => {
        // Surfaced by the next cli.status probe; avoid an unhandled 'error' event.
      })
      proc.unref()
      return { launched: true as const, message: 'Launched Android Device Hub window.' }
    })

    _orca.panels.handle('device.screenshot', async (input) => {
      if (!input || typeof input.deviceId !== 'string' || !input.deviceId.trim()) {
        throw invalidParams('device.screenshot requires a deviceId.')
      }
      const adbRes = await runFirstFound(runner, getAdbCandidates(), ['version'], {
        timeoutMs: 3000
      })
      if (adbRes.output.notFound) {
        throw invalidParams('adb not found. Check Android SDK platform-tools.')
      }
      const pngBuffer = await screenshotter(adbRes.binary, input.deviceId.trim())
      return { dataUrl: `data:image/png;base64,${pngBuffer.toString('base64')}` }
    })

    _orca.panels.handle('device.copyScreenshot', async (input) => {
      if (!input || typeof input.deviceId !== 'string' || !input.deviceId.trim()) {
        throw invalidParams('device.copyScreenshot requires a deviceId.')
      }
      return copyScreenshotToClipboard(input.deviceId.trim(), runner, screenshotter)
    })

    _orca.panels.handle('emulator.start', async (input) => {
      if (!input || typeof input.name !== 'string' || !input.name.trim()) {
        throw invalidParams('emulator.start requires an AVD name.')
      }
      const { binary, output: probe } = await runFirstFound(
        runner,
        getCliCandidates(),
        ['--version'],
        { timeoutMs: 8000 }
      )
      if (probe.notFound || probe.exitCode !== 0) {
        throw invalidParams('Android CLI is not ready.')
      }
      const proc = spawn(binary, ['emulator', 'start', input.name.trim()], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      })
      proc.on('error', () => {
        // Surfaced by the next cli.status probe; avoid an unhandled 'error' event.
      })
      proc.unref()
      return { started: true as const, name: input.name.trim() }
    })

    _orca.panels.handle('sidecar.start', async (input): Promise<SidecarInfo> => {
      if (!input || (input.name !== 'device-hub' && input.name !== 'compose-preview')) {
        throw invalidParams('sidecar.start requires name "device-hub" or "compose-preview".')
      }
      const { binary, output: probe } = await runFirstFound(
        runner,
        getCliCandidates(),
        ['--version'],
        { timeoutMs: 8000 }
      )
      if (probe.notFound || probe.exitCode !== 0) {
        throw invalidParams('Android CLI is not installed yet. Install it first.')
      }
      return resolvedSidecars.start(input.name, binary)
    })

    _orca.panels.handle('sidecar.stop', async (input): Promise<SidecarInfo> => {
      if (!input || (input.name !== 'device-hub' && input.name !== 'compose-preview')) {
        throw invalidParams('sidecar.stop requires name "device-hub" or "compose-preview".')
      }
      return resolvedSidecars.stop(input.name)
    })

    _orca.panels.handle('orca.openTab', async (input) => {
      if (!input || typeof input.url !== 'string' || !/^https?:\/\/(127\.0\.0\.1|localhost):\d+/.test(input.url)) {
        throw invalidParams('orca.openTab requires a localhost http(s) URL.')
      }
      const { output } = await runFirstFound(
        runner,
        getOrcaCandidates(),
        ['tab', 'create', '--url', input.url, '--split', 'right'],
        { timeoutMs: 8000 }
      )
      if (output.notFound || output.exitCode !== 0) {
        throw invalidParams(output.stderr.trim() || 'Could not open Orca internal browser tab.')
      }
      return { opened: true as const }
    })
  }
}

export default createWorker()
