// A session's side of a LLeMbas terminal (harness/acp.md, *A terminal as the client*): the
// context the person sent that still waits for their next message, and the pane they showed —
// the one pane terminal_run and terminal_read act on.
import { chip, emptyContext, takeContext, terminalBlock, TerminalContextError, type TerminalContext } from "./context.ts"
import { LOOP } from "../harness.ts"
import { namesOf, type TerminalEnv } from "./env.ts"
import { increment, typedByAgent, type Seen } from "./increment.ts"
import { fillPrompt } from "../prompt/fill.ts"
import { inputFile, readInputMark, settle, type InputMark, type Placement } from "./place.ts"
import { readStatus, statusDir, statusFile, type StatusRecord } from "./status.ts"

const PX = LOOP.terminal.place.texts
const r = <S extends string>(x: { state: string }, state: S): x is { state: S; exit?: number } => x.state === state

export class TerminalSession {
  private waiting: { block: string; context: TerminalContext } | undefined
  private shown: { pane: number; cwd?: string } | undefined
  private prompt = false
  /** Called when `atPrompt` changes (the state publisher). */
  onPrompt?: () => void
  /** The terminal's display (acp.md, *The terminal's display*): what the model has been given of
   *  the terminal so far, kept with the session. Set: a context becomes only what is new. */
  seen?: { load(): Seen; save(s: Seen): void }
  /** Notes that go with the person's next message beside a context (a command that had not been
   *  seen to end when the display was closed). */
  private notes: string[] = []
  /** A command the agent placed at the person's prompt that has not been seen run or dismissed
   *  (acp.md, *A command placed at the prompt*), and whether a call waits for the person now. */
  private placement: Placement | undefined
  private placedWaiting = false
  /** Where the placement is kept with the session, so a display opened again still knows. */
  placedStore?: { load(): Placement | undefined; save(p: Placement | undefined): void }
  /** Called when the placement, or whether a call waits for it, changes (the state publisher). */
  onPlaced?: () => void

  constructor(
    readonly env: TerminalEnv,
    private root: string,
  ) {}

  /** Read a context file (once; removed once it read as a context), keep it for the next message,
   *  and answer the transcript's line. Throws TerminalContextError with the sentence when it is
   *  not used. */
  receive(path: string, o: { cwd?: string; next?: boolean } = {}): string {
    const context = takeContext(path, { cwd: o.cwd })
    return this.accept(context, o)
  }

  /** A context already read (the command line read it before the session existed). */
  accept(context: TerminalContext, o: { next?: boolean } = {}): string {
    // No command and no screen: a valid context with nothing in it (spec 3.15.0). Nothing waits.
    if (emptyContext(context)) return chip(context)
    if (context.pane !== undefined) this.shown = { pane: context.pane, ...(context.cwd ? { cwd: context.cwd } : {}) }
    else if (context.cwd && this.shown) this.shown = { ...this.shown, cwd: context.cwd }
    if (this.seen) {
      // Only what is new: a context that waited and one that comes after it are both counted.
      const inc = increment(context, this.seen.load())
      this.seen.save(inc.seen)
      if (!inc.context) return chip({ blocks: [], dropped: 0, increment: { seen: 0, first: false } })
      const block = terminalBlock(inc.context, this.root)
      this.waiting = this.waiting ? { block: `${this.waiting.block}\n${block}`, context: inc.context } : { block, context: inc.context }
      return chip(inc.context, { next: o.next })
    }
    const replaced = this.waiting !== undefined
    this.waiting = { block: terminalBlock(context, this.root), context }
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

  /** The command that stands placed at the prompt, as far as is known. */
  get placed(): (Placement & { waiting: boolean }) | undefined {
    return this.placement ? { ...this.placement, waiting: this.placedWaiting } : undefined
  }

  /** Placed (`waiting`: a call waits for the person), or settled (undefined). */
  setPlaced(p: Placement | undefined, waiting = false) {
    this.placement = p
    this.placedWaiting = p !== undefined && waiting
    this.placedStore?.save(p)
    this.onPlaced?.()
  }

  /** The placement kept with the session that is opened now. */
  loadPlaced() {
    this.placement = this.placedStore?.load()
    this.placedWaiting = false
    this.onPlaced?.()
  }

  /** What became of the placed command since, by the pane's record now; settled ones are
   *  forgotten. Undefined: nothing stands placed, or a call is waiting for it. */
  settlePlaced(): { placement: Placement; result: ReturnType<typeof settle> } | undefined {
    const p = this.placement
    if (!p || this.placedWaiting) return undefined
    const result = settle(p, readStatus(statusFile(statusDir(process.env, undefined, namesOf(this.env)), p.pane)))
    if (result.state === "still") return { placement: p, result }
    this.setPlaced(undefined)
    // The model is told with the person's next message, whoever saw it first.
    const command = p.command
    if (r(result, "ran")) this.notes.push(fillPrompt(PX.later_ran, { command, exit: result.exit !== undefined ? fillPrompt(PX.later_exit, { exit: String(result.exit) }) : "" }))
    else if (result.state === "dismissed") this.notes.push(fillPrompt(PX.later_dismissed, { command }))
    else if (result.state === "gone") this.notes.push(fillPrompt(PX.later_gone, { command }))
    return { placement: p, result }
  }

  /** The terminal's input mark for the pane the tools act on, where the terminal writes one. */
  input(): InputMark | undefined {
    return this.shown ? readInputMark(inputFile(statusDir(process.env, undefined, namesOf(this.env)), this.shown.pane)) : undefined
  }

  /** What goes with the person's next message: the context that waits, and any note. */
  takeAll(): string[] {
    // What became of a command left at their prompt: the model is told with this question.
    const was = this.settlePlaced()
    if (was?.result.state === "still") this.notes.push(fillPrompt(PX.later_still, { command: was.placement.command }))
    const notes = this.notes
    this.notes = []
    return [this.take(), ...notes].filter((b): b is string => b !== undefined)
  }

  /** Say something to the model with the person's next message. */
  note(text: string) {
    this.notes.push(text)
  }

  /** The pane the terminal named as the display started (`--pane`): the tools act on it until a
   *  context names another. */
  setPane(pane: number, cwd?: string) {
    this.shown = { pane, ...(cwd ? { cwd } : {}) }
  }

  /** The agent typed this command and has the pane's text for it: a context that brings the
   *  command back does not bring its output again. */
  typed(command: string) {
    if (this.seen) this.seen.save(typedByAgent(this.seen.load(), command))
  }

  /** The status record of the pane the tools act on, as it is now. */
  status(): StatusRecord | undefined {
    return this.shown ? readStatus(statusFile(statusDir(process.env, undefined, namesOf(this.env)), this.shown.pane)) : undefined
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
    this.notes = []
    this.placement = undefined
    this.placedWaiting = false
    // The display's pane is the window's, whatever the conversation: it stays.
    if (!this.seen) this.shown = undefined
  }
}

/** Read a context file named on the command line, before anything is started: the context, or
 *  the sentence it is refused with. Without a LLeMbas terminal it is not read at all. */
export function contextFromFlag(path: string, env: TerminalEnv | undefined, cwd = process.cwd()): { context: TerminalContext } | { refused: string } {
  if (!env) return { refused: LOOP.terminal.context.refusals.not_terminal }
  try {
    return { context: takeContext(path, { cwd }) }
  } catch (e) {
    if (e instanceof TerminalContextError) return { refused: e.message }
    throw e
  }
}
