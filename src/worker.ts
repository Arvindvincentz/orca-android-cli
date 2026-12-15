import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { CliStatus, CommandResult, SidecarInfo, SidecarName } from './protocol'

const HISTORY_KEY = 'history'
const MAX_HISTORY = 10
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

export function getAdbCandidates(): string[] {
  const isWin = process.platform === 'win32'
  const candidates = [isWin ? 'adb.exe' : 'adb']
  const sdkAdb = isWin
    ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Android', 'Sdk', 'platform-tools', 'adb.exe')
    : process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Android', 'sdk', 'platform-tools', 'adb')
      : join(homedir(), 'Android', 'Sdk', 'platform-tools', 'adb')
  if (existsSync(sdkAdb)) {
    candidates.push(sdkAdb)
  }
  return candidates
}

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
              'android CLI was not found on PATH or in the default install folder. Click "Install Android CLI" or run the installer.',
            notFound: true
          })
          return
        }

        const exitCode = typeof errWithCode.code === 'number' ? errWithCode.code : (errWithCode.status ?? 1)
        resolve({
          exitCode,
          stdout: out,
          stderr: err || error.message,
          notFound: false
        })
      }
    )
  })

async function runWithResolvedBinary(
  runner: CommandRunner,
  args: string[],
  options?: { cwd?: string; timeoutMs?: number }
): Promise<{ binary: string; output: ExecOutput }> {
  const candidates = getCliCandidates()
  let lastOutput: ExecOutput = {
    exitCode: null,
    stdout: '',
    stderr: 'android CLI not found.',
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

export function createDefaultSidecarController(): SidecarController {
  const procs = new Map<SidecarName, { proc: ChildProcess; port: number; error: string | null }>()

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
      const port = await findFreePort()
      const proc = spawn(binary, ['sidecar', 'run', name], {
        env: { ...process.env, ANTIGRAVITY_SIDECAR_WEB_PORT: String(port) },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      })
      const entry = { proc, port, error: null as string | null }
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
        procs.delete(name)
      })

      return toInfo(name)
    },
    stop: (name) => {
      const existing = procs.get(name)
      if (existing) {
        existing.proc.kill()
        procs.delete(name)
      }
      return toInfo(name)
    }
  }
}

