// Terminal context (harness/acp.md, *A terminal as the client*; context.md §12): the file a
// LLeMbas terminal writes with what a pane showed — read once, removed, checked — and the one
// `<terminal>` block it becomes in the person's next message.
//
// Everything in the file is somebody's screen: text a program printed, which may be anything.
// It is made plain here, cut to the spec's limits, and told to the model as data. Nothing is
// done because of it.
import { ownDirs } from "../config/paths.ts"
import { within } from "../within.ts"
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, unlinkSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, isAbsolute, join, relative, resolve, basename } from "node:path"
import { LOOP } from "../harness.ts"
import { fillPrompt } from "../prompt/fill.ts"
import { paneId } from "./env.ts"
import { SECRET_PLACEHOLDER, secretIn } from "./secrets.ts"

const C = LOOP.terminal.context
const TX = C.texts

export type Refusal = keyof typeof C.refusals

/** A context file that is not used, with the sentence that says why. */
export class TerminalContextError extends Error {
  constructor(
    public reason: Refusal,
    vars: Record<string, string> = {},
  ) {
    super(fillPrompt(C.refusals[reason], vars))
  }
}

export interface Block {
  command: string
  exit: number | null
  output?: string
  /** Lines of the output left out at its start. */
  elided?: number
  /** Context version 2: the terminal's number for this command, the same every time it is sent. */
  seq?: number
  /** The agent typed this command itself (terminal_run): its output is in that call's result. */
  yours?: true
}

export interface TerminalContext {
  pane?: number
  cwd?: string
  shell?: string
  blocks: Block[]
  /** Blocks left out: the file held more than are kept. */
  dropped: number
  screen?: string
  /** Context version 2: the machine the pane's shell is on. */
  host?: string
  /** The display's session (context.md §12, *What is new*): only what the model has not been
   *  given — `seen` commands were left out as already given; `first`: the session's first block. */
  increment?: { seen: number; first: boolean }
}

// ── where a context file may be ─────────────────────────────────────────────────────────────

/** The person's runtime, temporary, state and data directories, as the environment names them. */
export function contextRoots(env: Record<string, string | undefined> = process.env, home = homedir(), tmp = tmpdir()): string[] {
  const abs = (v: string | undefined) => (v && isAbsolute(v) ? v : undefined)
  const roots = [abs(env.XDG_RUNTIME_DIR), abs(env.TMPDIR) ?? tmp, "/tmp", abs(env.XDG_STATE_HOME) ?? join(home, ".local", "state"), abs(env.XDG_DATA_HOME) ?? join(home, ".local", "share")]
  return [...new Set(roots.filter((r): r is string => !!r && r !== "/"))]
}

const inside = within

/** What the file system says of a path, as much as the rule reads: injected in the conformance
 *  cases, the real one otherwise. */
export interface FileFacts {
  /** A directory with the links in it followed, or undefined when it does not exist. */
  real(dir: string): string | undefined
  /** The entry itself, links not followed, or undefined when there is none. */
  stat(path: string): { kind: "file" | "link" | "other"; uid: number; mode: number } | undefined
  uid: number
}

const diskFacts = (): FileFacts => ({
  real(dir) {
    try {
      return realpathSync(dir)
    } catch {
      return undefined
    }
  },
  stat(path) {
    try {
      const s = lstatSync(path)
      return { kind: s.isSymbolicLink() ? "link" : s.isFile() ? "file" : "other", uid: s.uid, mode: s.mode }
    } catch {
      return undefined
    }
  },
  uid: process.getuid?.() ?? -1,
})

/** Whether the file may be read (and then removed) — or the refusal, which leaves it where it is
 *  (`kind: file`). Answers the path to open: the real directory and the file's own name. */
