// A command placed at the prompt (harness/acp.md, *A command placed at the prompt*): in the
// display's manual mode terminal_run types the command at the person's prompt and does not press
// Enter. Their Enter runs it, they may change it first, Ctrl+C dismisses it. This is everything
// that judges: whether the prompt is free, what became of the line, and what the model is told.
//
// Pane text and records are what a screen and a shell said: data, never run, never trusted for
// more than which sentence is answered.
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs"
import { join } from "node:path"
import { LOOP } from "../harness.ts"
import { fillPrompt } from "../prompt/fill.ts"
import { plainText } from "./context.ts"
import { asked, lastLine, outputAfter, wrapped, type StatusRecord } from "./status.ts"
import { isMagic } from "./env.ts"

const P = LOOP.terminal.place
const R = LOOP.terminal.run
const X = P.texts

// ── the input mark ──────────────────────────────────────────────────────────────────────────

export interface InputMark {
  id: string
  seq: number
  typed: boolean
}

export const inputFile = (dir: string, pane: number) => join(dir, fillPrompt(P.input.file, { pane: String(pane) }))

/** The terminal's input mark as text, or undefined: unreadable is no mark. */
export function parseInputMark(text: string): InputMark | undefined {
  const lines = text.replace(/\r\n?/g, "\n").split("\n")
  if (!isMagic(lines[0], "input")) return undefined
  const f: Record<string, string> = {}
  for (const l of lines.slice(1)) {
    const at = l.indexOf("=")
    if (at > 0 && !(l.slice(0, at) in f)) f[l.slice(0, at)] = l.slice(at + 1)
  }
  if (!new RegExp(LOOP.terminal.status.id_pattern).test(f.id ?? "") || !/^\d{1,16}$/.test(f.seq ?? "") || (f.typed !== "0" && f.typed !== "1")) return undefined
  return { id: f.id!, seq: Number(f.seq), typed: f.typed === "1" }
}

/** The mark in a file — the person's own regular file, writable by nobody else — or undefined. */
export function readInputMark(path: string, o: { uid?: number } = {}): InputMark | undefined {
  let fd: number
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch {
    return undefined
  }
  try {
    const s = fstatSync(fd)
    if (!s.isFile() || s.uid !== (o.uid ?? process.getuid?.() ?? -1) || s.mode & 0o022 || s.size > P.input.max_bytes) return undefined
    const buf = Buffer.alloc(P.input.max_bytes)
    return parseInputMark(buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString("utf8"))
  } catch {
    return undefined
  } finally {
    closeSync(fd)
  }
}

// ── is the prompt free? ─────────────────────────────────────────────────────────────────────

const PROMPT_END = new RegExp(P.prompt_end, "u")

/** Whether the person's prompt is empty (`kind: prompt`) — the one place that decides it. The
 *  most certain first: a record that says a command runs; the terminal's input mark, while it is
 *  of the record's own prompt; else the pane's last line, free when it ends in a prompt character.
 *  `by`: what decided. Nothing is ever added to what the person typed. */
export function promptFree(o: { record: StatusRecord | undefined; input?: InputMark | undefined; paneText: string }): { free: boolean; by: "record" | "input" | "line" } {
  if (o.record?.state === "running") return { free: false, by: "record" }
  // A record that came by user var is the remote shell's word (spec 3.15.0): it may say a command
  // runs — a refusal costs nothing — but never that the prompt is free; the pane is read instead.
  if (o.input && o.record && !o.record.uservar && o.input.id === o.record.id && o.input.seq === o.record.seq) return { free: !o.input.typed, by: "input" }
  return { free: PROMPT_END.test(lastLine(o.paneText)), by: "line" }
}

// ── what became of it ───────────────────────────────────────────────────────────────────────

export type PlacedJudgement = { outcome: "ran"; exit?: number; other?: true; host?: string } | { outcome: "dismissed" } | { outcome: "running" }

/** What a record read after placing says, against the one read before (`kind: placed`): the
 *  person ran the line (the shell says a command ran, or one was seen running), dismissed it (a
 *  new prompt and no command ran), has it running — or nothing yet (undefined). */
export function judgePlaced(before: { id: string; seq: number }, now: StatusRecord | undefined, sawRunning = false): PlacedJudgement | undefined {
  if (!now) return undefined
  if (now.id !== before.id) return now.state === "prompt" ? { outcome: "ran", other: true, ...(now.host ? { host: now.host } : {}) } : undefined
  if (now.state === "running") return { outcome: "running" }
  if (now.seq <= before.seq) return undefined
  if (now.ran || sawRunning) return { outcome: "ran", ...(now.exit !== undefined ? { exit: now.exit } : {}) }
  return { outcome: "dismissed" }
}

