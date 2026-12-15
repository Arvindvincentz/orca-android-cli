// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export type SidecarName = 'device-hub' | 'compose-preview'

export type SidecarInfo = {
  name: SidecarName
  title: string
  running: boolean
  url: string | null
  port: number | null
  error: string | null
}

export type DeviceInfo = {
  id: string
  name: string
  androidVersion: string
  apiLevel: string
  abi: string
  kind: 'Physical' | 'Emulator'
  online: boolean
}

export type CommandResult = {
  id: string
  command: string
  args: string[]
  exitCode: number | null
  stdout: string
  stderr: string
  durationMs: number
  notFound: boolean
  ranAt: number
}

export type CliStatus = {
  available: boolean
  version: string | null
  binary: string
  devices: DeviceInfo[]
  sidecars: SidecarInfo[]
}

declare module 'orca' {
  interface PluginRequests {
    /** Checks Android CLI availability and discovers connected physical devices & emulators. */
    'cli.status': { output: CliStatus }
    /** Downloads and runs the official Google Android CLI installer for this OS. */
    'cli.install': { output: CommandResult }
    /** Launches the real-time `android device hub` desktop window for screen mirroring & control. */
    'device.hub': { output: { launched: true; message: string } }
    /** Captures a live PNG screenshot from a connected device via ADB. */
    'device.screenshot': {
      input: { deviceId: string }
      output: { dataUrl: string }
    }
    /** Captures a device-only PNG screenshot via ADB and copies it to the system clipboard. */
    'device.copyScreenshot': {
      input: { deviceId: string }
      output: { copied: true; bytes: number }
    }
    /** Starts an offline AVD emulator via `android emulator start <name>`. */
    'emulator.start': {
      input: { name: string }
      output: { started: true; name: string }
    }
    /** Starts `android sidecar run <name>` on a free localhost port and returns its state. */
    'sidecar.start': {
      input: { name: SidecarName }
      output: SidecarInfo
    }
    /** Stops a running sidecar process. */
    'sidecar.stop': {
      input: { name: SidecarName }
      output: SidecarInfo
    }
    /** Opens a local sidecar URL inside Orca Desktop's internal browser tab. */
    'orca.openTab': {
      input: { url: string }
      output: { opened: true }
    }
  }
}
