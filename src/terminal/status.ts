// A pane's status record (harness/acp.md, *A command typed, and how it ended*): what the
// terminal's shell integration writes at every prompt — which shell, how many prompts, whether a
// command runs, how the last one ended — and how terminal_run reads it to know that the command
// it typed has ended.
//
// The record is a small text file of the person's own. It says how the pane is; nothing in it is
// ever run or shown as anything but text, and the one guard that matters — never typing at a
// password prompt — does not rely on it.
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { LOOP } from "../harness.ts"
import { fillPrompt } from "../prompt/fill.ts"
import { cannotClose, plainText, tail } from "./context.ts"
import { isMagic, terminalNames, type TerminalNames } from "./env.ts"

const ST = LOOP.terminal.status
const R = LOOP.terminal.run
const T = LOOP.terminal.tools

export interface StatusRecord {
  id: string
  seq: number
  state: "prompt" | "running"
  exit?: number
  /** At a prompt: a command line actually ran since the prompt before (contract 3). */
  ran?: true
  time?: number
  cwd?: string
  shell?: string
  host?: string
  pid?: number
  /** The terminal wrote it from a user var: what the pane said of itself. */
  uservar?: true
}

/** Where the panes' status records are: what the terminal said, else the runtime directory's
 *  directory of the terminal's name, else the state directory's. The name is the family's that
 *  holds in `env` (env.ts `terminalNames`): a terminal from before the rename keeps its own. */
export function statusDir(env: Record<string, string | undefined> = process.env, home = homedir(), N: TerminalNames = terminalNames(env)): string {
  const abs = (v: string | undefined) => (v && isAbsolute(v) && !/[\u0000-\u001f\u007f]/.test(v) ? v : undefined)
  const said = abs(env[N.status_dir])
  if (said) return said
  const run = abs(env.XDG_RUNTIME_DIR)
  if (run) return join(run, N.dir_name)
  return join(abs(env.XDG_STATE_HOME) ?? join(home, ".local", "state"), N.dir_name)
}

export const statusFile = (dir: string, pane: number) => join(dir, fillPrompt(ST.file, { pane: String(pane) }))

const whole = (v: string, max: number) => (/^\d{1,16}$/.test(v) && Number(v) <= max ? Number(v) : undefined)

/** A record's text as a record, or undefined: unreadable is no record (`kind: status`). */
export function parseStatus(text: string): StatusRecord | undefined {
  if (Buffer.byteLength(text, "utf8") > ST.max_bytes) return undefined
  const lines = text.replace(/\r\n?/g, "\n").split("\n")
  while (lines.length && lines[lines.length - 1] === "") lines.pop()
  if (!isMagic(lines[0], "status")) return undefined
  const f: Record<string, string> = {}
  for (const l of lines.slice(1)) {
    const at = l.indexOf("=")
    if (at <= 0 || l.length - at - 1 > ST.value_max_chars) return undefined
    const k = l.slice(0, at)
    if ((ST.keys as string[]).includes(k) && !(k in f)) f[k] = l.slice(at + 1)
  }
  const id = f.id ?? ""
  const seq = whole(f.seq ?? "", Number.MAX_SAFE_INTEGER)
  if (!new RegExp(ST.id_pattern).test(id) || seq === undefined) return undefined
  const state = f.state === undefined || f.state === "" ? "prompt" : f.state
  if (state !== "prompt" && state !== "running") return undefined
  const exit = f.exit === undefined ? undefined : whole(f.exit, 255)
  const line = (v: string | undefined, max: number) => (v === undefined ? undefined : plainText(v).replace(/\s+/g, " ").trim().slice(0, max) || undefined)
  const time = whole(f.time ?? "", Number.MAX_SAFE_INTEGER)
  const pid = whole(f.pid ?? "", 0x7fffffff)
  const cwd = line(f.cwd, LOOP.terminal.context.cwd_max_chars)
  const shell = line(f.shell, LOOP.terminal.context.shell_max_chars)
  const host = line(f.host, ST.host_max_chars)
  const uservar = f.via === ST.via_uservar
  return {
    id,
    seq,
    state,
    ...(exit !== undefined ? { exit } : {}),
    ...(f.ran === "1" && state === "prompt" ? { ran: true as const } : {}),
    ...(time !== undefined ? { time } : {}),
    ...(cwd ? { cwd } : {}),
    ...(shell ? { shell } : {}),
    ...(host ? { host } : {}),
    // A process id is of this machine: one that came by user var says nothing here.
    ...(pid !== undefined && pid > 0 && !uservar ? { pid } : {}),
    ...(uservar ? { uservar: true as const } : {}),
  }
}

