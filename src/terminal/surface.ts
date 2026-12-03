// The terminal's display (harness/acp.md, *The terminal's display*): what it does with what its
// terminal sends, and the lines it draws that have a known width. No drawing here — the
// component (src/tui/terminal_surface.tsx) draws what this says.
import type { App } from "../app.ts"
import { LOOP } from "../harness.ts"
import { fillPrompt } from "../prompt/fill.ts"
import type { Answer } from "../tool/ask_user.ts"
import { clipEnd } from "../tui/layout.ts"
import type { Item, View } from "../tui/state.ts"
import { callAfter } from "../tui/transcript.ts"
import { receiveContext } from "./command.ts"
import { askKeys, splitAskId, SurfaceInput, surfaceMode, type Action, type Expecting, type Scroll } from "./input.ts"
import { plainValue } from "./uservars.ts"
import { setWindowSession } from "./windows.ts"

const S = LOOP.terminal.surface
const X = S.texts
const RX = LOOP.terminal.run.texts
const PX = LOOP.terminal.place.texts
/** What a placed command's row says came of it: said as it is, without the call's own time —
 *  that is how long the person took, not the command. */
const PLACE_FACTS = [PX.fact_ran, PX.fact_edited, PX.fact_dismissed, PX.fact_left, PX.fact_unknown, PX.fact_not_free]
const cols = (s: string) => Bun.stringWidth(s)

/** session_meta: the model a display's conversation was switched to (a quick switch stays with it). */
export const MODEL_META = "terminal_model"

/** The header's one line, exactly `width` columns: the model at the left, cut to what is left;
 *  the mode, the state and the percent at the right — the mode gives way first, then the model. */
export function headerLine(p: { model: string; mode: string; state: string; percent: string }, width: number): string {
  if (width <= 0) return ""
  const pct = p.percent ? `${p.percent}%` : ""
  const right = (parts: string[]) => parts.filter(Boolean).join(" · ")
  let r = right([p.mode, p.state, pct])
  // The model keeps a dozen columns: the mode gives way before it is cut shorter than that.
  if (cols(r) + 2 + 12 > width) r = right([p.state, pct])
  if (cols(r) > width) r = clipEnd(r, width)
  const room = width - cols(r) - (r ? 2 : 0)
  const model = room >= 3 ? clipEnd(p.model, room) : ""
  const gap = width - cols(model) - cols(r)
  return `${model}${" ".repeat(Math.max(0, gap))}${r}`
}

type ToolItem = Extract<Item, { kind: "tool" }>

/** One call as one row of exactly known parts: a mark of two columns, the body cut to what is
 *  left, and what came of it at the right. A command typed into the pane is `$` and the command,
 *  then how it ended — never its output. */
export function toolRow(t: ToolItem, width: number, placed = false): { mark: string; body: string; after: string; tone: "run" | "ok" | "bad" | "warn" } {
  const typed = t.name === "terminal_run"
  const args = (t.args ?? {}) as { command?: unknown }
  const mark = typed ? "$ " : "· "
  let after: string
  let tone: "run" | "ok" | "bad" | "warn" = "ok"
  const fact = (t.facts ?? [])[0] ?? ""
  // Placed and waiting for the person: the row says where the command is.
  if (t.status === "running" && typed && placed) (after = PX.fact_placed), (tone = "warn")
  else if (t.status === "running") (after = "…"), (tone = "run")
  else if (typed && t.status === "done" && PLACE_FACTS.some((f) => fact.startsWith(f))) {
    after = fact
    tone = /exit [1-9]/.test(fact) ? "bad" : fact.startsWith(PX.fact_ran) || fact.startsWith(PX.fact_edited) ? "ok" : "warn"
  }
  else if (t.status === "denied") (after = RX.fact_denied), (tone = "warn")
  else if (t.status === "error") (after = RX.fact_failed), (tone = "bad")
  else {
    after = callAfter(t)
    // A command that ended with status 0 says so: here the row is all there is of it.
    if (typed && t.ms !== undefined && !(t.facts ?? []).length) after = [RX.fact_ok, after].filter(Boolean).join(" · ")
    if (typed && (t.facts ?? []).some((f) => f.startsWith("exit "))) tone = "bad"
    if ((t.facts ?? []).includes(RX.fact_waiting)) tone = "warn"
  }
  const body0 = typed && typeof args.command === "string" ? args.command.trim() : `${t.name}${t.title ? ` ${t.title}` : ""}`
  const room = Math.max(0, width - cols(mark))
  // What came of it keeps its place; of a narrow row it takes at most half.
  after = clipEnd(after, Math.max(1, Math.min(cols(after), Math.floor(room / 2))))
  const body = clipEnd(body0.replace(/\s+/g, " "), Math.max(1, room - cols(after) - 1))
  return { mark, body, after, tone }
}

