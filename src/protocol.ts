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
  lastCommand: CommandResult | null
  history: CommandResult[]
  sidecars: SidecarInfo[]
}

declare module 'orca' {
  interface PluginRequests {
    /** Checks whether `android` is available (PATH or standard install path) and returns history & sidecar state. */
    'cli.status': { output: CliStatus }
    /** Downloads and runs the official Google Android CLI installer for this OS. */
    'cli.install': { output: CommandResult }
    /** Executes `android <args>` safely in the worker and returns the captured output. */
    'cli.run': {
      input: { commandId?: string; args: string[]; cwd?: string }
      output: CommandResult
    }
    /** Clears persisted command history. */
    'cli.clearHistory': { output: { ok: true } }
    /** Lists both connected physical ADB devices and Android Virtual Devices (emulators). */
    'cli.devices': { output: CommandResult }
    /** Launches the real-time `android device hub` desktop window for screen mirroring & control. */
    'device.hub': { output: { launched: true; message: string } }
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
  }
  interface PluginPanelEvents {
    /** Posted to every open panel after a command finishes. */
    'cli.executed': CommandResult
  }
}