export function judgeFile(path: string, o: { cwd: string; roots: string[]; own?: string[]; facts?: FileFacts }): string {
  const facts = o.facts ?? diskFacts()
  const said = path.trim()
  if (!said) throw new TerminalContextError("no_path")
  const abs = resolve(o.cwd, said)
  const dir = facts.real(dirname(abs))
  if (dir === undefined) throw new TerminalContextError("missing", { path: abs })
  const at = join(dir, basename(abs))
  const roots = o.roots.map((r) => facts.real(r)).filter((r): r is string => r !== undefined && r !== "/")
  if (!roots.some((r) => inside(dir, r))) throw new TerminalContextError("outside", { path: abs })
  // Never one of the CLI's own files (its sessions, its sign-in), which lie inside those roots.
  const own = (o.own ?? []).flatMap((d) => [d, facts.real(d)]).filter((d): d is string => d !== undefined && d !== "/")
  if (own.some((d) => inside(at, d) || inside(abs, d))) throw new TerminalContextError("own", { path: abs })
  const st = facts.stat(at)
  if (!st) throw new TerminalContextError("missing", { path: abs })
  if (st.kind === "link") throw new TerminalContextError("symlink", { path: abs })
  if (st.kind !== "file") throw new TerminalContextError("not_file", { path: abs })
  if (st.uid !== facts.uid) throw new TerminalContextError("not_yours", { path: abs })
  if (st.mode & 0o022) throw new TerminalContextError("writable", { path: abs })
  return at
}

/** Read the file once: its text, and the path it was read at — or the refusal. Nothing is
 *  removed here: `takeContext` removes a file only once it has read as a context. */
