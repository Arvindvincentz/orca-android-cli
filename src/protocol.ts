// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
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
}

declare module 'orca' {
  interface PluginRequests {
    /** Checks whether `android` is on PATH and returns persisted run history. */
    'cli.status': { output: CliStatus }
    /** Executes `android <args>` safely in the worker and returns the captured output. */
    'cli.run': {
      input: { commandId?: string; args: string[]; cwd?: string }
      output: CommandResult
    }
    /** Clears persisted command history. */
    'cli.clearHistory': { output: { ok: true } }
  }
  interface PluginPanelEvents {
    /** Posted to every open panel after a command finishes. */
    'cli.executed': CommandResult
  }
}
