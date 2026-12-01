// A session's side of a LLeMbas terminal (harness/acp.md, *A terminal as the client*): the
// context the person sent that still waits for their next message, and the pane they showed —
// the one pane terminal_run and terminal_read act on.
import { chip, parseContext, takeFile, terminalBlock, TerminalContextError, type TerminalContext } from "./context.ts"
import { LOOP } from "../harness.ts"
import type { TerminalEnv } from "./env.ts"

export class TerminalSession {
  private waiting: { block: string; context: TerminalContext } | undefined
  private shown: { pane: number; cwd?: string } | undefined
  private prompt = false
  /** Called when `atPrompt` changes (the state publisher). */
  onPrompt?: () => void

  constructor(
    readonly env: TerminalEnv,
    private root: string,
  ) {}

  /** Read a context file (once; it is removed), keep it for the next message, and answer the
   *  transcript's line. Throws TerminalContextError with the sentence when it is not used. */
  receive(path: string, o: { cwd?: string; next?: boolean } = {}): string {
    const context = parseContext(takeFile(path, { cwd: o.cwd }))
    return this.accept(context, o)
  }

  /** A context already read (the command line read it before the session existed). */
  accept(context: TerminalContext, o: { next?: boolean } = {}): string {
    const replaced = this.waiting !== undefined
    this.waiting = { block: terminalBlock(context, this.root), context }
    if (context.pane !== undefined) this.shown = { pane: context.pane, ...(context.cwd ? { cwd: context.cwd } : {}) }
    return chip(context, { next: o.next, replaced })
  }

  /** Whether the TUI's prompt box takes what is typed now: the session's screen is up and no
   *  menu, panel or subagent's view is in front of it. Only then is `lembas_state` published. */
  get atPrompt(): boolean {
    return this.prompt
  }
  setAtPrompt(on: boolean) {
    if (this.prompt === on) return
    this.prompt = on
    this.onPrompt?.()
  }

  /** The block for the message that starts now, if one waits: given once. */
  take(): string | undefined {
    const w = this.waiting
    this.waiting = undefined
    return w?.block
  }

  get pending(): boolean {
    return this.waiting !== undefined
  }

  /** The pane the person showed last, where the tools act; undefined until they showed one. */
  pane(): { pane: number; cwd?: string } | undefined {
    return this.shown
  }

  /** The terminal's command-line program, when it named one. */
  get executable(): string | undefined {
    return this.env.executable
  }

  /** A new session in the same process: nothing of the old one's is carried over. */
  reset() {
    this.waiting = undefined
    this.shown = undefined
  }
}

/** Read a context file named on the command line, before anything is started: the context, or
 *  the sentence it is refused with. Without a LLeMbas terminal it is not read at all. */
export function contextFromFlag(path: string, env: TerminalEnv | undefined, cwd = process.cwd()): { context: TerminalContext } | { refused: string } {
  if (!env) return { refused: LOOP.terminal.context.refusals.not_terminal }
  try {
    return { context: parseContext(takeFile(path, { cwd })) }
  } catch (e) {
    if (e instanceof TerminalContextError) return { refused: e.message }
    throw e
  }
}
