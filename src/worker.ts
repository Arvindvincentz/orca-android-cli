import { execFile } from 'node:child_process'
import type { OrcaWorkerApi } from 'orca/worker'
import type { CliStatus, CommandResult } from './protocol'

const HISTORY_KEY = 'history'
const MAX_HISTORY = 10
const MAX_OUTPUT_CHARS = 32_000
const DEFAULT_TIMEOUT_MS = 15_000

export type ExecOutput = {
  exitCode: number | null
  stdout: string
  stderr: string
  notFound: boolean
}

export type CommandRunner = (
  binary: string,
  args: string[],
  options?: { cwd?: string; timeoutMs?: number }
) => Promise<ExecOutput>

function truncateOutput(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n... [truncated ${text.length - MAX_OUTPUT_CHARS} chars]`
}

export const defaultCommandRunner: CommandRunner = (binary, args, options) =>
  new Promise((resolve) => {
    execFile(
      binary,
      args,
      {
        cwd: options?.cwd,
        timeout: options?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
        windowsHide: true
      },
      (error, stdout, stderr) => {
        const out = typeof stdout === 'string' ? stdout : String(stdout ?? '')
        const err = typeof stderr === 'string' ? stderr : String(stderr ?? '')

        if (!error) {
          resolve({ exitCode: 0, stdout: out, stderr: err, notFound: false })
          return
        }

        const errWithCode = error as NodeJS.ErrnoException & { status?: number | null }
        if (errWithCode.code === 'ENOENT') {
          resolve({
            exitCode: null,
            stdout: '',
            stderr:
              'android CLI was not found on PATH. Install it using the Setup guide and restart Orca.',
            notFound: true
          })
          return
        }

        const exitCode = typeof errWithCode.code === 'number' ? errWithCode.code : (errWithCode.status ?? 1)
        resolve({
          exitCode,
          stdout: out,
          stderr: err || error.message,
          notFound: false
        })
      }
    )
  })

function isCommandResult(value: unknown): value is CommandResult {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (
    typeof record.id === 'string' &&
    typeof record.command === 'string' &&
    Array.isArray(record.args) &&
    typeof record.ranAt === 'number'
  )
}

async function readHistory(orca: OrcaWorkerApi): Promise<CommandResult[]> {
  const stored = await orca.storage.get(HISTORY_KEY)
  if (!Array.isArray(stored)) return []
  return stored.filter(isCommandResult).slice(0, MAX_HISTORY)
}

function invalidParams(message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string }
  err.code = 'invalid_params'
  return err
}

export function createWorker(runner: CommandRunner = defaultCommandRunner) {
  return function activate(orca: OrcaWorkerApi): void {
    orca.panels.handle('cli.status', async (): Promise<CliStatus> => {
      const [probe, history] = await Promise.all([
        runner('android', ['--version'], { timeoutMs: 5000 }),
        readHistory(orca)
      ])
      const versionLine = probe.stdout.trim().split(/\r?\n/)[0] || null
      return {
        available: !probe.notFound && probe.exitCode === 0,
        version: !probe.notFound && probe.exitCode === 0 ? versionLine : null,
        binary: 'android',
        lastCommand: history[0] ?? null,
        history
      }
    })

    orca.panels.handle('cli.run', async (input): Promise<CommandResult> => {
      if (!input || !Array.isArray(input.args) || input.args.length === 0) {
        throw invalidParams('cli.run requires a non-empty args array.')
      }
      const args = input.args.map((arg) => {
        if (typeof arg !== 'string' || arg.includes('\0')) {
          throw invalidParams('All command arguments must be valid strings.')
        }
        return arg
      })

      const started = Date.now()
      const execResult = await runner('android', args, { cwd: input.cwd })
      const durationMs = Math.max(0, Date.now() - started)

      const result: CommandResult = {
        id: `${started}-${Math.random().toString(36).slice(2, 8)}`,
        command: `android ${args.join(' ')}`,
        args,
        exitCode: execResult.exitCode,
        stdout: truncateOutput(execResult.stdout),
        stderr: truncateOutput(execResult.stderr),
        durationMs,
        notFound: execResult.notFound,
        ranAt: started
      }

      const history = [result, ...(await readHistory(orca))].slice(0, MAX_HISTORY)
      await orca.storage.set(HISTORY_KEY, history)
      orca.panels.post('cli.executed', result)
      return result
    })

    orca.panels.handle('cli.clearHistory', async () => {
      await orca.storage.delete(HISTORY_KEY)
      return { ok: true }
    })
  }
}

export default createWorker()
