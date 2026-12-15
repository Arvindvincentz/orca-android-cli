import {
  atom,
  Badge,
  Button,
  Callout,
  CodeView,
  EmptyState,
  Heading,
  Image,
  Input,
  KeyValue,
  List,
  ListItem,
  Markdown,
  plugin,
  read,
  Row,
  Separator,
  set,
  Spinner,
  Stack,
  Tab,
  Tabs,
  Text,
  type PanelContext
} from 'orca'
import { INSTALL_COMMANDS, QUICK_COMMANDS, REFERENCE_GUIDES, type ReferenceGuide } from './guides'
import type { CliStatus, CommandResult, SidecarInfo, SidecarName } from './protocol'

const activeTab = atom('activeTab', 'runner', { persist: 'plugin' })
const selectedGuideId = atom<ReferenceGuide['id']>('selectedGuideId', 'overview', {
  persist: 'plugin'
})
const customArgs = atom('customArgs', 'docs search "Jetpack Compose"', { persist: 'plugin' })
const projectCwd = atom('projectCwd', '', { persist: 'plugin' })

const cliStatus = atom<CliStatus | null>(null)
const lastResult = atom<CommandResult | null>(null)
const runningCommand = atom<string | null>(null)
const requestError = atom<string | null>(null)
const sidecarBusy = atom<SidecarName | null>(null)

export function splitArgs(raw: string): string[] {
  const args: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (quote) {
      if (ch === quote) {
        quote = null
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current)
        current = ''
      }
      continue
    }
    current += ch
  }
  if (current.length > 0) {
    args.push(current)
  }
  return args
}

async function refreshStatus(): Promise<void> {
  try {
    set(requestError, null)
    const status = await plugin.request('cli.status')
    set(cliStatus, status)
    if (status.lastCommand && !read(lastResult)) {
      set(lastResult, status.lastCommand)
    }
  } catch (err) {
    set(requestError, err instanceof Error ? err.message : 'Failed to check Android CLI status.')
  }
}

async function runCli(args: string[], commandId?: string): Promise<void> {
  if (args.length === 0) return
  const label = `android ${args.join(' ')}`
  set(runningCommand, label)
  set(requestError, null)
  try {
    const cwd = read(projectCwd).trim()
    const result = await plugin.request('cli.run', {
      commandId,
      args,
      ...(cwd ? { cwd } : {})
    })
    set(lastResult, result)
    const current = read(cliStatus)
    if (current) {
      set(cliStatus, {
        ...current,
        available: result.notFound ? false : current.available,
        lastCommand: result,
        history: [result, ...current.history.filter((item) => item.id !== result.id)].slice(0, 10)
      })
    }
  } catch (err) {
    set(requestError, err instanceof Error ? err.message : 'Failed to execute command.')
  } finally {
    set(runningCommand, null)
  }
}

async function runCustom(): Promise<void> {
  const parsed = splitArgs(read(customArgs).trim())
  if (parsed.length === 0) return
  await runCli(parsed, 'custom')
}

async function runDevices(): Promise<void> {
  set(runningCommand, 'adb devices & android emulator list')
  set(requestError, null)
  try {
    const result = await plugin.request('cli.devices')
    set(lastResult, result)
  } catch (err) {
    set(requestError, err instanceof Error ? err.message : 'Failed to list devices.')
  } finally {
    set(runningCommand, null)
  }
}

async function launchDeviceHub(): Promise<void> {
  set(runningCommand, 'android device hub')
  set(requestError, null)
  try {
    const res = await plugin.request('device.hub')
    set(lastResult, {
      id: `hub-${Date.now()}`,
      command: 'android device hub',
      args: ['device', 'hub'],
      exitCode: 0,
      stdout: res.message,
      stderr: '',
      durationMs: 0,
      notFound: false,
      ranAt: Date.now()
    })
  } catch (err) {
    set(requestError, err instanceof Error ? err.message : 'Failed to launch Device Hub.')
  } finally {
    set(runningCommand, null)
  }
}

async function clearHistory(): Promise<void> {
  await plugin.request('cli.clearHistory')
  set(lastResult, null)
  const current = read(cliStatus)
  if (current) {
    set(cliStatus, { ...current, lastCommand: null, history: [] })
  }
}

async function installCli(): Promise<void> {
  set(runningCommand, 'install android cli')
  set(requestError, null)
  try {
    const result = await plugin.request('cli.install')
    set(lastResult, result)
    await refreshStatus()
  } catch (err) {
    set(requestError, err instanceof Error ? err.message : 'Failed to install Android CLI.')
  } finally {
    set(runningCommand, null)
  }
}

