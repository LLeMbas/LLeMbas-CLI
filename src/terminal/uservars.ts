// Session state for the terminal's bars (harness/acp.md, *A terminal as the client*): user vars
// set on this pane with OSC 1337 SetUserVar, the value base64. Written by the TUI on start and on
// every change, gathered for a moment, and emptied on the way out.
//
// A value is one short plain line whatever it came from — a title is model output — and it
// travels only as base64 inside the sequence, so nothing in it can end the sequence or start
// another.
import type { Bus, Event } from "../bus/index.ts"
import { LOOP } from "../harness.ts"
import type { Phase } from "../session/progress.ts"

const S = LOOP.terminal.state

export type StateVar = (typeof S.vars)[number]
export type TerminalState = "idle" | "waiting" | "thinking" | "tools" | "writing" | "asking"

/** A value as it is published: control characters and line separators a space, white space run
 *  together, the ends trimmed, at most `max` UTF-8 bytes — cut at a character boundary. */
export function plainValue(v: unknown, max = S.max_bytes, ellipsis = ""): string {
  const s = String(v ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  const b = Buffer.from(s, "utf8")
  if (b.length <= max) return s
  // A value that is cut may end in a mark saying so (lembas_ask: the rest is in the display).
  let at = max - Buffer.byteLength(ellipsis, "utf8")
  // Not into the middle of a character: its continuation bytes are 10xxxxxx.
  while (at > 0 && (b[at]! & 0xc0) === 0x80) at--
  return b.subarray(0, at).toString("utf8").trimEnd() + ellipsis
}

/** The bytes that set one user var: `ESC ] 1337 ; SetUserVar=name=base64 ESC \`. */
export function userVar(name: string, value: unknown, max = S.max_bytes): string {
  if (!/^[a-z_]{1,40}$/.test(name)) throw new Error(`user var: not a name: ${name}`)
  return `\x1b]1337;SetUserVar=${name}=${Buffer.from(plainValue(value, max), "utf8").toString("base64")}\x1b\\`
}

/** What a progress phase is published as; none is idle. */
export function stateOf(phase: Phase | string | null | undefined): TerminalState {
  if (!phase) return "idle"
  return ((S.phases as Record<string, string>)[phase] as TerminalState | undefined) ?? "waiting"
}

/** How much of the window is used, a whole number of percent from 0 to 100; "" while unknown. */
export function contextPercent(used: number | undefined, total: number | undefined): string {
  if (used === undefined || !total || !Number.isFinite(used) || !Number.isFinite(total) || total <= 0 || used < 0) return ""
  return String(Math.min(100, Math.max(0, Math.round((used / total) * 100))))
}

export type Values = Record<StateVar, string>

/** What the publisher reads the session's state from — the app, as much of it as it needs. */
export interface StateSource {
  session(): string | undefined
  title(): string | undefined
  model(): string
  mode(): string
  effort(): string
  /** Whether the prompt box takes input now; absent: it does. While it does not, `lembas_state`
   *  is empty — a terminal that waits for `idle` to type must not type into a menu. */
  atPrompt?(): boolean
  /** The account's month, as the status bar says it; "" when the server gives none. */
  spend?(): Promise<string>
  /** The terminal's display (acp.md, *What the display publishes*): what is asked of the person
   *  now, one line, "" when nothing is. Present: the two vars of the display are published too. */
  ask?(): string
  /** The display waits for the person without a card — a command placed at their prompt
   *  (acp.md, *A command placed at the prompt*): the state is `asking`. */
  asking?(): boolean
}

/** The vars a publisher writes: the display's two only from the display. */
export const varsFor = (display: boolean): readonly string[] => (display ? S.vars : S.vars.filter((v) => !(S.surface_vars as string[]).includes(v)))

/** Publishes the state as it changes. `write` sends bytes to the terminal. */
export class StatePublisher {
  private sent = new Map<string, string>()
  private phase: string | null = null
  private used: number | undefined
  private total: number | undefined
  private spend = ""
  private spendAt = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private poll: ReturnType<typeof setInterval> | undefined
  private off: (() => void) | undefined
  private stopped = false

  constructor(
    private src: StateSource,
    private write: (bytes: string) => void,
    private opts: { debounceMs?: number; pollMs?: number } = {},
  ) {}

  /** Everything once — the empty ones too — then what changes. */
  start(bus: Bus) {
    this.off = bus.on((e) => this.on(e))
    // What changes without an event (a mode switched by a key) is seen within a second.
    this.poll = setInterval(() => this.schedule(), this.opts.pollMs ?? 1000)
    this.poll.unref?.()
    this.readSpend()
    this.flush()
  }

  private on(e: Event) {
    if (e.type === "phase") this.phase = e.progress?.phase ?? null
    else if (e.type === "usage" && !e.child) {
      this.used = e.used ?? e.usage.input + e.usage.output
      this.total = e.context
    } else if (e.type === "session") {
      // Another session: its window is not known yet.
      this.used = undefined
      this.total = undefined
    } else if (e.type === "done") this.phase = null
    else if (e.type === "task" && e.state === "end") this.readSpend()
    this.schedule()
  }

  private readSpend() {
    if (!this.src.spend || Date.now() - this.spendAt < 60_000) return
    this.spendAt = Date.now()
    void this.src.spend().then(
      (s) => ((this.spend = s), this.schedule()),
      () => {},
    )
  }

  /** Something the source says changed. */
  poke() {
    this.schedule()
  }

  private schedule() {
    if (this.stopped || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.flush()
    }, this.opts.debounceMs ?? S.debounce_ms)
    this.timer.unref?.()
  }

  values(): Values {
    const s = this.src
    return {
      lembas_session: s.session() ?? "",
      lembas_title: s.title() ?? "",
      lembas_model: s.model(),
      lembas_mode: s.mode(),
      lembas_effort: s.effort(),
      lembas_state: s.atPrompt && !s.atPrompt() ? "" : s.asking?.() ? "asking" : stateOf(this.phase),
      lembas_context: contextPercent(this.used, this.total),
      lembas_tokens: this.used === undefined ? "" : String(Math.max(0, Math.round(this.used))),
      lembas_spend: this.spend,
      lembas_surface: s.ask ? S.surface : "",
      lembas_ask: s.ask ? s.ask() : "",
    } as Values
  }

  /** Write what differs from what the terminal was last told. */
  flush() {
    if (this.stopped) return
    let out = ""
    let now: Values
    try {
      now = this.values()
    } catch {
      return
    }
    for (const name of varsFor(this.src.ask !== undefined)) {
      const v = plainValue(now[name as StateVar])
      if (this.sent.get(name) === v) continue
      this.sent.set(name, v)
      out += userVar(name, v)
    }
    if (out) this.send(out)
  }

  private send(bytes: string) {
    try {
      this.write(bytes)
    } catch {}
  }

  /** The way out: nothing more is published, and every var is emptied. `write`: where to, when
   *  the renderer the publisher wrote through is gone. Safe to call twice. */
  stop(write?: (bytes: string) => void) {
    if (this.stopped) return
    this.stopped = true
    this.off?.()
    if (this.timer) clearTimeout(this.timer)
    if (this.poll) clearInterval(this.poll)
    if (write) this.write = write
    this.send(clearVars(this.src.ask !== undefined))
  }
}

/** Every var set to the empty value. */
export function clearVars(display = false): string {
  return varsFor(display).map((n) => userVar(n, "")).join("")
}
