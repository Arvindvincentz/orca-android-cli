import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { createWorker } from './worker'

test('cli.status reports available when android --version succeeds', async () => {
  const host = mockHost()
  const workerModule = {
    default: createWorker(async (_binary, args) => {
      assert.deepEqual(args, ['--version'])
      return { exitCode: 0, stdout: 'android 1.2.0\n', stderr: '', notFound: false }
    })
  }
  const worker = await mountWorker(workerModule, { host })
  const status = await worker.request('cli.status')
  assert.equal(status.available, true)
  assert.equal(status.version, 'android 1.2.0')
  assert.equal(status.binary, process.platform === 'win32' ? 'android.exe' : 'android')
  assert.deepEqual(status.history, [])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('cli.run handles ENOENT cleanly when android is not on PATH', async () => {
  const host = mockHost()
  const workerModule = {
    default: createWorker(async () => ({
      exitCode: null,
      stdout: '',
      stderr: 'android CLI was not found on PATH.',
      notFound: true
    }))
  }
  const worker = await mountWorker(workerModule, { host })
  const result = await worker.request('cli.run', { commandId: 'info', args: ['info'] })
  assert.equal(result.notFound, true)
  assert.equal(result.exitCode, null)
  assert.equal(result.command, 'android info')
  assert.equal(worker.posts.length, 1)
  assert.equal(worker.posts[0].event, 'cli.executed')
  await worker.deactivate()
})

test('cli.run executes command, stores history, and cli.clearHistory clears it', async () => {
  const host = mockHost()
  const workerModule = {
    default: createWorker(async (_binary, args) => ({
      exitCode: 0,
      stdout: `ran ${args.join(' ')}`,
      stderr: '',
      notFound: false
    }))
  }
  const worker = await mountWorker(workerModule, { host })

  const result = await worker.request('cli.run', {
    commandId: 'docs',
    args: ['docs', 'search', 'Compose']
  })
  assert.equal(result.exitCode, 0)
  assert.equal(result.stdout, 'ran docs search Compose')

  const status = await worker.request('cli.status')
  assert.equal(status.history.length, 1)
  assert.equal(status.lastCommand?.command, 'android docs search Compose')

  await worker.request('cli.clearHistory')
  const cleared = await worker.request('cli.status')
  assert.deepEqual(cleared.history, [])
  await worker.deactivate()
})

test('cli.run rejects invalid args with invalid_params', async () => {
  const host = mockHost()
  const workerModule = {
    default: createWorker(async () => ({
      exitCode: 0,
      stdout: '',
      stderr: '',
      notFound: false
    }))
  }
  const worker = await mountWorker(workerModule, { host })
  await assert.rejects(() => worker.request('cli.run', { args: [] }), /non-empty args/)
  await worker.deactivate()
})

test('cli.install and sidecar.start/stop work through worker handlers', async () => {
  const host = mockHost()
  const mockSidecars = {
    list: () => [
      { name: 'device-hub' as const, title: 'Android Device Hub', running: false, url: null, port: null, error: null },
      { name: 'compose-preview' as const, title: 'Android Compose Preview', running: false, url: null, port: null, error: null }
    ],
    start: async (name: 'device-hub' | 'compose-preview') => ({
      name,
      title: 'Android Device Hub',
      running: true,
      url: 'http://127.0.0.1:45123',
      port: 45123,
      error: null
    }),
    stop: (name: 'device-hub' | 'compose-preview') => ({
      name,
      title: 'Android Device Hub',
      running: false,
      url: null,
      port: null,
      error: null
    })
  }
  const workerModule = {
    default: createWorker(
      async () => ({ exitCode: 0, stdout: 'android 1.2.0', stderr: '', notFound: false }),
      mockSidecars,
      async () => ({ exitCode: 0, stdout: 'Installed android CLI', stderr: '', notFound: false })
    )
  }
  const worker = await mountWorker(workerModule, { host })
  const installed = await worker.request('cli.install')
  assert.equal(installed.exitCode, 0)
  assert.equal(installed.stdout, 'Installed android CLI')

  const started = await worker.request('sidecar.start', { name: 'device-hub' })
  assert.equal(started.running, true)
  assert.equal(started.url, 'http://127.0.0.1:45123')

  const stopped = await worker.request('sidecar.stop', { name: 'device-hub' })
  assert.equal(stopped.running, false)
  await worker.deactivate()
})

test('cli.devices combines adb physical devices and emulator list', async () => {
  const host = mockHost()
  const workerModule = {
    default: createWorker(async (binary, args) => {
      if (binary.toLowerCase().includes('adb')) {
        assert.deepEqual(args, ['devices', '-l'])
        return {
          exitCode: 0,
          stdout: 'List of devices attached\nBRP123\tdevice model:BRP_NX1\n',
          stderr: '',
          notFound: false
        }
      }
      assert.deepEqual(args, ['emulator', 'list'])
      return { exitCode: 0, stdout: '', stderr: '', notFound: false }
    })
  }
  const worker = await mountWorker(workerModule, { host })
  const res = await worker.request('cli.devices')
  assert.equal(res.exitCode, 0)
  assert.ok(res.stdout.includes('BRP_NX1'))
  assert.ok(res.stdout.includes('(no AVDs created)'))
  await worker.deactivate()
})
