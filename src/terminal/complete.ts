// A shell line completed (harness/acp.md, *A terminal as the client*): `lembas complete --shell`.
// The line so far on standard input, the suggested rest of it on standard output — from the
// account's autocomplete model, through the same request `_lembas/complete` makes.
//
// No session, no project, no configuration but the login; no tool. What comes back is model
// output: one plain line for the terminal to show, never run here.
import { closeSync, fstatSync, openSync, readSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, resolve } from "node:path"
import { parseArgs } from "node:util"
import { completeOnServer, currentLogin, NOT_LOGGED_IN, type Login } from "../acp/editor.ts"
import { RpcError } from "../acp/rpc.ts"
import { LOOP } from "../harness.ts"
import { fillPrompt } from "../prompt/fill.ts"
import { ESCAPES, saidDir } from "./context.ts"
import { completeModel } from "./models.ts"
import { secretIn } from "./secrets.ts"
import { gate, settingsFor, type Effective } from "./settings.ts"

const C = LOOP.terminal.complete
const TX = C.texts

export type Shell = "bash" | "zsh" | "fish"
export const isShell = (s: unknown): s is Shell => typeof s === "string" && (C.shells as string[]).includes(s)

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g

/** The commands of a history file's text, oldest first, as the shell writes them. */
export function historyCommands(text: string, shell: Shell): string[] {
  const out: string[] = []
  const lines = text.split("\n")
  if (shell === "fish") {
    for (const l of lines) if (l.startsWith("- cmd: ")) out.push(l.slice(7).replace(/\\n/g, " ").replace(/\\\\/g, "\\"))
    return out
  }
  let cont = ""
  for (let l of lines) {
    if (shell === "zsh") {
      // A command continued over lines ends each line but the last with a backslash.
      if (cont) {
        l = `${cont} ${l}`
        cont = ""
      } else l = l.replace(/^: \d+:\d+;/, "")
      if (l.endsWith("\\")) {
        cont = l.slice(0, -1)
        continue
      }
    } else if (/^#\d+$/.test(l)) continue
    out.push(l)
  }
  return out
}

/** The last commands of a history that are sent: one plain line each, none that looks as if it
 *  holds a secret, none that repeats the one before it (`kind: history`). */
export function recentCommands(text: string, shell: Shell, max = C.history_lines): string[] {
  const out: string[] = []
  for (const raw of historyCommands(text, shell)) {
    const line = raw.replace(ESCAPES, "").replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, C.history_line_max_chars)
    if (!line || secretIn(line, "history") || out[out.length - 1] === line) continue
    out.push(line)
  }
  return out.slice(-max)
}

/** The end of a history file — its last `history_read_bytes`, from the first whole line. Empty
 *  when it cannot be read: a history is a help, never a reason to fail. */
export function readHistoryTail(file: string): string {
  let fd: number
  try {
    fd = openSync(file, "r")
  } catch {
    return ""
  }
  try {
    const s = fstatSync(fd)
    if (!s.isFile()) return ""
    const want = Math.min(s.size, C.history_read_bytes)
    const buf = Buffer.alloc(want)
    const got = readSync(fd, buf, 0, want, s.size - want)
    const text = buf.subarray(0, got).toString("utf8")
    return s.size > want ? text.slice(text.indexOf("\n") + 1) : text
  } catch {
    return ""
  } finally {
    closeSync(fd)
  }
}

/** The request's `prefix`: a prompt made for a command line (`kind: shell_prompt`). */
export function shellPrompt(o: { shell: Shell; cwd?: string; line: string; history?: string[]; home?: string }): string {
  // A terminal that does not know the pane's directory still gets a suggestion.
  const head = [fillPrompt(TX.shell, { shell: o.shell }), o.cwd === undefined ? TX.no_cwd : fillPrompt(TX.cwd, { cwd: saidDir(o.cwd, "", o.home ?? homedir()).replace(CONTROL, " ") })]
  if (o.history?.length) head.push(TX.history, ...o.history)
  return [...head, TX.line, o.line].join("\n")
}

/** The line read from standard input: one line break at its very end is not part of it. Undefined:
 *  nothing to complete — empty, of several lines, or longer than is sent. */
export function typedLine(stdin: string): string | undefined {
  const line = stdin.replace(/\r?\n$/, "")
  if (!line.trim() || /[\r\n]/.test(line) || Buffer.byteLength(line, "utf8") > C.line_max_bytes) return undefined
  return line
}

/** What is printed of what the model answered (`kind: suggestion`): its first line, plain, without
 *  a repeat of the typed line, cut; "" when nothing is left to suggest. */
export function suggestion(text: string, line: string): string {
  // Escape sequences go whole, so no tail of one is left as text.
  let s = text.replace(ESCAPES, "").split(/\r\n|\r|\n|\u2028|\u2029/)[0]!.replace(CONTROL, "")
  if (line.trim() && s.startsWith(line)) s = s.slice(line.length)
  s = s.slice(0, C.suggestion_max_chars)
  return s.trim() ? s.replace(/\s+$/, "") : ""
}

export interface CompleteIO {
  stdin: string
  out(text: string): void
  err(line: string): void
  /** The login, when the test gives its own. */
  login?: Login | undefined
  /** The terminal's autocomplete model, when the test gives its own (null: none chosen). */
  choice?: string | null
  /** The terminal's settings for the directory, when the test gives its own. */
  settings?: Effective
  /** The environment (`LEMBAS_COMPLETE_DEBUG`); the process's own when not given. */
  env?: Record<string, string | undefined>
}

