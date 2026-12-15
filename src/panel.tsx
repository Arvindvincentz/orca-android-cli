import {
  atom,
  Badge,
  Button,
  Callout,
  EmptyState,
  Heading,
  Image,
  List,
  ListItem,
  plugin,
  read,
  Row,
  Separator,
  set,
  Spinner,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import type { CliStatus, DeviceInfo } from './protocol'

const cliStatus = atom<CliStatus | null>(null)
const selectedDeviceId = atom<string | null>(null)
const busyLabel = atom<string | null>(null)
const hubMessage = atom<string | null>(null)
const requestError = atom<string | null>(null)

async function refreshStatus(): Promise<void> {
  set(busyLabel, 'Refreshing devices...')
  set(requestError, null)
  try {
    const status = await plugin.request('cli.status')
    set(cliStatus, status)
    const currentId = read(selectedDeviceId)
    if (!currentId && status.devices.length > 0) {
      const firstOnline = status.devices.find((d) => d.online) ?? status.devices[0]
      set(selectedDeviceId, firstOnline.id)
    }
  } catch (err) {
    set(requestError, err instanceof Error ? err.message : 'Failed to load Android devices.')
  } finally {
    set(busyLabel, null)
  }
}

async function installCli(): Promise<void> {
  set(busyLabel, 'Installing Android CLI...')
  set(requestError, null)
  try {
    await plugin.request('cli.install')
    await refreshStatus()
  } catch (err) {
    set(requestError, err instanceof Error ? err.message : 'Failed to install Android CLI.')
  } finally {
    set(busyLabel, null)
  }
}

async function openMirrorWindow(): Promise<void> {
  set(busyLabel, 'Opening Device Hub...')
  set(requestError, null)
  try {
    const res = await plugin.request('device.hub')
    set(hubMessage, res.message)
  } catch (err) {
    set(requestError, err instanceof Error ? err.message : 'Failed to open Device Hub.')
  } finally {
    set(busyLabel, null)
  }
}

function selectDevice(device: DeviceInfo): void {
  set(selectedDeviceId, device.id)
}

async function startEmulator(name: string): Promise<void> {
  set(busyLabel, `Starting ${name}...`)
  set(requestError, null)
  try {
    await plugin.request('emulator.start', { name })
    await refreshStatus()
  } catch (err) {
    set(requestError, err instanceof Error ? err.message : `Failed to start ${name}.`)
  } finally {
    set(busyLabel, null)
  }
}

export function setup(_ctx: PanelContext): void {
  void refreshStatus()
}

export default function Panel() {
  const status = read(cliStatus)
  const selectedId = read(selectedDeviceId)
  const busy = read(busyLabel)
  const notice = read(hubMessage)
  const error = read(requestError)

  const devices = status?.devices ?? []
  const selectedDevice = devices.find((d) => d.id === selectedId) ?? null

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Row gap="sm" align="center">
          <Image src="assets/logo.png" alt="Android Device Hub logo" size="sm" rounded />
          <Stack gap="none">
            <Heading level={2}>Android Device Hub</Heading>
            <Text muted size="xs">
              {status?.version ? `Android CLI ${status.version}` : 'Physical devices & emulators'}
            </Text>
          </Stack>
        </Row>
        <Row gap="xs" align="center">
          <Button
            size="xs"
            variant="ghost"
            icon="refresh"
            disabled={busy !== null}
            tooltip="Refresh connected devices"
            onPress={refreshStatus}
          >
            Refresh
          </Button>
          {status?.available && (
            <Button
              size="xs"
              icon="play"
              disabled={busy !== null}
              tooltip="Open real-time Device Hub mirror window"
              onPress={openMirrorWindow}
            >
              Mirror
            </Button>
          )}
        </Row>
      </Row>

      {busy && <Spinner label={busy} />}

      {status && !status.available && (
        <Callout tone="warning" title="Android CLI not installed" icon="warning">
          <Stack gap="xs">
            <Text size="xs">
              Install the Android CLI to enable Device Hub mirroring and emulator management.
            </Text>
            <Row gap="xs">
              <Button size="xs" icon="play" disabled={busy !== null} onPress={installCli}>
                Install Android CLI
              </Button>
              <Button size="xs" variant="outline" icon="refresh" onPress={refreshStatus}>
                Re-check
              </Button>
            </Row>
          </Stack>
        </Callout>
      )}

      {error && (
        <Callout tone="danger" title="Error" icon="error">
          <Text size="xs">{error}</Text>
        </Callout>
      )}

      {notice && (
        <Callout tone="info" title={notice} icon="check" />
      )}

      {status && devices.length === 0 ? (
        <EmptyState
          icon="terminal"
          title="No Android devices found"
          description="Connect a phone via USB/ADB or create an Android Virtual Device."
        />
      ) : (
        <List label="Connected devices and emulators">
          {devices.map((device) => (
            <ListItem
              key={device.id}
              title={device.name}
              description={`${device.androidVersion} · ${device.abi} · API ${device.apiLevel} · ${device.kind}`}
              icon={device.online ? 'check' : 'clock'}
              onPress={() => selectDevice(device)}
            />
          ))}
        </List>
      )}

      {selectedDevice && (
        <Stack gap="xs">
          <Separator />
          <Row justify="between" align="center">
            <Row gap="xs" align="center">
              <Heading level={3}>{selectedDevice.name}</Heading>
              <Badge tone={selectedDevice.online ? 'success' : 'neutral'}>
                {selectedDevice.online ? 'Online' : 'Offline'}
              </Badge>
            </Row>
            <Row gap="xs">
              {selectedDevice.online ? (
                status?.available && (
                  <Button
                    size="xs"
                    icon="play"
                    disabled={busy !== null}
                    onPress={openMirrorWindow}
                  >
                    Mirror Device
                  </Button>
                )
              ) : (
                <Button
                  size="xs"
                  icon="play"
                  disabled={busy !== null}
                  onPress={() => startEmulator(selectedDevice.name)}
                >
                  Start Emulator
                </Button>
              )}
            </Row>
          </Row>
          <Text muted size="xs">
            {`${selectedDevice.androidVersion} · ${selectedDevice.abi} · API ${selectedDevice.apiLevel} · ${selectedDevice.kind}`}
          </Text>
        </Stack>
      )}
    </Stack>
  )
}
