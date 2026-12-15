import { createServer as createHttpServer } from 'node:http'
import { connect as netConnect } from 'node:net'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { createDeviceHubProxy, createWorker } from './worker'

test('cli.status discovers connected physical device and offline AVD', async () => {
  const host = mockHost()
  const workerModule = {
    default: createWorker(async (binary, args) => {
      if (binary.toLowerCase().includes('adb')) {
        if (args[0] === 'devices') {
          return {
            exitCode: 0,
            stdout: 'List of devices attached\nBRP123\tdevice model:BRP_NX1\n',
            stderr: '',
            notFound: false
          }
        }
        const prop = args[args.length - 1]
        if (prop === 'ro.product.model') return { exitCode: 0, stdout: 'BRP NX1\n', stderr: '', notFound: false }
        if (prop === 'ro.build.version.release') return { exitCode: 0, stdout: '16\n', stderr: '', notFound: false }
        if (prop === 'ro.build.version.sdk') return { exitCode: 0, stdout: '36\n', stderr: '', notFound: false }
        if (prop === 'ro.product.cpu.abi') return { exitCode: 0, stdout: 'arm64-v8a\n', stderr: '', notFound: false }
        return { exitCode: 0, stdout: '', stderr: '', notFound: false }
      }
      if (args[0] === '--version') {
        return { exitCode: 0, stdout: '1.1.17205650\n', stderr: '', notFound: false }
      }
      if (args[0] === 'emulator') {
        return { exitCode: 0, stdout: 'Pixel_9_API_35\n', stderr: '', notFound: false }
      }
      return { exitCode: 0, stdout: '', stderr: '', notFound: false }
    })
  }

  const worker = await mountWorker(workerModule, { host })
  const status = await worker.request('cli.status')
  assert.equal(status.available, true)
  assert.equal(status.version, '1.1.17205650')
  assert.equal(status.devices.length, 2)
  assert.equal(status.devices[0].name, 'BRP NX1')
  assert.equal(status.devices[0].kind, 'Physical')
  assert.equal(status.devices[0].apiLevel, '36')
  assert.equal(status.devices[1].name, 'Pixel_9_API_35')
  assert.equal(status.devices[1].online, false)
  await worker.deactivate()
})

test('device.screenshot returns base64 dataUrl from adb screencap', async () => {
  const host = mockHost()
  const workerModule = {
    default: createWorker(
      async () => ({ exitCode: 0, stdout: '1.0', stderr: '', notFound: false }),
      undefined,
      undefined,
      async (_adb, deviceId) => {
        assert.equal(deviceId, 'BRP123')
        return Buffer.from('fakepng')
      }
    )
  }

  const worker = await mountWorker(workerModule, { host })
  const res = await worker.request('device.screenshot', { deviceId: 'BRP123' })
  assert.equal(res.dataUrl, `data:image/png;base64,${Buffer.from('fakepng').toString('base64')}`)
  await worker.deactivate()
})

test('orca.openTab calls orca tab create for localhost URLs and rejects remote URLs', async () => {
  const host = mockHost()
  let seenArgs: string[] = []
  const workerModule = {
    default: createWorker(async (_binary, args) => {
      seenArgs = args
      return { exitCode: 0, stdout: '', stderr: '', notFound: false }
    })
  }
  const worker = await mountWorker(workerModule, { host })
  const res = await worker.request('orca.openTab', { url: 'http://127.0.0.1:59757' })
  assert.equal(res.opened, true)
  assert.deepEqual(seenArgs, ['tab', 'create', '--url', 'http://127.0.0.1:59757', '--split', 'right'])

  await assert.rejects(() => worker.request('orca.openTab', { url: 'https://example.com' }))
  await worker.deactivate()
})

test('device.copyScreenshot captures PNG and invokes clipboard command', async () => {
  const host = mockHost()
  let ranClipboard = false
  const workerModule = {
    default: createWorker(
      async (binary) => {
        if (binary.toLowerCase().includes('powershell') || binary === 'osascript' || binary === 'sh') {
          ranClipboard = true
        }
        return { exitCode: 0, stdout: '1.0', stderr: '', notFound: false }
      },
      undefined,
      undefined,
      async (_adb, deviceId) => {
        assert.equal(deviceId, 'BRP123')
        return Buffer.from('fakepng')
      }
    )
  }
  const worker = await mountWorker(workerModule, { host })
  const res = await worker.request('device.copyScreenshot', { deviceId: 'BRP123' })
  assert.equal(res.copied, true)
  assert.equal(res.bytes, 7)
  assert.equal(ranClipboard, true)
  await worker.deactivate()
})

test('createDeviceHubProxy injects copy-screenshot script into HTML and passes non-HTML through', async () => {
  const upstream = createHttpServer((req, res) => {
    if (req.url === '/app.js') {
      res.writeHead(200, { 'content-type': 'application/javascript' })
      res.end('console.log("ok");')
      return
    }
    const html = '<!doctype html><html><body><header><button>BRP NX1</button></header></body></html>'
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': String(Buffer.byteLength(html))
    })
    res.end(html)
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const addr = upstream.address()
  assert.ok(addr && typeof addr !== 'string')

  const proxy = await createDeviceHubProxy(addr.port)
  try {
    const htmlRes = await fetch(`http://127.0.0.1:${proxy.port}/`)
    const htmlText = await htmlRes.text()
    assert.ok(htmlText.includes('orca-copy-screenshot-btn'))
    assert.ok(htmlText.includes('/__orca/copy-screenshot'))
    assert.ok(htmlText.endsWith('</body></html>'))

    const jsRes = await fetch(`http://127.0.0.1:${proxy.port}/app.js`)
    const jsText = await jsRes.text()
    assert.equal(jsText, 'console.log("ok");')
  } finally {
    await proxy.close()
    upstream.closeAllConnections?.()
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
  }
})

