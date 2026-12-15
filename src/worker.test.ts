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
  assert.equal(status.binary, 'android')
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
