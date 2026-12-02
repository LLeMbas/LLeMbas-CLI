// Acting in the person's pane (harness/acp.md, *A terminal as the client*): the terminal's own
// command-line program, run as an argument list — never through a shell — to type into a pane
// or to read one.
import { spawn } from "node:child_process"
import { accessSync, constants, statSync } from "node:fs"
import { LOOP } from "../harness.ts"
import { fillPrompt } from "../prompt/fill.ts"
import { cannotClose, plainText, tail } from "./context.ts"
import { terminalNames } from "./env.ts"

const T = LOOP.terminal.tools
const TX = T.texts

/** What is run to type into a pane, and what it is given on standard input (`kind: argv`). */
export function sendArgv(executable: string, pane: number, command: string, enter = true): { argv: string[]; stdin: string } {
  // A carriage return is what the Enter key sends. Placed (acp.md, *A command placed at the
  // prompt*): the command alone — the Enter is the person's.
  return { argv: [executable, "cli", "send-text", "--pane-id", String(pane), "--no-paste"], stdin: enter ? `${command}\r` : command }
}

/** What is run to read a pane: the screen and `lines` of scrollback above it. */
export function readArgv(executable: string, pane: number, lines: number): { argv: string[] } {
  return { argv: [executable, "cli", "get-text", "--pane-id", String(pane), "--start-line", String(-lines)] }
}

/** How many lines a read gives: the default, or what was asked, up to the most. */
export function readLines(asked: number | undefined): number {
  return Number.isInteger(asked) && asked! >= 1 ? Math.min(asked!, T.read_lines_max) : T.read_lines_default
}

/** The command as it is typed, or why it is not (`kind: command`): one line of plain text. */
export function typedCommand(command: string): { command: string } | { refused: string } {
  const line = command.trim()
  if (!line) return { refused: TX.empty }
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(line)) return { refused: TX.control }
  if (line.length > T.command_max_chars) return { refused: fillPrompt(TX.too_long, { max: String(T.command_max_chars) }) }
  return { command: line }
}

/** What terminal_read answers from what the terminal's program printed (`kind: read`): the blank
 *  end dropped, the last `lines` lines, made plain, wrapped as untrusted terminal text. */
export function readResult(pane: number, stdout: string, lines: number): string {
  const text = plainText(stdout)
  if (!text.trim()) return fillPrompt(TX.read_empty, { pane: String(pane) })
  const kept = tail(text, lines, T.read_max_chars).text
  const n = String(kept.split("\n").length)
  return [fillPrompt(TX.read_head, { pane: String(pane), lines: n }), cannotClose(kept), TX.read_tail, fillPrompt(TX.read_note, { pane: String(pane), lines: n })].join("\n")
}

export class PaneError extends Error {}

/** One plain line of what a program wrote to standard error. */
const errorLine = (s: string) => plainText(s).split("\n").map((l) => l.trim()).find(Boolean)?.slice(0, T.error_max_chars) ?? ""

/** Run the terminal's program and wait for it: its standard output, or a PaneError in words.
 *  The child is killed at the timeout, on `signal`, and with this process. */
export function runProgram(o: { argv: string[]; stdin?: string; what: string; signal?: AbortSignal; timeoutMs?: number; env?: Record<string, string | undefined> }): Promise<string> {
  const exe = o.argv[0]!
  try {
    if (!statSync(exe).isFile()) throw new Error("not a file")
    accessSync(exe, constants.X_OK)
  } catch {
    return Promise.reject(new PaneError(fillPrompt(TX.no_program, { path: exe, variable: terminalNames(o.env ?? process.env).executable })))
  }
  const seconds = T.timeout_seconds
  return new Promise<string>((res, rej) => {
    // An argument list: nothing of the command is read by a shell here.
    const child = spawn(exe, o.argv.slice(1), { stdio: [o.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"], env: (o.env ?? process.env) as NodeJS.ProcessEnv, shell: false })
    let out = ""
    let err = ""
    let settled = false
    const kill = () => {
      try {
        child.kill("SIGKILL")
      } catch {}
    }
    const settle = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      o.signal?.removeEventListener("abort", onAbort)
      process.off("exit", kill)
      fn()
    }
    const onAbort = () => (kill(), settle(() => rej(new PaneError("cancelled"))))
    const timer = setTimeout(() => (kill(), settle(() => rej(new PaneError(fillPrompt(TX.timeout, { seconds: String(seconds) }))))), o.timeoutMs ?? seconds * 1000)
    o.signal?.addEventListener("abort", onAbort, { once: true })
    process.once("exit", kill)
    child.stdout!.on("data", (d: Buffer) => {
      if (out.length < 4_000_000) out += d.toString()
    })
    child.stderr!.on("data", (d: Buffer) => {
      if (err.length < 20_000) err += d.toString()
    })
    child.on("error", (e) => settle(() => rej(new PaneError(fillPrompt(TX.failed, { what: o.what, error: errorLine(e.message) || "it could not be started" })))))
    child.on("close", (code, sig) =>
      settle(() => (code === 0 ? res(out) : rej(new PaneError(fillPrompt(TX.failed, { what: o.what, error: errorLine(err) || (sig ? `stopped by ${sig}` : `exit ${code}`) }))))),
    )
    if (o.stdin !== undefined) {
      child.stdin!.on("error", () => {})
      child.stdin!.end(o.stdin)
    }
  })
}