test('createDeviceHubProxy forwards WebSocket upgrades transparently', { timeout: 5000 }, async () => {
  const upstreamSockets = new Set<import('node:net').Socket>()
  const upstream = createHttpServer()
  upstream.on('upgrade', (_req, socket) => {
    upstreamSockets.add(socket)
    socket.on('close', () => upstreamSockets.delete(socket))
    socket.on('error', () => {})
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    socket.on('data', (chunk) => {
      socket.write(chunk)
    })
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const addr = upstream.address()
  assert.ok(addr && typeof addr !== 'string')

  const proxy = await createDeviceHubProxy(addr.port)
  let clientSock: import('node:net').Socket | null = null
  try {
    const echoed = await new Promise<string>((resolve, reject) => {
      const sock = netConnect({ host: '127.0.0.1', port: proxy.port }, () => {
        sock.write(
          'GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'
        )
      })
      clientSock = sock
      let stage = 'headers'
      let buf = ''
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        if (stage === 'headers' && buf.includes('\r\n\r\n')) {
          stage = 'echo'
          buf = ''
          sock.write('ping-frame')
          return
        }
        if (stage === 'echo' && buf.includes('ping-frame')) {
          sock.destroy()
          resolve(buf)
        }
      })
      sock.on('error', reject)
    })
    assert.equal(echoed, 'ping-frame')
  } finally {
    clientSock?.destroy()
    for (const s of upstreamSockets) s.destroy()
    await proxy.close()
    upstream.closeAllConnections?.()
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
  }
})

test('createDeviceHubProxy rewrites Origin so a sidecar that enforces same-origin accepts the WebSocket upgrade', { timeout: 5000 }, async () => {
  const upstream = createHttpServer()
  const upstreamSockets = new Set<import('node:net').Socket>()
  let seenOrigin = ''
  let seenHost = ''
  let port = 0
  upstream.on('upgrade', (req, socket) => {
    upstreamSockets.add(socket)
    socket.on('close', () => upstreamSockets.delete(socket))
    seenOrigin = String(req.headers.origin ?? '')
    seenHost = String(req.headers.host ?? '')
    socket.on('error', () => {})
    if (seenOrigin !== `http://127.0.0.1:${port}`) {
      socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
      return
    }
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const addr = upstream.address()
  assert.ok(addr && typeof addr !== 'string')
  port = addr.port

  const proxy = await createDeviceHubProxy(addr.port)
  try {
    const statusLine = await new Promise<string>((resolve, reject) => {
      const sock = netConnect({ host: '127.0.0.1', port: proxy.port }, () => {
        sock.write(
          `GET /mirror/ws HTTP/1.1\r\nHost: 127.0.0.1:${proxy.port}\r\nOrigin: http://127.0.0.1:${proxy.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`
        )
      })
      sock.on('data', (chunk) => {
        sock.destroy()
        resolve(chunk.toString('utf8').split('\r\n')[0])
      })
      sock.on('error', reject)
    })
    assert.ok(statusLine.includes('101'), `expected 101, got: ${statusLine}`)
    assert.equal(seenHost, `127.0.0.1:${addr.port}`)
  } finally {
    for (const s of upstreamSockets) s.destroy()
    await proxy.close()
    upstream.closeAllConnections?.()
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
  }
})

test('createDeviceHubProxy POST /__orca/copy-screenshot handles single-device auto-resolve and multi-device fallback', async () => {
  const upstream = createHttpServer((_req, res) => {
    res.writeHead(200)
    res.end('ok')
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const addr = upstream.address()
  assert.ok(addr && typeof addr !== 'string')

  let adbDevicesOut = 'List of devices attached\nBRP123\tdevice\n'
  const proxy = await createDeviceHubProxy(addr.port, {
    runner: async (binary, args) => {
      if (binary.toLowerCase().includes('adb') && args[0] === 'devices') {
        return { exitCode: 0, stdout: adbDevicesOut, stderr: '', notFound: false }
      }
      return { exitCode: 0, stdout: '1.0', stderr: '', notFound: false }
    },
    screenshotter: async (_adb, deviceId) => {
      assert.equal(deviceId, 'BRP123')
      return Buffer.from('pngbytes')
    }
  })

  try {
    const okRes = await fetch(`http://127.0.0.1:${proxy.port}/__orca/copy-screenshot`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({})
    })
    const okJson = (await okRes.json()) as { ok: boolean; bytes?: number; serial?: string }
    assert.equal(okJson.ok, true)
    assert.equal(okJson.bytes, 8)
    assert.equal(okJson.serial, 'BRP123')

    adbDevicesOut = 'List of devices attached\nBRP123\tdevice\nemulator-5554\tdevice\n'
    const fallbackRes = await fetch(`http://127.0.0.1:${proxy.port}/__orca/copy-screenshot`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({})
    })
    const fallbackJson = (await fallbackRes.json()) as {
      ok: boolean
      fallbackCanvas?: boolean
      error?: string
    }
    assert.equal(fallbackJson.ok, false)
    assert.equal(fallbackJson.fallbackCanvas, true)
    assert.ok(fallbackJson.error?.includes('Multiple'))
  } finally {
    await proxy.close()
    upstream.closeAllConnections?.()
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
  }
})