export type PlacedOutcome =
  | { kind: "ran"; exit?: number; other?: true; host?: string; ms: number; reported?: true }
  | { kind: "dismissed"; ms: number }
  | { kind: "left"; ms: number; stopped?: true }
  | { kind: "running"; ms: number }
  | { kind: "waiting"; what: "password" | "confirm"; ms: number }
  | { kind: "unknown" }

/** Wait for the person (`kind: placed`). `read`: the pane's record now; `look`: its last lines;
 *  `free`: whether the prompt is found free again. Ends early on `signal`: the wait is given up,
 *  never the line. */
export async function awaitPlaced(o: {
  before: StatusRecord | undefined
  read: () => StatusRecord | undefined
  look: () => Promise<string>
  free?: () => Promise<boolean>
  /** The person pressed Enter: the line no longer stands at the prompt. */
  entered?: () => void
  atPrompt?: boolean
  signal?: AbortSignal
  waitMs?: number
  runWaitMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}): Promise<PlacedOutcome> {
  // No record to compare with: nothing will ever say what became of it.
  if (!o.before || o.atPrompt) return { kind: "unknown" }
  const now = o.now ?? Date.now
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const start = now()
  const waitMs = o.waitMs ?? P.wait_seconds * 1000
  const runWaitMs = o.runWaitMs ?? R.wait_seconds * 1000
  let ranAt: number | undefined
  let nextLook = 0
  for (;;) {
    const rec = o.read()
    const j = judgePlaced(o.before, rec, ranAt !== undefined)
    const ms = now() - start
    if (j?.outcome === "ran") return { kind: "ran", ...(j.exit !== undefined ? { exit: j.exit } : {}), ...(j.other ? { other: true as const } : {}), ...(j.host ? { host: j.host } : {}), ms, ...(rec?.uservar ? { reported: true as const } : {}) }
    if (j?.outcome === "dismissed") return { kind: "dismissed", ms }
    if (j?.outcome === "running" && ranAt === undefined) {
      // The person pressed Enter: from here it is a typed command that is waited for.
      ranAt = now()
      nextLook = R.input_first_ms
      o.entered?.()
    }
    if (o.signal?.aborted) return ranAt !== undefined ? { kind: "running", ms: now() - ranAt } : { kind: "left", ms, stopped: true }
    if (ranAt !== undefined) {
      const run = now() - ranAt
      if (run >= runWaitMs) return { kind: "running", ms: run }
      if (run >= nextLook) {
        nextLook = run + R.input_check_ms
        let text = ""
        try {
          text = await o.look()
        } catch {}
        const what = asked(text)
        if (what && judgePlaced(o.before, o.read(), true)?.outcome === "running") return { kind: "waiting", what, ms: now() - ranAt }
      }
    } else if (ms >= waitMs) {
      // Cleared without Enter: the line is gone and the prompt is free again.
      let free = false
      try {
        free = (await o.free?.()) === true
      } catch {}
      return free ? { kind: "dismissed", ms } : { kind: "left", ms }
    }
    await sleep(R.poll_ms)
  }
}

// ── the line as it was run ──────────────────────────────────────────────────────────────────

/** The prompt as this shell draws it: what stands before the command on the pane's last line
 *  right after placing. Undefined when that line does not end with the command. */
export function promptOf(paneText: string, command: string): string | undefined {
  const line = lastLine(paneText)
  return line.endsWith(command) ? line.slice(0, line.length - command.length) : undefined
}

/** The lines of a pane's text that begin with the prompt, as what stands after it. */
const afterPrompt = (paneText: string, prompt: string) =>
  plainText(paneText)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith(prompt))
    .map((l) => l.slice(prompt.length).trim())

/** The line the person actually ran (`kind: actual`): `same` — as placed; `edited` — another
 *  text, which was not on the screen before; `unseen` — it cannot be told. `placedText`: the pane
 *  right after placing; `ranText`: the pane once the command had run. */
