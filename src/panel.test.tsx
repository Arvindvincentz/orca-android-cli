import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import { splitArgs } from './panel'

test('splitArgs preserves quoted arguments', () => {
  assert.deepEqual(splitArgs('docs search "Jetpack Compose"'), [
    'docs',
    'search',
    'Jetpack Compose'
  ])
  assert.deepEqual(splitArgs("create empty-activity --name='My App'"), [
    'create',
    'empty-activity',
    '--name=My App'
  ])
})

test('panel shows CLI status, runs quick actions, and switches to Guides tab', async () => {
  const host = mockHost({
    requests: {
      'cli.status': () => ({
        available: true,
        version: 'android 1.2.0',
        binary: 'android',
        lastCommand: null,
        history: [],
        sidecars: [
          { name: 'device-hub', title: 'Android Device Hub', running: false, url: null, port: null, error: null },
          { name: 'compose-preview', title: 'Android Compose Preview', running: false, url: null, port: null, error: null }
        ]
      }),
      'sidecar.start': ({ name }) => ({
        name,
        title: name === 'device-hub' ? 'Android Device Hub' : 'Android Compose Preview',
        running: true,
        url: 'http://127.0.0.1:43210',
        port: 43210,
        error: null
      }),
      'cli.run': ({ args }) => ({
        id: 'run-1',
        command: `android ${args.join(' ')}`,
        args,
        exitCode: 0,
        stdout: 'SDK: C:\\Android\\Sdk',
        stderr: '',
        durationMs: 18,
        notFound: false,
        ranAt: 1700000000000
      }),
      'cli.clearHistory': () => ({ ok: true })
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'CLI Ready' }))

  await view.press({ text: 'Info' })
  assert.ok(view.find({ text: 'Exit 0' }))

  await view.select({ label: 'Android CLI sections' }, 'sidecars')
  assert.ok(view.find({ text: 'Android Device Hub' }))
  await view.press(view.findAll({ text: 'Launch' })[0])
  assert.ok(view.find({ text: 'Stop' }))

  await view.select({ label: 'Android CLI sections' }, 'guides')
  assert.ok(view.find({ text: 'UI Interaction (interact.md)' }))

  await view.press({ text: 'UI Interaction (interact.md)' })
  assert.ok(view.find({ text: /Inspecting layouts/ }))

  await view.select({ label: 'Android CLI sections' }, 'history')
  assert.ok(view.find({ text: 'Recent Commands' }))
  assert.ok(view.find({ label: 'android info' }))

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('panel shows install callout when android CLI is missing from PATH', async () => {
  const host = mockHost({
    requests: {
      'cli.status': () => ({
        available: false,
        version: null,
        binary: 'android',
        lastCommand: null,
        history: [],
        sidecars: []
      })
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Not on PATH' }))
  assert.ok(view.find({ type: 'Callout' }))
  assert.ok(view.find({ text: /Install the Android CLI/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