export async function runOfficialInstaller(runner: CommandRunner = defaultCommandRunner): Promise<ExecOutput> {
  if (process.platform === 'win32') {
    const cmd = 'curl -fsSL https://dl.google.com/android/cli/latest/windows_x86_64/install.cmd -o "%TEMP%\\android-cli-install.cmd" && "%TEMP%\\android-cli-install.cmd"'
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

function isCommandResult(value: unknown): value is CommandResult {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (
    typeof record.id === 'string' &&
    typeof record.command === 'string' &&
    Array.isArray(record.args) &&
    typeof record.ranAt === 'number'
  )
}

async function readHistory(orca: OrcaWorkerApi): Promise<CommandResult[]> {
  const stored = await orca.storage.get(HISTORY_KEY)
  if (!Array.isArray(stored)) return []
  return stored.filter(isCommandResult).slice(0, MAX_HISTORY)
}

function invalidParams(message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string }
  err.code = 'invalid_params'
  return err
}

export function createWorker(
  runner: CommandRunner = defaultCommandRunner,
  sidecars: SidecarController = createDefaultSidecarController(),
  installer: () => Promise<ExecOutput> = () => runOfficialInstaller(runner)
) {
  return function activate(orca: OrcaWorkerApi): void {
    orca.panels.handle('cli.status', async (): Promise<CliStatus> => {
      const [{ binary, output: probe }, history] = await Promise.all([
        runWithResolvedBinary(runner, ['--version'], { timeoutMs: 5000 }),
        readHistory(orca)
      ])
      const versionLine = probe.stdout.trim().split(/\r?\n/)[0] || null
      return {
        available: !probe.notFound && probe.exitCode === 0,
        version: !probe.notFound && probe.exitCode === 0 ? versionLine : null,
        binary,
        lastCommand: history[0] ?? null,
        history,
        sidecars: sidecars.list()
      }
    })

    orca.panels.handle('cli.install', async (): Promise<CommandResult> => {
      const started = Date.now()
      const execResult = await installer()
      const durationMs = Math.max(0, Date.now() - started)

      const result: CommandResult = {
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

      const history = [result, ...(await readHistory(orca))].slice(0, MAX_HISTORY)
      await orca.storage.set(HISTORY_KEY, history)
      orca.panels.post('cli.executed', result)
      return result
    })

    orca.panels.handle('cli.run', async (input): Promise<CommandResult> => {
      if (!input || !Array.isArray(input.args) || input.args.length === 0) {
        throw invalidParams('cli.run requires a non-empty args array.')
      }
      const args = input.args.map((arg) => {
        if (typeof arg !== 'string' || arg.includes('\0')) {
          throw invalidParams('All command arguments must be valid strings.')
        }
        return arg
      })

      const started = Date.now()
      const { output: execResult } = await runWithResolvedBinary(runner, args, { cwd: input.cwd })
      const durationMs = Math.max(0, Date.now() - started)

      const result: CommandResult = {
        id: `${started}-${Math.random().toString(36).slice(2, 8)}`,
        command: `android ${args.join(' ')}`,
        args,
        exitCode: execResult.exitCode,
        stdout: truncateOutput(execResult.stdout),
        stderr: truncateOutput(execResult.stderr),
        durationMs,
        notFound: execResult.notFound,
        ranAt: started
      }

      const history = [result, ...(await readHistory(orca))].slice(0, MAX_HISTORY)
      await orca.storage.set(HISTORY_KEY, history)
      orca.panels.post('cli.executed', result)
      return result
    })

    orca.panels.handle('cli.clearHistory', async () => {
      await orca.storage.delete(HISTORY_KEY)
      return { ok: true }
    })

    orca.panels.handle('cli.devices', async (): Promise<CommandResult> => {
      const started = Date.now()
      const [adbRes, emuRes] = await Promise.all([
        runFirstFound(runner, getAdbCandidates(), ['devices', '-l'], { timeoutMs: 5000 }),
        runWithResolvedBinary(runner, ['emulator', 'list'], { timeoutMs: 8000 })
      ])
      const durationMs = Math.max(0, Date.now() - started)

      const sections: string[] = []
      const adbText = adbRes.output.stdout.trim()
      if (adbText) {
        sections.push(`Connected Devices (adb):\n${adbText}`)
      } else if (adbRes.output.notFound) {
        sections.push('Connected Devices (adb):\n(adb not found — check Android SDK platform-tools)')
      }

      const emuText = emuRes.output.stdout.trim()
      sections.push(`Emulators (AVDs):\n${emuText || '(no AVDs created)'}`)

      const result: CommandResult = {
        id: `${started}-${Math.random().toString(36).slice(2, 8)}`,
        command: 'adb devices -l && android emulator list',
        args: ['devices'],
        exitCode: emuRes.output.exitCode ?? adbRes.output.exitCode ?? 0,
        stdout: sections.join('\n\n'),
        stderr: [adbRes.output.stderr.trim(), emuRes.output.stderr.trim()].filter(Boolean).join('\n'),
        durationMs,
        notFound: emuRes.output.notFound && adbRes.output.notFound,
        ranAt: started
      }

      const history = [result, ...(await readHistory(orca))].slice(0, MAX_HISTORY)
      await orca.storage.set(HISTORY_KEY, history)
      orca.panels.post('cli.executed', result)
      return result
    })

    orca.panels.handle('device.hub', async () => {
      const { binary, output: probe } = await runWithResolvedBinary(runner, ['--version'], { timeoutMs: 10_000 })
      if (probe.notFound || probe.exitCode !== 0) {
        throw invalidParams('Android CLI is not ready. Install or update it first.')
      }
      const proc = spawn(binary, ['device', 'hub'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false
      })
      proc.unref()
      return { launched: true as const, message: 'Launched Android Device Hub window.' }
    })

    orca.panels.handle('sidecar.start', async (input): Promise<SidecarInfo> => {
      if (!input || (input.name !== 'device-hub' && input.name !== 'compose-preview')) {
        throw invalidParams('sidecar.start requires name "device-hub" or "compose-preview".')
      }
      const { binary, output: probe } = await runWithResolvedBinary(runner, ['--version'], { timeoutMs: 5000 })
      if (probe.notFound || probe.exitCode !== 0) {
        throw invalidParams('Android CLI is not installed yet. Install it first before starting a sidecar.')
      }
      return sidecars.start(input.name, binary)
    })

    orca.panels.handle('sidecar.stop', async (input): Promise<SidecarInfo> => {
      if (!input || (input.name !== 'device-hub' && input.name !== 'compose-preview')) {
        throw invalidParams('sidecar.stop requires name "device-hub" or "compose-preview".')
      }
      return sidecars.stop(input.name)
    })
  }
}

export default createWorker()
