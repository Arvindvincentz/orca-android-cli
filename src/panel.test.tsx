import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

test('panel displays connected physical device and captures screen on click', async () => {
  const host = mockHost({
    requests: {
      'cli.status': () => ({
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
        sidecars: []
      }),
      'device.screenshot': () => ({
        dataUrl: 'data:image/png;base64,iVBORw0KGgo='
      }),
      'device.hub': () => ({
        launched: true,
        message: 'Launched Android Device Hub window.'
      })
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Android Device Hub' }))
  assert.ok(view.find({ text: 'BRP NX1' }))
  assert.ok(view.find({ text: /Android 16 · arm64 · API 36 · Physical/ }))

  await view.press({ text: 'Mirror Device' })
  assert.ok(view.find({ type: 'Callout' }))

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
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
