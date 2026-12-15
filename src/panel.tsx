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
  shell,
  Spinner,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import type { CliStatus, DeviceInfo, SidecarInfo } from './protocol'

const cliStatus = atom<CliStatus | null>(null)
const selectedDeviceId = atom<string | null>(null)
const busyLabel = atom<string | null>(null)
const hubMessage = atom<string | null>(null)
const hubInfo = atom<SidecarInfo | null>(null)
const requestError = atom<string | null>(null)

function messageOf(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback
}

async function refreshStatus(): Promise<void> {
  set(busyLabel, 'Refreshing devices...')
  set(requestError, null)
  try {
    const status = await plugin.request('cli.status')
    set(cliStatus, status)
    set(hubInfo, status.sidecars.find((s) => s.name === 'device-hub' && s.running) ?? null)
    const currentId = read(selectedDeviceId)
    const stillThere = status.devices.some((d) => d.id === currentId)
    if (!stillThere && status.devices.length > 0) {
      const firstOnline = status.devices.find((d) => d.online) ?? status.devices[0]
      set(selectedDeviceId, firstOnline.id)
    }
  } catch (err) {
    set(requestError, messageOf(err, 'Failed to load Android devices.'))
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
    set(requestError, messageOf(err, 'Failed to install Android CLI.'))
  } finally {
    set(busyLabel, null)
  }
}

// Orca plugin frames have no network, so the Device Hub web UI cannot be embedded in an iframe.
// Instead the worker runs the sidecar silently and the person opens it in their own browser.
async function startHub(): Promise<void> {
  set(busyLabel, 'Starting Device Hub...')
  set(requestError, null)
  set(hubMessage, null)
  try {
    const info = await plugin.request('sidecar.start', { name: 'device-hub' })
    set(hubInfo, info.running ? info : null)
    if (info.error && !info.running) {
      set(requestError, info.error)
    }
  } catch (err) {
    set(requestError, messageOf(err, 'Failed to start Device Hub.'))
  } finally {
    set(busyLabel, null)
  }
}

async function stopHub(): Promise<void> {
  set(busyLabel, 'Stopping Device Hub...')
  set(requestError, null)
  try {
    await plugin.request('sidecar.stop', { name: 'device-hub' })
    set(hubInfo, null)
  } catch (err) {
    set(requestError, messageOf(err, 'Failed to stop Device Hub.'))
  } finally {
    set(busyLabel, null)
  }
}

async function openHubInOrca(url: string): Promise<void> {
  set(busyLabel, 'Opening in Orca browser...')
  set(requestError, null)
  try {
    await plugin.request('orca.openTab', { url })
    set(hubMessage, 'Opened Device Hub in Orca internal browser.')
  } catch (err) {
    set(requestError, messageOf(err, 'Failed to open in Orca internal browser.'))
  } finally {
    set(busyLabel, null)
  }
}

// Must run straight from the button press: `shell.openExternal` needs a user gesture.
async function openHubInBrowser(url: string): Promise<void> {
  set(requestError, null)
  try {
    const res = await shell.openExternal(url)
    if (!res.opened && res.reason !== 'cancelled') {
      set(requestError, 'Could not open your browser. Copy the Device Hub address instead.')
    }
  } catch (err) {
    set(requestError, messageOf(err, 'Failed to open Device Hub in the browser.'))
  }
}

async function openMirrorWindow(): Promise<void> {
  set(busyLabel, 'Opening Device Hub window...')
  set(requestError, null)
  try {
    const res = await plugin.request('device.hub')
    set(hubMessage, res.message)
  } catch (err) {
    set(requestError, messageOf(err, 'Failed to open Device Hub.'))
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
    set(requestError, messageOf(err, `Failed to start ${name}.`))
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
  const hub = read(hubInfo)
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

      {status?.available && (
        <Stack gap="xs">
          <Row justify="between" align="center">
            <Row gap="xs" align="center">
              <Heading level={3}>Device Hub</Heading>
              <Badge tone={hub ? 'success' : 'neutral'}>{hub ? 'Running' : 'Stopped'}</Badge>
            </Row>
            <Row gap="xs" align="center">
              {hub?.url ? (
                <>
                  <Button
                    size="xs"
                    icon="globe"
                    disabled={busy !== null}
                    tooltip="Open the live Device Hub inside Orca's internal browser tab"
                    onPress={() => openHubInOrca(hub.url as string)}
                  >
                    Open in Orca
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    icon="open-external"
                    tooltip="Open in your default external browser"
                    onPress={() => openHubInBrowser(hub.url as string)}
                  >
                    Browser
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    icon="stop"
                    disabled={busy !== null}
                    onPress={stopHub}
                  >
                    Stop
                  </Button>
                </>
              ) : (
                <Button
                  size="xs"
                  icon="play"
                  disabled={busy !== null}
                  tooltip="Run the Device Hub in the background (no terminal window)"
                  onPress={startHub}
                >
                  Start Device Hub
                </Button>
              )}
            </Row>
          </Row>
          {hub?.url && (
            <Text muted size="xs">
              {`Serving on ${hub.url}`}
            </Text>
          )}
        </Stack>
      )}

      {notice && <Callout tone="info" title={notice} icon="check" />}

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
              description={`${device.androidVersion} \u00b7 ${device.abi} \u00b7 API ${device.apiLevel} \u00b7 ${device.kind}`}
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
                    tooltip="Open the native Device Hub mirror window"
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
            {`${selectedDevice.androidVersion} \u00b7 ${selectedDevice.abi} \u00b7 API ${selectedDevice.apiLevel} \u00b7 ${selectedDevice.kind}`}
          </Text>
        </Stack>
      )}
    </Stack>
  )
}