export function ranLine(o: { command: string; placedText: string | undefined; ranText: string | undefined }): { how: "same" } | { how: "edited"; actual: string } | { how: "unseen" } {
  if (o.ranText === undefined) return { how: "unseen" }
  const prompt = o.placedText !== undefined ? promptOf(o.placedText, o.command) : undefined
  if (prompt === undefined || !prompt.trim()) {
    // The prompt is not known: the command found whole on a line is as much as can be said.
    return plainText(o.ranText).split("\n").some((l) => l.trimEnd().endsWith(o.command)) ? { how: "same" } : { how: "unseen" }
  }
  const p = prompt.trimStart()
  // Above the new prompt: the last line that begins as this shell's prompt does, with something after it.
  const lines = afterPrompt(o.ranText, p).filter(Boolean)
  const actual = lines[lines.length - 1]
  if (actual === undefined) return { how: "unseen" }
  if (actual === o.command) return { how: "same" }
  // A line that was on the screen already may be an older command, not this one.
  const earlier = new Set(afterPrompt(o.placedText!, p))
  if (earlier.has(actual)) return { how: "unseen" }
  return { how: "edited", actual: actual.slice(0, P.actual_max_chars) }
}

// ── what the model is told ──────────────────────────────────────────────────────────────────

/** What terminal_run answers for a placed command (`kind: placed_answer`), and what the
 *  display's row says came of it. */
export function placedAnswer(o: { pane: number; command: string; outcome: PlacedOutcome; line?: ReturnType<typeof ranLine>; paneText?: string }): { output: string; fact: string; exit?: number } {
  const head = fillPrompt(X.placed, { pane: String(o.pane), command: o.command })
  const out = o.outcome
  if (out.kind === "unknown") return { output: [head, X.unknown].join("\n"), fact: X.fact_unknown }
  if (out.kind === "dismissed") return { output: [head, X.dismissed].join("\n"), fact: X.fact_dismissed }
  if (out.kind === "left") return { output: [head, out.stopped ? X.stopped : fillPrompt(X.left, { seconds: String(Math.round(out.ms / 1000)) })].join("\n"), fact: X.fact_left }
  const line = o.line ?? { how: "unseen" as const }
  const how = line.how === "same" ? X.as_placed : line.how === "edited" ? fillPrompt(X.edited, { actual: line.actual }) : X.unseen
  const fact = line.how === "edited" ? X.fact_edited : X.fact_ran
  // The pane's text from the line that ran, where that is known.
  const shown = o.paneText !== undefined ? outputAfter(o.paneText, line.how === "edited" ? line.actual : o.command) : ""
  if (out.kind === "ran") {
    const end = out.other ? fillPrompt(X.other_shell, { host: out.host ? fillPrompt(R.texts.host, { host: out.host }) : "" }) : out.exit === undefined ? X.no_status : fillPrompt(X.exit, { exit: String(out.exit) })
    const known = out.exit !== undefined && !out.other && !out.reported
    return { output: [head, how, out.reported ? `${end} ${R.texts.unverified}` : end, wrapped(o.pane, shown, R.texts.output)].filter(Boolean).join("\n"), fact, ...(known ? { exit: out.exit } : {}) }
  }
  if (out.kind === "waiting") return { output: [head, how, fillPrompt(X.waiting, { what: out.what === "password" ? R.texts.what_password : R.texts.what_confirm }), wrapped(o.pane, shown, R.texts.shown)].filter(Boolean).join("\n"), fact: R.texts.fact_waiting }
  return { output: [head, how, fillPrompt(X.running, { seconds: String(Math.round(out.ms / 1000)) }), wrapped(o.pane, shown, R.texts.shown)].filter(Boolean).join("\n"), fact: R.texts.fact_running }
}

/** A command the agent placed that has not been seen run or dismissed. */
export interface Placement {
  command: string
  pane: number
  /** The record it was placed under; absent: a shell that reports nothing. */
  id?: string
  seq?: number
}

/** What became of a placement since (`kind: placed`), by the pane's record now. */
export function settle(p: Placement, now: StatusRecord | undefined): { state: "ran"; exit?: number } | { state: "dismissed" } | { state: "still" } | { state: "gone" } | { state: "unknown" } {
  if (p.id === undefined || p.seq === undefined) return { state: "unknown" }
  // More than one prompt later: the record speaks of a later line, not of this one.
  if (now && now.id === p.id && now.seq > p.seq + 1) return { state: "gone" }
  const j = judgePlaced({ id: p.id, seq: p.seq }, now)
  if (!j) return { state: "still" }
  // Running now: the person ran it.
  if (j.outcome === "running") return { state: "ran" }
  if (j.outcome === "ran") return { state: "ran", ...(j.exit !== undefined && !j.other ? { exit: j.exit } : {}) }
  return { state: "dismissed" }
}
