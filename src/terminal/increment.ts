// Context that continues (harness/context.md §12, *What is new*): in a session of the terminal's
// display every question comes with the pane's recent commands, and only what the model has not
// been given yet goes into the block. What was given is kept with the session.
import { createHash } from "node:crypto"
import { LOOP } from "../harness.ts"
import type { Block, TerminalContext } from "./context.ts"

const MAX = LOOP.terminal.surface.seen_max

/** What a session's model has been given of its terminal so far. */
export interface Seen {
  /** The commands given, oldest first (at most `seen_max`). */
  keys: string[]
  shell?: string
  host?: string
  cwd?: string
  /** The screen last given, by its hash. */
  screen?: string
  /** Commands the agent typed whose result it has: named without their output when they come
   *  back in a context. */
  typed: string[]
  /** At least one block was given. */
  given: boolean
}

export const emptySeen = (): Seen => ({ keys: [], typed: [], given: false })

const hash = (...parts: (string | number | null | undefined)[]) => createHash("sha256").update(parts.map((p) => String(p ?? "")).join("\u0000")).digest("hex").slice(0, 20)

/** What a command block is remembered by: the terminal's number for it once its status is known,
 *  else how it reads. */
export function blockKey(pane: number | undefined, b: Block): string {
  if (b.seq !== undefined && b.exit !== null) return `s:${pane ?? ""}:${b.seq}:${hash(b.command)}`
  return `h:${hash(pane, b.command, b.exit, b.output)}`
}

/** Of a context, what the model has not been given (`kind: increment`): the context to make the
 *  block from — undefined when nothing in it is new — and what is remembered from now on. */
export function increment(c: TerminalContext, seen: Seen): { context: TerminalContext | undefined; seen: Seen } {
  const have = new Set(seen.keys)
  const keys = [...seen.keys]
  const typed = [...seen.typed]
  const blocks: Block[] = []
  let left = 0
  for (const b of c.blocks) {
    const k = blockKey(c.pane, b)
    if (have.has(k)) {
      left++
      continue
    }
    have.add(k)
    keys.push(k)
    const at = typed.indexOf(b.command)
    if (at !== -1) {
      typed.splice(at, 1)
      const { output: _output, elided: _elided, ...rest } = b
      blocks.push({ ...rest, yours: true })
    } else blocks.push(b)
  }
  const screenHash = c.screen ? hash(c.screen) : undefined
  const screen = c.screen && screenHash !== seen.screen ? c.screen : undefined
  const changed = <K extends "shell" | "host" | "cwd">(k: K) => (c[k] && c[k] !== seen[k] ? c[k] : undefined)
  const shell = changed("shell")
  const host = changed("host")
  const cwd = changed("cwd")
  const next: Seen = {
    keys: keys.slice(-MAX),
    typed: typed.slice(-50),
    ...(c.shell ?? seen.shell ? { shell: c.shell ?? seen.shell } : {}),
    ...(c.host ?? seen.host ? { host: c.host ?? seen.host } : {}),
    ...(c.cwd ?? seen.cwd ? { cwd: c.cwd ?? seen.cwd } : {}),
    ...(screenHash ?? seen.screen ? { screen: screenHash ?? seen.screen } : {}),
    given: seen.given,
  }
  if (!blocks.length && !screen && !cwd && !host && !shell) return { context: undefined, seen: next }
  next.given = true
  return {
    context: {
      ...(c.pane !== undefined ? { pane: c.pane } : {}),
      ...(cwd ? { cwd } : {}),
      ...(shell ? { shell } : {}),
      ...(host ? { host } : {}),
      blocks,
      dropped: seen.given ? 0 : c.dropped,
      ...(screen ? { screen } : {}),
      increment: { seen: left, first: !seen.given },
    },
    seen: next,
  }
}

/** A command the agent typed and got the pane's text for: its output is not given again. */
export function typedByAgent(seen: Seen, command: string): Seen {
  return { ...seen, typed: [...seen.typed, command].slice(-50) }
}