async function toggleSidecar(name: SidecarName, start: boolean): Promise<void> {
  set(sidecarBusy, name)
  set(requestError, null)
  try {
    const updated: SidecarInfo = await plugin.request(start ? 'sidecar.start' : 'sidecar.stop', {
      name
    })
    const current = read(cliStatus)
    if (current) {
      const nextSidecars = current.sidecars.map((item) => (item.name === name ? updated : item))
      set(cliStatus, { ...current, sidecars: nextSidecars })
    }
  } catch (err) {
    set(requestError, err instanceof Error ? err.message : `Failed to ${start ? 'start' : 'stop'} ${name}.`)
  } finally {
    set(sidecarBusy, null)
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('cli.executed', (result) => {
      set(lastResult, result)
      const current = read(cliStatus)
      if (current) {
        set(cliStatus, {
          ...current,
          available: result.notFound ? false : current.available,
          lastCommand: result,
          history: [result, ...current.history.filter((item) => item.id !== result.id)].slice(0, 10)
        })
      }
    })
  )
  void refreshStatus()
}

function StatusBadge() {
  const status = read(cliStatus)
  if (!status) {
    return <Badge tone="neutral">Checking</Badge>
  }
  if (status.available) {
    return <Badge tone="success">CLI Ready</Badge>
  }
  return <Badge tone="warning">Not on PATH</Badge>
}

function RunnerTab() {
  const status = read(cliStatus)
  const result = read(lastResult)
  const running = read(runningCommand)
  const error = read(requestError)
  const rawArgs = read(customArgs)
  const cwd = read(projectCwd)

  return (
    <Stack gap="md">
      {status && !status.available && (
        <Callout tone="warning" title="android CLI not found on PATH" icon="warning">
          <Stack gap="xs">
            <Text size="xs">
              Install the Android CLI automatically, or copy the command below to run in your
              terminal.
            </Text>
            <CodeView
              label="Windows install command"
              code={INSTALL_COMMANDS.windows}
              language="powershell"
              wrap
            />
            <Row gap="xs">
              <Button
                size="xs"
                icon="play"
                disabled={running !== null}
                onPress={installCli}
              >
                Install Android CLI
              </Button>
              <Button size="xs" variant="outline" icon="refresh" onPress={refreshStatus}>
                Re-check PATH
              </Button>
            </Row>
          </Stack>
        </Callout>
      )}

      {error && (
        <Callout tone="danger" title="Worker error" icon="error">
          <Text size="xs">{error}</Text>
        </Callout>
      )}

      <Stack gap="xs">
        <Row justify="between" align="center">
          <Heading level={3}>Devices & Quick Actions</Heading>
          {running && <Spinner label={`Running ${running}`} />}
        </Row>
        <Row gap="xs" wrap>
          <Button
            size="xs"
            icon="play"
            disabled={running !== null || !status?.available}
            tooltip="Open the real-time Android Device Hub window for screen mirroring & control."
            onPress={launchDeviceHub}
          >
            Device Hub
          </Button>
          <Button
            size="xs"
            variant="outline"
            icon="refresh"
            disabled={running !== null}
            tooltip="List connected physical ADB devices and Android Virtual Devices."
            onPress={runDevices}
          >
            Devices & Emulators
          </Button>
          {QUICK_COMMANDS.filter((cmd) => cmd.id !== 'emulator').map((cmd) => (
            <Button
              key={cmd.id}
              size="xs"
              variant="outline"
              icon="play"
              disabled={running !== null}
              tooltip={cmd.description}
              onPress={() => runCli(cmd.args, cmd.id)}
            >
              {cmd.label}
            </Button>
          ))}
        </Row>
      </Stack>

      <Separator />

      <Stack gap="xs">
        <Heading level={3}>Run Command</Heading>
        <Row gap="xs" align="end">
          <Input
            label="android arguments"
            placeholder='e.g. docs search "Jetpack Compose"'
            value={rawArgs}
            onChange={(value) => set(customArgs, value)}
            onSubmit={runCustom}
          />
          <Button
            size="sm"
            icon="terminal"
            disabled={running !== null || splitArgs(rawArgs).length === 0}
            onPress={runCustom}
          >
            Run
          </Button>
        </Row>
      </Stack>

      {result && (
        <Stack gap="xs">
          <Separator />
          <Row justify="between" align="center">
            <Heading level={3}>Last Output</Heading>
            <Row gap="xs" align="center">
              <Badge tone={result.exitCode === 0 ? 'success' : 'danger'}>
                {result.notFound ? 'ENOENT' : `Exit ${result.exitCode ?? '?'}`}
              </Badge>
              <Text muted size="xs">
                {result.durationMs}ms
              </Text>
            </Row>
          </Row>
          <CodeView
            label={result.command}
            code={
              [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join('\n\n') ||
              '(no output)'
            }
            language="text"
            maxHeight="md"
            wrap
          />
        </Stack>
      )}
    </Stack>
  )
}

function GuidesTab() {
  const guideId = read(selectedGuideId)
  const activeGuide =
    REFERENCE_GUIDES.find((guide) => guide.id === guideId) ?? REFERENCE_GUIDES[0]

  return (
    <Stack gap="md">
      <Row gap="xs" wrap>
        {REFERENCE_GUIDES.map((guide) => (
          <Button
            key={guide.id}
            size="xs"
            variant={guide.id === activeGuide.id ? 'solid' : 'outline'}
            onPress={() => set(selectedGuideId, guide.id)}
          >
            {guide.title}
          </Button>
        ))}
      </Row>
      <Text muted size="xs">
        {activeGuide.summary}
      </Text>
      <Separator />
      <Markdown content={activeGuide.content} />
    </Stack>
  )
}

function HistoryTab() {
  const status = read(cliStatus)
  const history = status?.history ?? []

  if (history.length === 0) {
    return (
      <EmptyState
        title="No commands run yet"
        description="Run a quick action or custom android command from the Runner tab."
        icon="terminal"
      />
    )
  }

  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Heading level={3}>Recent Commands</Heading>
        <Button size="xs" variant="ghost" icon="delete" onPress={clearHistory}>
          Clear
        </Button>
      </Row>
      <List label="Command history">
        {history.map((item) => (
          <ListItem
            key={item.id}
            title={item.command}
            description={
              item.notFound
                ? 'android not found on PATH'
                : `Exit ${item.exitCode ?? '?'} · ${item.durationMs}ms`
            }
            icon={item.exitCode === 0 ? 'check' : 'warning'}
            onPress={() => {
              set(lastResult, item)
              set(activeTab, 'runner')
            }}
          />
        ))}
      </List>
    </Stack>
  )
}

