import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

const status = (overrides: Record<string, unknown> = {}) => ({
  available: true,
  version: '1.1.17205650',
  binary: 'android.exe',
  devices: [
    {
      id: 'BRP123',
      name: 'BRP NX1',
      androidVersion: 'Android 16',
      apiLevel: '36',
      abi: 'arm64',
      kind: 'Physical',
      online: true
    }
  ],
  sidecars: [],
  ...overrides
})

test('panel displays connected physical device and launches the mirror window', async () => {
  const host = mockHost({
    requests: {
      'cli.status': () => status(),
      'device.hub': () => ({ launched: true, message: 'Launched Android Device Hub window.' })
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Android Device Hub' }))
  assert.ok(view.find({ text: 'BRP NX1' }))
  assert.ok(view.find({ text: /Android 16.*arm64.*API 36.*Physical/ }))

  await view.press({ text: 'Mirror Device' })
  assert.ok(view.find({ type: 'Callout' }))

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('panel starts the Device Hub sidecar silently and offers Open in Browser', async () => {
  const host = mockHost({
    requests: {
      'cli.status': () => status(),
      'sidecar.start': () => ({
        name: 'device-hub',
        title: 'Android Device Hub',
        running: true,
        url: 'http://127.0.0.1:53440',
        port: 53440,
        error: null
      })
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Start Device Hub' }))
  await view.press({ text: 'Start Device Hub' })
  assert.ok(view.find({ text: 'Open in Orca' }))
  assert.ok(view.find({ text: 'Browser' }))
  assert.ok(view.find({ text: 'Stop' }))
  assert.ok(view.find({ text: /127\.0\.0\.1:53440/ }))

  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('panel shows install callout when android CLI is missing', async () => {
  const host = mockHost({
    requests: {
      'cli.status': () => ({
        available: false,
        version: null,
        binary: 'android',
        devices: [],
        sidecars: []
      })
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ type: 'Callout' }))
  assert.ok(view.find({ type: 'EmptyState' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