const processAlive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM"
  }
}

/** The record in a file, or undefined: no file, not the person's own regular file, writable by
 *  others, too large, unreadable, or of a shell that is gone. Never throws. */
export function readStatus(path: string, o: { uid?: number; alive?: (pid: number) => boolean } = {}): StatusRecord | undefined {
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch {
    return undefined
  }
  try {
    const s = fstatSync(fd)
    if (!s.isFile() || s.uid !== (o.uid ?? process.getuid?.() ?? -1) || s.mode & 0o022 || s.size > ST.max_bytes) return undefined
    const buf = Buffer.alloc(ST.max_bytes + 1)
    const n = readSync(fd, buf, 0, buf.length, 0)
    const rec = parseStatus(buf.subarray(0, n).toString("utf8"))
    if (rec?.pid !== undefined && !(o.alive ?? processAlive)(rec.pid)) return undefined
    return rec
  } catch {
    return undefined
  } finally {
    closeSync(fd)
  }
}

// ── the pane's last line ────────────────────────────────────────────────────────────────────

const PASSWORD = R.password.map((p) => new RegExp(p, "i"))
const CONFIRM = R.confirm.map((p) => new RegExp(p, "i"))

/** The last line of a pane's text that is not blank, made plain. */
export function lastLine(paneText: string): string {
  const lines = plainText(paneText).split("\n")
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i]!.trim()) return lines[i]!.trim()
  return ""
}

/** What the pane asks the person, by its last line: a password or a code, a confirmation, or
 *  nothing recognisable. */
export function asked(paneText: string): "password" | "confirm" | undefined {
  const line = lastLine(paneText)
  if (!line) return undefined
  if (PASSWORD.some((r) => r.test(line))) return "password"
  if (CONFIRM.some((r) => r.test(line))) return "confirm"
  return undefined
}

// ── before typing, and after ────────────────────────────────────────────────────────────────

/** Whether a command may be typed now (`kind: ready`): never at a password prompt; not into a
 *  pane where a command runs, unless the call says the pane is at a prompt. */
export function ready(o: { record: StatusRecord | undefined; paneText: string; atPrompt?: boolean }): "ok" | "at_password" | "busy" {
  if (asked(o.paneText) === "password") return "at_password"
  if (o.record?.state === "running" && !o.atPrompt) return "busy"
  return "ok"
}

export type Ended = { ended: true; exit?: number; other?: true; host?: string }

/** What a record read after typing says, against the one read before (`kind: await`): the
 *  command ended — in the same shell, with its status, or at another shell's prompt — or nothing yet. */
export function judgeAwait(before: StatusRecord | undefined, now: StatusRecord | undefined): Ended | undefined {
  if (!now || now.state !== "prompt") return undefined
  if (before && now.id === before.id) return now.seq > before.seq ? { ended: true, ...(now.exit !== undefined ? { exit: now.exit } : {}) } : undefined
  return { ended: true, other: true, ...(now.host ? { host: now.host } : {}) }
}

/** The end of what the pane shows after a command: from the line the command was typed on,
 *  where that line is found, cut to the lines and characters an answer carries. */
export function outputAfter(paneText: string, command: string): string {
  const text = plainText(paneText)
  const lines = text.split("\n")
  let from = -1
  for (let i = lines.length - 1; i >= 0; i--)
    if (lines[i]!.endsWith(command)) {
      from = i
      break
    }
  const kept = from === -1 ? lines : lines.slice(from)
  return tail(kept.join("\n"), R.output_lines, R.output_chars).text
}

/** Text of the pane inside an answer: wrapped as untrusted terminal text, as terminal_read's is. */
export function wrapped(pane: number, text: string, head: string): string {
  if (!text.trim()) return ""
  const n = String(text.split("\n").length)
  return [head, fillPrompt(T.texts.read_head, { pane: String(pane), lines: n }), cannotClose(text), T.texts.read_tail, fillPrompt(T.texts.read_note, { pane: String(pane), lines: n })].join("\n")
}