/** `lembas complete …`: the exit status. */
export async function completeCommand(args: string[], io: CompleteIO): Promise<number> {
  let values: { shell?: string; cwd?: string; history?: string; "timeout-ms"?: string; model?: string; debug?: boolean }
  try {
    values = parseArgs({ args, options: { shell: { type: "string" }, cwd: { type: "string" }, history: { type: "string" }, "timeout-ms": { type: "string" }, model: { type: "string" }, debug: { type: "boolean" } } }).values
  } catch (e) {
    io.err(`lembas complete: ${(e as Error).message.split("\n")[0]}`)
    io.err(TX.usage)
    return 2
  }
  // One line per decision, for a terminal to show a person why nothing came: lengths and
  // names, never the line, the history or the suggestion.
  const env = io.env ?? process.env
  const debugging = values.debug === true || /^(1|true|yes|on)$/i.test(env[C.debug_env] ?? "")
  const debug = (what: string) => void (debugging && io.err(fillPrompt(TX.debug, { what: what.replace(CONTROL, " ") })))
  const bad = (why: string) => (debug(`arguments refused: ${why}`), io.err(`lembas complete: ${why}`), io.err(TX.usage), 2)
  if (!isShell(values.shell)) return bad(`--shell must be one of ${C.shells.join(", ")}`)
  if (values.cwd !== undefined && !isAbsolute(values.cwd)) return bad("--cwd must be an absolute directory")
  let timeout = C.timeout_ms_default
  if (values["timeout-ms"] !== undefined) {
    const n = Number(values["timeout-ms"])
    if (!Number.isFinite(n) || n <= 0) return bad("--timeout-ms must be a number of milliseconds")
    timeout = Math.min(C.timeout_ms_max, Math.max(C.timeout_ms_min, Math.round(n)))
  }
  const cwd = values.cwd !== undefined ? resolve(values.cwd) : undefined
  debug(`shell ${values.shell}, cwd ${cwd ?? "not given"}, timeout ${timeout} ms, standard input ${Buffer.byteLength(io.stdin, "utf8")} bytes`)
  const line = typedLine(io.stdin)
  if (line === undefined) return debug(`nothing to complete: the line is ${!io.stdin.replace(/\r?\n$/, "").trim() ? "empty" : /[\r\n]/.test(io.stdin.replace(/\r?\n$/, "")) ? "of several lines" : `longer than ${C.line_max_bytes} bytes`} — no request`), 0
  // A line that looks as if it holds a secret is not sent anywhere (loop.json terminal.secrets):
  // said, and the rule named in the debug line — never the line.
  const secret = secretIn(line)
  if (secret) return debug(`the line looks as if it holds a secret (rule ${secret}) — no request`), io.err(TX.secret), 0
  // The terminal's settings for that directory (acp.md, *The terminal's settings*): where
  // autocomplete was set to false nothing is asked. A default is not a refusal.
  let settings: Effective | undefined
  try {
    settings = "settings" in io ? io.settings : settingsFor(cwd ?? "/")
  } catch {}
  if (settings) {
    debug(`settings: ${["ai", "autocomplete", "autocomplete_model"].map((k) => `${k}=${String(settings.effective[k])} (${settings.from[k]})`).join(", ")}`)
    const off = gate(settings)
    if (off) return debug("turned off — no request"), io.err(fillPrompt(TX.off, off)), 0
  }
  const login = "login" in io ? io.login : currentLogin()
  if (!login) return debug("not logged in — no request"), io.err(`lembas complete: ${NOT_LOGGED_IN}`), 1
  debug(`login: ${login.instance.base_url}`)
  const history = values.history ? recentCommands(readHistoryTail(resolve(values.history)), values.shell) : []
  if (values.history) debug(`history: ${history.length} commands sent`)
  // The terminal's own autocomplete model (acp.md, *The terminal's two models*): the quick
  // switch, else the person's choice for the terminal in that directory; with neither the server decides.
  const kept = settings?.effective.autocomplete_model
  const { model, from } = completeModel({ quick: values.model, choice: "choice" in io ? io.choice : typeof kept === "string" ? kept : null })
  debug(`model: ${model ?? "none named — the server decides"} (${from})`)
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), timeout)
  const started = Date.now()
  const took = () => `${Date.now() - started} ms`
  try {
    debug(`request: POST /v1/lembas/complete, line of ${Buffer.byteLength(line, "utf8")} bytes, max_tokens ${C.max_tokens}`)
    const r = await completeOnServer(login, { prefix: shellPrompt({ shell: values.shell, ...(cwd !== undefined ? { cwd } : {}), line, history }), suffix: "", language: values.shell, max_tokens: C.max_tokens, ...(model ? { model } : {}) }, abort.signal)
    const out = suggestion(r.text, line)
    debug(`answered in ${took()} by ${r.model ?? "a model the server did not name"}: ${r.text.length} characters, ${out.length} printed${out ? "" : " — nothing left to suggest"}`)
    io.out(out)
    return 0
  } catch (e) {
    // No suggestion in time: not an error — the request is closed and nothing is printed.
    if (abort.signal.aborted) return debug(`no answer in ${timeout} ms — the request was closed`), io.err(fillPrompt(TX.timeout, { ms: String(timeout) })), 0
    const reason = e instanceof RpcError ? (e.data as { reason?: string } | undefined)?.reason : undefined
    debug(`refused after ${took()}: ${reason ?? "error"} — ${(e as Error).message.split("\n")[0]}`)
    // Nobody has chosen an autocomplete model: quiet, with where to choose one.
    if (reason === "no_model") return io.err(TX.no_model), 0
    // Too many at once: the next pause in typing tries again.
    if (reason === "busy") return 0
    io.err(`lembas complete: ${(e as Error).message.split("\n")[0]}`)
    return 1
  } finally {
    clearTimeout(timer)
  }
}