export function readContextFile(path: string, o: { cwd?: string; roots?: string[]; own?: string[] } = {}): { text: string; at: string } {
  const at = judgeFile(path, { cwd: o.cwd ?? process.cwd(), roots: o.roots ?? contextRoots(), own: o.own ?? ownDirs() })
  let fd: number
  try {
    // Not through a link put there since it was looked at, and not waiting on a pipe.
    fd = openSync(at, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch {
    throw new TerminalContextError("missing", { path: at })
  }
  try {
    // The file opened is the file judged: a regular one of the person's own.
    const s = fstatSync(fd)
    if (!s.isFile()) throw new TerminalContextError("not_file", { path: at })
    if (s.uid !== (process.getuid?.() ?? -1)) throw new TerminalContextError("not_yours", { path: at })
    const buf = Buffer.alloc(C.max_bytes + 1)
    let n = 0
    for (;;) {
      const got = readSync(fd, buf, n, buf.length - n, null)
      if (got <= 0) break
      n += got
      if (n >= buf.length) break
    }
    if (n > C.max_bytes) throw new TerminalContextError("too_large", { max: String(C.max_bytes / 1024) })
    return { text: buf.subarray(0, n).toString("utf8"), at }
  } finally {
    closeSync(fd)
  }
}

/** Read the file, check it is a context, and only then remove it (spec 3.15.0): what a screen
 *  showed does not stay on disk, and a file that is not a context — a wrong path, somebody's own
 *  file — is never deleted. Throws TerminalContextError with the sentence otherwise. */
export function takeContext(path: string, o: { cwd?: string; roots?: string[]; own?: string[] } = {}): TerminalContext {
  const { text, at } = readContextFile(path, o)
  const context = parseContext(text)
  try {
    unlinkSync(at)
  } catch {}
  return context
}

/** A context that names no command and no screen: valid, and nothing to add. */
export const emptyContext = (c: TerminalContext) => !c.blocks.length && !c.screen

// ── what the file says ──────────────────────────────────────────────────────────────────────

export const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[PX^_][^\x1b]*(?:\x1b\\)?|\x1b[ -/]*[0-~]?|\u009b[0-?]*[ -/]*[@-~]/g

/** Text from a screen, made plain: no escape sequences, no control characters but the line break
 *  and the tab; a carriage return ends its line; no white space at a line's end, no blank lines
 *  at the text's end. */
export function plainText(s: string): string {
  return s
    .replace(ESCAPES, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "")
    .split("\n")
    .map((l) => l.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/\n+$/, "")
}

/** One plain line: for a shell's name, a directory. */
const oneLine = (s: string, max: number) => plainText(s).replace(/\s+/g, " ").trim().slice(0, max)

/** The end of a text: its last `lines` lines and `chars` characters, and how many lines went. */
export function tail(text: string, lines: number, chars: number): { text: string; elided: number } {
  const all = text.split("\n")
  let kept = all.slice(-lines)
  let joined = kept.join("\n")
  if (joined.length > chars) {
    joined = joined.slice(joined.length - chars)
    // Not from the middle of a line, where there is a whole one to start at.
    const nl = joined.indexOf("\n")
    if (nl !== -1 && nl < joined.length - 1) joined = joined.slice(nl + 1)
    kept = joined.split("\n")
  }
  return { text: joined, elided: all.length - kept.length }
}

/** The file's text as a context, checked and cut to the limits — or the refusal (`kind: context`). */
export function parseContext(text: string, limits: Partial<Pick<typeof C, "blocks_max" | "command_max_chars" | "output_max_lines" | "output_max_chars" | "screen_max_lines" | "screen_max_chars">> = {}): TerminalContext {
  const L = { ...C, ...limits }
  if (Buffer.byteLength(text, "utf8") > C.max_bytes) throw new TerminalContextError("too_large", { max: String(C.max_bytes / 1024) })
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new TerminalContextError("not_json")
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) throw new TerminalContextError("not_object")
  const f = json as Record<string, unknown>
  if (!(C.versions as unknown[]).includes(f.version)) {
    const known = C.versions.join(" and ")
    // Said as the file said it: a number as it is, text in quotes — "1" is not 1.
    const said = typeof f.version === "number" ? String(f.version) : typeof f.version === "string" ? JSON.stringify(plainText(f.version).replace(/\s+/g, " ").slice(0, 20)) : undefined
    if (said === undefined) throw new TerminalContextError("no_version", { known })
    throw new TerminalContextError("version", { version: said, known })
  }
  const pane = typeof f.pane === "number" ? paneId(f.pane) : undefined
  const cwd = typeof f.cwd === "string" ? oneLine(f.cwd, C.cwd_max_chars) : ""
  const shell = typeof f.shell === "string" ? oneLine(f.shell, C.shell_max_chars) : ""
  const host = typeof f.host === "string" ? oneLine(f.host, C.host_max_chars) : ""
  const blocks: Block[] = []
  for (const b of Array.isArray(f.blocks) ? f.blocks : []) {
    if (!b || typeof b !== "object" || Array.isArray(b)) continue
    const r = b as Record<string, unknown>
    const typed = typeof r.command === "string" ? plainText(r.command).trim().slice(0, L.command_max_chars) : ""
    if (!typed) continue
    // A command that looks as if it holds a secret reaches the model as a placeholder, and what it
    // printed not at all (loop.json terminal.secrets, spec 3.15.0).
    const secret = secretIn(typed) !== undefined
    const command = secret ? SECRET_PLACEHOLDER : typed
    const exit = typeof r.exit === "number" && Number.isInteger(r.exit) ? r.exit : null
    const out = typeof r.output === "string" && !secret ? plainText(r.output) : ""
    const cut = out ? tail(out, L.output_max_lines, L.output_max_chars) : undefined
    const seq = typeof r.seq === "number" && Number.isInteger(r.seq) && r.seq >= 0 && r.seq <= C.seq_max ? r.seq : undefined
    blocks.push({ command, exit, ...(cut?.text ? { output: cut.text, ...(cut.elided ? { elided: cut.elided } : {}) } : {}), ...(seq !== undefined ? { seq } : {}) })
  }
  const dropped = Math.max(0, blocks.length - L.blocks_max)
  const screenText = typeof f.screen === "string" ? plainText(f.screen) : ""
  const screen = screenText ? tail(screenText, L.screen_max_lines, L.screen_max_chars).text : ""
  // A host is said only by version 2 (a file of version 1 that names one is as it always was).
  const v2 = f.version === 2
  return {
    ...(pane !== undefined ? { pane } : {}),
    ...(cwd ? { cwd } : {}),
    ...(shell ? { shell } : {}),
    ...(host && v2 ? { host } : {}),
    blocks: blocks.slice(-L.blocks_max).map((b) => (v2 ? b : (({ seq: _seq, ...rest }) => rest)(b))),
    dropped,
    ...(screen ? { screen } : {}),
  }
}

// ── what the model is given, and what the transcript shows ──────────────────────────────────

/** Text of a screen inside the block: it cannot close the block or one of its parts
 *  (`</command>` is written `< /command>`); nothing else of it is touched. */
export const cannotClose = (s: string) => s.replace(/<\/(terminal|command|screen|terminal-output)\s*>/gi, "< /$1>")

/** A directory as the block names it (context.md §11): relative to the project root inside it,
 *  `~/…` under the person's home, else as it is. */
export function saidDir(dir: string, root: string, home = homedir()): string {
  if (!isAbsolute(dir)) return dir
  const abs = resolve(dir)
  if (root && inside(abs, resolve(root))) return relative(resolve(root), abs) || "."
  if (home && abs === home) return "~"
  if (home && inside(abs, home)) return "~/" + relative(home, abs)
  return abs
}

/** The one block a context becomes in the person's message (context.md §12). */
export function terminalBlock(c: TerminalContext, root: string, home = homedir()): string {
  const lines: string[] = [fillPrompt(c.increment && !c.increment.first ? TX.head_new : TX.head, { pane: c.pane !== undefined ? fillPrompt(TX.pane, { pane: String(c.pane) }) : "" })]
  if (c.shell) lines.push(fillPrompt(TX.shell, { shell: cannotClose(c.shell) }))
  if (c.host) lines.push(fillPrompt(TX.host, { host: cannotClose(c.host) }))
  if (c.cwd) lines.push(fillPrompt(TX.cwd, { cwd: cannotClose(saidDir(c.cwd, root, home)) }))
  const seen = c.increment?.seen ?? 0
  if (c.blocks.length || seen) {
    lines.push(TX.commands)
    if (seen) lines.push(seen === 1 ? TX.seen_one : fillPrompt(TX.seen, { count: String(seen) }))
    if (c.dropped) lines.push(c.dropped === 1 ? TX.left_out_one : fillPrompt(TX.left_out, { count: String(c.dropped) }))
    for (const b of c.blocks) {
      lines.push(b.exit === null ? "<command>" : `<command exit="${b.exit}">`)
      lines.push(`$ ${cannotClose(b.command)}`)
      if (b.yours) lines.push(TX.yours)
      else if (b.elided) lines.push(b.elided === 1 ? TX.elided_one : fillPrompt(TX.elided, { count: String(b.elided) }))
      if (b.output && !b.yours) lines.push(cannotClose(b.output))
      lines.push("</command>")
    }
  }
  if (c.screen) lines.push(TX.screen, "<screen>", cannotClose(c.screen), "</screen>")
  return `<terminal>\n${lines.join("\n")}\n</terminal>`
}

/** The transcript's one line: "terminal context: 3 commands from pane 7". */
export function chip(c: TerminalContext, o: { next?: boolean; replaced?: boolean } = {}): string {
  const n = c.blocks.length
  const parts = [n === 1 ? TX.chip_command : n > 1 ? fillPrompt(TX.chip_commands, { count: String(n) }) : "", c.screen ? TX.chip_screen : ""].filter(Boolean)
  if (c.increment && !parts.length) return TX.chip_nothing
  if (!parts.length) return TX.chip_empty
  const said = fillPrompt(c.increment && !c.increment.first ? TX.chip_new : TX.chip, { what: parts.join(TX.chip_and), pane: c.pane !== undefined ? fillPrompt(TX.chip_pane, { pane: String(c.pane) }) : "" })
  return said + (o.next ? TX.chip_next : "") + (o.replaced ? TX.chip_replaced : "")
}