/** A row's text, exactly `width` columns: the mark, the body, and what came of it flush right. */
export function rowText(r: { mark: string; body: string; after: string }, width: number): { left: string; right: string } {
  const gap = Math.max(1, width - cols(r.mark) - cols(r.body) - cols(r.after))
  return { left: `${r.mark}${r.body}${" ".repeat(gap)}`, right: r.after }
}

export interface SurfaceHooks {
  window: string
  quit(): void
  scroll?(how: Scroll): void
}

/** What the display does with what its terminal sends. */
export function createSurface(app: App, view: View, hooks: SurfaceHooks) {
  const input = new SurfaceInput()
  /** The question card: which of the request's questions is asked now, and the answers so far. */
  let asked: { req: unknown; at: number; answers: Answer[] } | undefined
  const question = () => {
    const q = view.state.question
    if (!q) return (asked = undefined)
    if (asked?.req !== q.req) asked = { req: q.req, at: 0, answers: [] }
    return { ...asked, q: q.req.questions[asked.at]!, total: q.req.questions.length, resolve: q.resolve }
  }
  const busy = () => app.turns.current !== undefined || app.engine.busy
  const expecting = (): Expecting => {
    if (view.state.pending) return { approval: { always: view.state.pending.decision.always.length > 0 } }
    const q = question()
    if (q) return { question: { options: Math.min(q.q.options.length, S.option_keys.length) } }
    return {}
  }
  const hint = (): string => {
    const e = expecting()
    const k = S.keys
    if (e.approval) return fillPrompt(e.approval.always ? X.hint_approval_always : X.hint_approval, { allow: k.allow, always: k.always, deny: k.deny })
    if (e.question) return e.question.options ? fillPrompt(X.hint_question, { count: String(e.question.options), deny: k.deny }) : fillPrompt(X.hint_question_free, { deny: k.deny })
    return ""
  }
  /** Each approval, and each question of a card, has an id of its own (spec 3.15.0): an answer
   *  that names one decides only that. Kept by the object asked, so a new one gets a new id. */
  const ids = new WeakMap<object, string[]>()
  let lastId = 0
  const idFor = (o: object, at = 0): string => {
    const list = ids.get(o) ?? []
    // A whole number, new for each (1 to digits_max digits, then round again).
    list[at] ??= String((lastId = (lastId % (10 ** S.ask_id.digits_max - 1)) + 1))
    ids.set(o, list)
    return list[at]!
  }
  /** The id of what is asked now, if anything with one is. */
  const askedId = (): string | undefined => {
    const p = view.state.pending
    if (p) return idFor(p)
    const q = question()
    return q ? idFor(q.req as object, q.at) : undefined
  }
  /** `lembas_ask`: the kind, the keys, the id, the text — one line. */
  const ask = (): string => {
    const e = expecting()
    const p = view.state.pending
    const cut = (v: string) => plainValue(v, undefined, S.ask_id.ellipsis)
    if (p) return cut(`approval#${idFor(p)} ${askKeys(e)} ${p.tool}: ${p.request.command ?? p.request.patterns.join(" ")}`)
    const q = question()
    if (q) return cut(`question#${idFor(q.req as object, q.at)} ${askKeys(e)} ${q.q.question}`)
    // A command stands at the person's prompt: nothing to answer, a kind of its own.
    const placed = app.terminal?.placed
    if (placed) return plainValue(fillPrompt(PX.ask, { command: placed.command }), undefined, S.ask_id.ellipsis)
    return ""
  }
  /** The command a call is waiting for the person to run or dismiss, if any. */
  const placedWaiting = (): string | undefined => {
    const p = app.terminal?.placed
    return p?.waiting ? p.command : undefined
  }
  /** Once a second: what became of a command left at the prompt, said when it is seen. */
  const tick = () => {
    const was = app.terminal?.settlePlaced()
    if (!was || was.result.state === "still") return
    const command = was.placement.command
    if (was.result.state === "ran") view.info(fillPrompt(PX.seen_ran, { command, exit: was.result.exit !== undefined ? fillPrompt(PX.seen_exit, { exit: String(was.result.exit) }) : "" }))
    else if (was.result.state === "dismissed") view.info(fillPrompt(PX.seen_dismissed, { command }))
    bump()
  }
  const say = (text: string) => {
    const q = question()
    if (q) return answer({ kind: "custom", text })
    if (view.state.pending) return view.info(fillPrompt(X.answer_first, { keys: hint() }), "warn")
    // Words while a turn runs are added to it; the transcript shows them where the model gets them.
    if (busy() && app.turns.steer(text)) return
    view.user(text)
    hooks.scroll?.("end")
    void app.turns.prompt(text, [], text).catch((e) => view.info((e as Error).message, "error"))
  }
  const answer = (a: Answer) => {
    const q = question()
    if (!q || !asked) return view.info(X.nothing_asked)
    asked.answers.push(a)
    asked.at++
    if (asked.at >= q.total) {
      const answers = asked.answers
      asked = undefined
      q.resolve({ answers })
    } else bump()
  }
  /** Redraw what depends on which question is asked (not part of the view's store). */
  let bump = () => {}
  const decide = (kind: "once" | "session" | "deny") => {
    const p = view.state.pending
    if (!p) {
      if (kind === "deny" && view.state.question) return view.state.question.resolve({ dismissed: true })
      // A terminal that knows the card, not the placing: the decision is at the prompt.
      if (app.terminal?.placed) return view.info(PX.no_card)
      return view.info(X.nothing_asked)
    }
    if (kind === "session" && !p.decision.always.length) return view.info(fillPrompt(X.no_always, { allow: S.keys.allow, deny: S.keys.deny }), "warn")
    p.resolve({ kind })
  }
  const command = async (name: string, given: string) => {
    let arg = given
    if (name === "approve" || name === "always" || name === "deny" || name === "answer") {
      // An answer bound to what was shown: an id that is not the one asked now decides nothing.
      const said = splitAskId(given, name === "answer")
      const now = askedId()
      if (said.id && said.id !== now) return view.info(fillPrompt(X.wrong_id, { said: said.id, now: now ? ` (${now})` : "" }), "warn")
      arg = said.rest
    }
    if (name === "terminal-context") return receiveContext({ app, view }, arg)
    if (name === "quit") return hooks.quit()
    if (name === "stop") return void (busy() && app.engine.cancel())
    if (name === "approve") return decide("once")
    if (name === "always") return decide("session")
    if (name === "deny") return decide("deny")
    if (name === "answer") {
      const n = Number(arg)
      const e = expecting()
      if (e.question && Number.isInteger(n) && n >= 1 && n <= e.question.options) return act({ a: "option", n })
      return view.info(X.nothing_asked)
    }
    if (name === "mode") {
      const m = surfaceMode(arg)
      if ("refused" in m) return view.info(m.refused, "warn")
      app.settings.set("mode", m.mode)
      // The running display only: what a display starts with is the terminal's settings.
      return view.info(fillPrompt(X.mode_session, { mode: m.mode }))
    }
    // What changes the conversation under a turn waits for the turn.
    if (busy()) return view.info(X.busy, "warn")
    if (name === "model") {
      const ref = app.canonicalRef(arg.trim())
      if (!arg.trim() || !app.modelRefs().includes(ref)) return view.info(fillPrompt(X.no_model, { model: arg.trim().slice(0, 80) || "(none)" }), "warn")
      try {
        app.switchModel(ref)
      } catch (e) {
        return view.info((e as Error).message, "warn")
      }
      if (app.store && app.engine.sessionId) app.store.setMeta(app.engine.sessionId, MODEL_META, ref)
      return view.info(fillPrompt(X.model_session, { model: ref }))
    }
    if (name === "new") {
      app.newSession()
      view.clear()
      if (app.engine.sessionId) setWindowSession(hooks.window, app.engine.sessionId)
      return view.info(X.fresh)
    }
    if (name === "compact") {
      view.info("compacting…")
      try {
        const summary = await app.engine.compact()
        view.clear()
        view.info(`compacted — the model continues from this summary:\n\n${summary}`)
      } catch (e) {
        view.info(`compaction failed: ${(e as Error).message}`, "warn")
      }
    }
  }
  function act(a: Action): void {
    if (a.a === "say") return say(a.text)
    if (a.a === "command") return void command(a.name, a.arg).catch((e) => view.info((e as Error).message, "error"))
    if (a.a === "allow") return decide("once")
    if (a.a === "always") return decide("session")
    if (a.a === "no_always") return view.info(fillPrompt(X.no_always, { allow: S.keys.allow, deny: S.keys.deny }), "warn")
    if (a.a === "deny") return decide("deny")
    if (a.a === "skip") return void view.state.question?.resolve({ dismissed: true })
    if (a.a === "stop") return void (busy() && app.engine.cancel())
    if (a.a === "scroll") return hooks.scroll?.(a.how)
    if (a.a === "option") {
      const q = question()
      const opt = q?.q.options[a.n - 1]
      if (opt) answer({ kind: "options", labels: [opt.label] })
    }
  }
  return {
    /** What one read of the display's terminal means, done. */
    feed(chunk: string): Action[] {
      const actions = input.feed(chunk, expecting())
      for (const a of actions) act(a)
      return actions
    },
    act,
    expecting,
    question,
    hint,
    ask,
    placedWaiting,
    tick,
    busy,
    onChange(fn: () => void) {
      bump = fn
    },
  }
}

export type Surface = ReturnType<typeof createSurface>
