import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { createWorker } from './worker'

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