function SidecarsTab() {
  const status = read(cliStatus)
  const busy = read(sidecarBusy)
  const sidecars = status?.sidecars ?? [
    { name: 'device-hub' as const, title: 'Android Device Hub', running: false, url: null, port: null, error: null },
    { name: 'compose-preview' as const, title: 'Android Compose Preview', running: false, url: null, port: null, error: null }
  ]

  return (
    <Stack gap="md">
      <Text size="xs" muted>
        Launch Android CLI sidecar web servers (Device Hub and Compose Preview) via android sidecar
        run.
      </Text>
      {sidecars.map((sc) => (
        <Stack key={sc.name} gap="xs">
          <Row justify="between" align="center">
            <Row gap="xs" align="center">
              <Heading level={3}>{sc.title}</Heading>
              <Badge tone={sc.running ? 'success' : 'neutral'}>
                {sc.running ? 'Running' : 'Stopped'}
              </Badge>
            </Row>
            <Button
              size="xs"
              variant={sc.running ? 'outline' : 'solid'}
              icon={sc.running ? 'stop' : 'play'}
              disabled={busy === sc.name}
              onPress={() => toggleSidecar(sc.name, !sc.running)}
            >
              {sc.running ? 'Stop' : 'Launch'}
            </Button>
          </Row>
          {sc.url && <CodeView label="Local URL" code={sc.url} language="text" />}
          {sc.error && (
            <Callout tone="danger" title="Sidecar output" icon="error">
              <Text size="xs">{sc.error}</Text>
            </Callout>
          )}
          <Separator />
        </Stack>
      ))}
    </Stack>
  )
}

export default function Panel() {
  const status = read(cliStatus)
  const tab = read(activeTab)

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Row gap="sm" align="center">
          <Image src="assets/logo.png" alt="Android CLI logo" size="sm" rounded />
          <Stack gap="none">
            <Heading level={2}>Android CLI</Heading>
            <Text muted size="xs">
              {status?.version ? status.version : 'Quick actions & reference guides'}
            </Text>
          </Stack>
        </Row>
        <StatusBadge />
      </Row>

      <Tabs
        label="Android CLI sections"
        value={tab}
        onChange={(next) => set(activeTab, next)}
      >
        <Tab value="runner" label="Runner" icon="terminal">
          <RunnerTab />
        </Tab>
        <Tab value="sidecars" label="Sidecars" icon="play">
          <SidecarsTab />
        </Tab>
        <Tab value="guides" label="Guides" icon="book">
          <GuidesTab />
        </Tab>
        <Tab value="history" label="History" icon="activity">
          <HistoryTab />
        </Tab>
      </Tabs>
    </Stack>
  )
}