export type RunOutcome =
  /** `reported`: the record that said so came by user var — the remote shell's word only. */
  | { kind: "ended"; exit?: number; other?: true; host?: string; ms: number; reported?: true }
  | { kind: "running"; ms: number }
  | { kind: "waiting"; what: "password" | "confirm"; ms: number }
  | { kind: "typed" }

/** Wait for the command that was just typed (`kind: await`). `read`: the pane's record now;
 *  `look`: the pane's last lines now. Ends early on `signal` — the wait is given up, never the
 *  command — answering as if the time were up. */
export async function awaitCommand(o: {
  before: StatusRecord | undefined
  read: () => StatusRecord | undefined
  look: () => Promise<string>
  /** The call said the pane takes commands although a program runs there: no record tells its end. */
  atPrompt?: boolean
  signal?: AbortSignal
  waitMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}): Promise<RunOutcome> {
  const now = o.now ?? Date.now
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const start = now()
  const waitMs = o.waitMs ?? R.wait_seconds * 1000
  if (o.atPrompt) return { kind: "typed" }
  let seen = o.before !== undefined
  let nextLook = R.input_first_ms
  for (;;) {
    const rec = o.read()
    if (rec) seen = true
    const end = judgeAwait(o.before, rec)
    const ms = now() - start
    if (end) return { kind: "ended", ...(end.exit !== undefined ? { exit: end.exit } : {}), ...(end.other ? { other: true as const } : {}), ...(end.host ? { host: end.host } : {}), ms, ...(rec?.uservar ? { reported: true as const } : {}) }
    // A shell that writes no record: nothing will ever say the end.
    if (!seen && ms >= R.input_first_ms) return { kind: "typed" }
    if (ms >= waitMs || o.signal?.aborted) return { kind: "running", ms }
    if (ms >= nextLook) {
      nextLook = ms + R.input_check_ms
      let text = ""
      try {
        text = await o.look()
      } catch {}
      const what = asked(text)
      // Still not ended while the pane asks: it waits for the person.
      if (what && !judgeAwait(o.before, o.read())) return { kind: "waiting", what, ms: now() - start }
    }
    await sleep(R.poll_ms)
  }
}

const secs = (ms: number) => (ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60_000)}m ${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}s`)

/** What terminal_run answers (`kind: answer`): how the command ended, and — never for the
 *  display, only for the model — the end of the pane's text, wrapped. */
export function runAnswer(o: { pane: number; command: string; outcome: RunOutcome; paneText?: string }): { output: string; fact: string; exit?: number } {
  const X = R.texts
  const base = { pane: String(o.pane), command: o.command }
  const out = o.outcome
  if (out.kind === "typed") return { output: fillPrompt(T.texts.typed, base), fact: X.fact_typed }
  const shown = o.paneText !== undefined ? outputAfter(o.paneText, o.command) : ""
  if (out.kind === "ended") {
    const head = out.other
      ? fillPrompt(X.ended_other_shell, { ...base, took: secs(out.ms), host: out.host ? fillPrompt(X.host, { host: out.host }) : "" })
      : out.exit === undefined
        ? fillPrompt(X.ended_no_status, { ...base, took: secs(out.ms) })
        : fillPrompt(X.ended, { ...base, took: secs(out.ms), exit: String(out.exit) })
    // What came only by user var is what anything printing to the pane could have said.
    if (out.reported) return { output: [`${head} ${X.unverified}`, wrapped(o.pane, shown, X.output)].filter(Boolean).join("\n"), fact: X.fact_ended }
    const known = out.exit !== undefined && !out.other
    return { output: [head, wrapped(o.pane, shown, X.output)].filter(Boolean).join("\n"), fact: known ? "" : X.fact_ended, ...(known ? { exit: out.exit } : {}) }
  }
  if (out.kind === "waiting") return { output: [fillPrompt(X.waiting, { ...base, what: out.what === "password" ? X.what_password : X.what_confirm }), wrapped(o.pane, shown, X.shown)].filter(Boolean).join("\n"), fact: X.fact_waiting }
  return { output: [fillPrompt(X.running, { ...base, seconds: String(Math.round(out.ms / 1000)) }), wrapped(o.pane, shown, X.shown)].filter(Boolean).join("\n"), fact: X.fact_running }
}
