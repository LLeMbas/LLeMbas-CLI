// The TUI's view of a session, built only from bus events. Streaming text is buffered and
// flushed at ~30 fps: re-parsing markdown per token is what would make a 2-core box stutter.
import type { LocalAsk } from "../acp/share.ts"
import { batch } from "solid-js"
import { createStore, produce } from "solid-js/store"
import type { Asker, AskReply, Bus, Event } from "../bus/index.ts"
import type { Mode } from "../config/schema.ts"
import type { Decision, PermissionRequest } from "../permission/evaluate.ts"
import type { Message, Usage } from "../provider/types.ts"
import type { Plan } from "../plan/plan.ts"
import type { PlanReply, PlanRequest } from "../tool/plan_submit.ts"
import type { QuestionReply, QuestionRequest } from "../tool/ask_user.ts"
import { CONTINUE_PROMPT, STEER_MARK } from "../session/engine.ts"
import { shownLine, stripMark } from "../jobs/note.ts"
import type { JobInfo } from "../jobs/registry.ts"
import { splitPages } from "../pages/fence.ts"
import { savePage } from "../pages/store.ts"
import { CHARS_PER_TOKEN } from "../provider/tokens.ts"
import { isNote } from "../session/prefix.ts"
import { blockOf, callTitle, resultFacts as factsOf } from "../session/display.ts"
import { endLine, endOf, type Progress } from "../session/progress.ts"
import { num } from "./locale.ts"
import type { NoticeLevel } from "./notices.ts"

const resultFacts = (name: string, title: string | undefined, result: { title?: string; meta?: Record<string, unknown> }) => factsOf(blockOf(name), title, result, num)

export type Item =
  /** `mid`: sent while the agent worked, and given to it at a step boundary. `machine`: the harness
   *  said it (a job's note), not the person. */
  /** `images`: the pictures attached to it, as paths on this disk (the display's images tab). */
  | { kind: "user"; id: string; text: string; mid?: boolean; machine?: boolean; images?: string[] }
  /** `pages`: the page fences in the text (harness pages.md), by where each starts — its title,
   *  and where it was saved when it could be. */
  | { kind: "assistant"; id: string; text: string; streaming: boolean; pages?: Record<number, SavedPage> }
  | { kind: "reasoning"; id: string; text: string; streaming: boolean; started: number; ms?: number; tokens?: number }
  | {
      kind: "tool"
      id: string
      name: string
      args: unknown
      status: "running" | "done" | "error" | "denied"
      /** The call's one short title (harness display.md §1), from its arguments: the same from
       *  its start to its end. */
      title?: string
      /** What its result adds after the title: `+3 −1`, `exit 2`, `14 hits`, the lines read. */
      facts?: string[]
      /** A failed call's error, or why a call was denied: its first line. */
      note?: string
      /** A `!` command the person ran themselves: not a call of the turn. */
      own?: boolean
      ms?: number
      output?: string
      diff?: string
      /** A subagent's tool lines (the task tool), newest last. */
      children?: { name: string; title: string; isError?: boolean }[]
      /** The background job this call started (bash background, a background task), and how it is
       *  doing — from the `job` events, for the line under the call. */
      jobId?: string
      job?: JobInfo
    }
  | { kind: "notice"; id: string; text: string; level: NoticeLevel }
  | { kind: "diff"; id: string; title: string; patch: string }
  | { kind: "error"; id: string; text: string }
  /** How a reply that did not finish ended: the spec's line (`Stopped: by you`, `Failed: …`),
   *  and for an error with more than one line, the rest of it. */
  | { kind: "end"; id: string; line: string; failed: boolean; more?: string }

export type Phase = "idle" | "waiting" | "thinking" | "writing" | "tools"

/** A page in a reply: its title, and the file it was saved as (pages/store.ts) when there is a
 *  session to keep it under. */
export interface SavedPage {
  title: string
  path?: string
}

/** Whether a reply might hold a fenced block at all, before it is split. */
const mayFence = (text: string) => text.includes("```") || text.includes("~~~")

/** Every finished page fence in a reply, noted on the item so the transcript draws the note in
 *  its place — and saved the first time it is seen, as written, under the state directory, where
 *  there is a session to keep it under. */
function keepPages(sessionId: string | undefined, it: Extract<Item, { kind: "assistant" }>) {
  if (!mayFence(it.text)) return
  for (const seg of splitPages(it.text)) {
    if (seg.kind !== "page" || !seg.closed || it.pages?.[seg.start]) continue
    let path: string | undefined
    try {
      if (sessionId) path = savePage(sessionId, seg.code, seg.title)
    } catch {}
    ;(it.pages ??= {})[seg.start] = { title: seg.title, ...(path ? { path } : {}) }
  }
}

export interface Pending {
  tool: string
  args: unknown
  request: PermissionRequest
  decision: Decision
  preview?: { diff?: string; error?: string }
  /** What the model says the call is for. */
  purpose?: string
  /** The subagent (running as a job) that asks, when one does. */
  source?: { jobId: string; agent: string; description: string; /** Spec 3.4.0: a subagent of the tree. */ subagent?: { id: string; name: string; position: string } }
  resolve: (r: AskReply) => void
}

/** A job as the TUI keeps it: the registry's record, and whether the person has seen it end. */
export type TrackedJob = JobInfo & { unseen?: boolean }

export interface PendingQuestion {
  req: QuestionRequest
  resolve: (r: QuestionReply) => void
}

export interface ViewState {
  items: Item[]
  phase: Phase
  busySince: number
  usage?: Usage
  /** Context the next request holds (the engine's count); falls back to input + output. */
  used?: number
  /** Output tokens per second of the last reply. */
  rate?: number
  context?: number
  sessionId?: string
  pending?: Pending
  question?: PendingQuestion
  plan?: import("./components/plancard.tsx").PendingPlan
  /** The session's plan (plan_write / plan_update), drawn above the prompt while work is open. */
  livePlan?: Plan
  /** Tool call being streamed by the model, for the spinner line. */
  preparing?: string
  showReasoning: boolean
  expandTools: boolean
  /** Messages sent while the agent works, not yet given to it; `mode` says when they will be. */
  queued: { texts: string[]; mode: "steer" | "queue" }
  /** The server reading the prompt (llama.cpp): set while it reads, gone once the reply starts. */
  progress?: { total: number; done: number; processed: number; ms: number }
  /** The session's background jobs (the registry's list, kept from `job` events), running first. */
  jobs: TrackedJob[]
  /** Spec 3.4.0 (harness/progress.md): what the agent is doing now — the spinner line. */
  now?: import("../session/progress.ts").Progress | null
}

// What the model was given beside the words typed — attachments, and a session note
// (session/prefix.ts) — is not shown as typed.
const ATTACHMENT = { test: (t: string) => /^<(file|directory|shell|image) /.test(t) || t.startsWith("<editor>\n") || t.startsWith("<terminal>\n") || isNote(t) }
/** An attached picture as the model was told of it: `<image path="…"/>`, the whole part. */
const IMAGE_ATTACHMENT = /^<image path="([^"]+)"\/>$/gm
/** Running first, then by start — the registry's order. */
const byRunning = (a: JobInfo, b: JobInfo) => Number(b.state === "running") - Number(a.state === "running") || a.started - b.started
let seq = 0
const nextId = () => `i${++seq}`

/** The item that ends a reply which did not finish; none for one that did. */
function endItem(reason: string, error?: string): Extract<Item, { kind: "end" }> | undefined {
  const end = endOf(reason, error)
  const line = end && endLine({ ...end, since: 0 } as Progress, 0, num)
  if (!end || !line) return undefined
  const more = end.phase === "failed" ? error?.trim().split("\n").slice(1).join("\n").trim() : undefined
  return { kind: "end", id: nextId(), line, failed: end.phase === "failed", ...(more ? { more } : {}) }
}

export function createView(bus: Bus) {
  const [state, set] = createStore<ViewState>({ items: [], phase: "idle", busySince: 0, showReasoning: false, expandTools: false, queued: { texts: [], mode: "steer" }, jobs: [] })
  let stepStart = 0
  // The task's output tokens (every step, subagents included), and the reply
  // streaming now, counted as it arrives so the number moves before the step's usage comes in.
  // Not in the store: the spinner reads them on its own tick.
  let inTask = false
  /** The error of the turn that is ending, until its `done` draws it. */
  let failure: string | undefined
  let taskTokens = 0
  let liveChars = 0
  const startTask = () => {
    inTask = true
    taskTokens = 0
    liveChars = 0
    set("busySince", Date.now())
  }
  let buf: { kind: "text" | "reasoning"; text: string }[] = []
  let timer: ReturnType<typeof setTimeout> | undefined

  const flush = () => {
    timer = undefined
    if (!buf.length) return
    const chunks = buf
    buf = []
    set(
      produce((s) => {
        for (const c of chunks) {
          const last = s.items[s.items.length - 1]
          if (c.kind === "text") {
            if (last?.kind === "reasoning" && last.streaming) {
              last.streaming = false
              last.ms = Date.now() - last.started
            }
            if (last?.kind === "assistant" && last.streaming) last.text += c.text
            else s.items.push({ kind: "assistant", id: nextId(), text: c.text, streaming: true })
            const reply = s.items[s.items.length - 1]!
            if (reply.kind === "assistant") keepPages(s.sessionId, reply)
            s.phase = "writing"
          } else {
            if (last?.kind === "reasoning" && last.streaming) last.text += c.text
            else s.items.push({ kind: "reasoning", id: nextId(), text: c.text, streaming: true, started: Date.now() })
            s.phase = "thinking"
          }
        }
      }),
    )
  }
  const queue = (kind: "text" | "reasoning", text: string) => {
    buf.push({ kind, text })
    if (!timer) timer = setTimeout(flush, 33)
  }
  const settle = (s: ViewState) => {
    for (const it of s.items)
      if ((it.kind === "assistant" || it.kind === "reasoning") && it.streaming) {
        it.streaming = false
        if (it.kind === "reasoning") it.ms = Date.now() - it.started
        else keepPages(s.sessionId, it)
      }
  }

  bus.on((e: Event) => {
    if (e.type === "progress") {
      // done: what is behind it, the cached part included; never more than the whole.
      set("progress", { total: e.total, done: Math.min(e.total, e.cache + e.processed), processed: e.processed, ms: e.ms })
      return
    }
    if (e.type === "text" || e.type === "reasoning") {
      if (state.progress) set("progress", undefined)
      liveChars += e.text.length
      return queue(e.type, e.text)
    }
    flush()
    batch(() => {
      switch (e.type) {
        case "session":
          set("sessionId", e.id)
          break
        case "prompt":
          // A turn the harness started (a job's note): shown as such. A typed prompt is shown by
          // whoever sent it (view.user), as it was typed.
          if (e.machine) set(produce((s) => void s.items.push({ kind: "user", id: nextId(), text: e.text, machine: true })))
          break
        case "step":
          set(produce((s) => settle(s)))
          stepStart = state.items.length
          liveChars = 0
          // Work that is not a task of its own (a command that prompts the engine directly): the
          // clock starts here then.
          if (!inTask && state.phase === "idle") startTask()
          set({ phase: "waiting", preparing: undefined, progress: undefined })
          break
        case "tool_call_delta":
          // Thinking ends where the model starts writing a call, not when the call runs — which
          // may be minutes later, behind a permission prompt.
          if (e.name) set(produce((s) => (settle(s), (s.preparing = e.name), (s.progress = undefined))))
          break
        case "tool_start":
          set(
            produce((s) => {
              settle(s)
              s.items.push({ kind: "tool", id: e.id, name: e.name, args: e.args, status: "running", title: e.title ?? callTitle(e.args) })
              s.phase = "tools"
              s.preparing = undefined
            }),
          )
          break
        case "tool_end":
          set(
            "items",
            (it) => it.kind === "tool" && it.id === e.id,
            produce((it) => {
              if (it.kind !== "tool") return
              it.status = e.result.isError ? "error" : "done"
              it.facts = resultFacts(it.name, it.title, e.result)
              // A failure that says nothing beside its title says its first line.
              if (e.result.isError && !it.facts.length) it.note = e.result.output.trim().split("\n")[0]
              it.ms = e.ms
              it.output = e.result.output
              it.diff = typeof e.result.meta?.diff === "string" ? (e.result.meta.diff as string) : undefined
              if (typeof e.result.meta?.job === "string") {
                it.jobId = e.result.meta.job
                it.job = state.jobs.find((j) => j.id === it.jobId)
              }
            }),
          )
          break
        case "tool_denied":
          set(produce((s) => void s.items.push({ kind: "tool", id: e.id, name: e.name, args: e.args, status: "denied", title: e.title ?? callTitle(e.args), note: e.reason.split("\n")[0] })))
          break
        case "retract":
          set(produce((s) => void s.items.splice(stepStart)))
          break
        case "usage": {
          taskTokens += e.usage.output
          liveChars = 0
          if (!e.child) set({ usage: e.usage, context: e.context, used: e.used, ...(e.rate ? { rate: e.rate } : {}) })
          // The provider's count of the thinking is for the whole step: it is one thought's only
          // when the step had one. With several, each keeps its own estimate.
          if (e.usage.reasoning)
            set(
              produce((s) => {
                const thoughts = s.items.slice(stepStart).filter((it) => it.kind === "reasoning")
                if (thoughts.length === 1 && thoughts[0]!.kind === "reasoning") thoughts[0]!.tokens = e.usage.reasoning
              }),
            )
          break
        }
        case "inbox":
          set("queued", { texts: [...e.texts], mode: e.mode })
          break
        case "steered":
          // In the transcript where the model got it: after the last step's tools.
          set(produce((s) => (settle(s), void s.items.push(...e.texts.map((text) => ({ kind: "user" as const, id: nextId(), text, mid: true }))))))
          break
        case "task":
          if (e.state === "start") startTask()
          else inTask = false
          break
        case "phase":
          set("now", e.progress ? { ...e.progress } : null)
          break
        case "sub_tool":
          set(
            "items",
            (it) => it.kind === "tool" && it.id === e.callId,
            produce((it) => {
              if (it.kind !== "tool") return
              // Every line while it runs; a stored session shows none (they are not kept).
              it.children = [...(it.children ?? []), { name: e.name, title: e.title, isError: e.isError }]
            }),
          )
          break
        case "job":
          set(
            produce((s) => {
              const i = s.jobs.findIndex((j) => j.id === e.job.id)
              const was = i >= 0 ? s.jobs[i] : undefined
              // Ended: news until the person looks at the list or at the job.
              const unseen = e.state === "end" ? true : was?.unseen
              const next: TrackedJob = { ...e.job, ...(unseen ? { unseen } : {}) }
              if (i >= 0) s.jobs[i] = next
              else s.jobs.push(next)
              s.jobs.sort(byRunning)
              for (const it of s.items) if (it.kind === "tool" && it.jobId === e.job.id) it.job = e.job
            }),
          )
          break
        case "plan":
          set("livePlan", e.plan ? structuredClone(e.plan) : undefined)
          break
        case "notice":
          set(produce((s) => void s.items.push({ kind: "notice", id: nextId(), text: e.message, level: e.level ?? "warn" })))
          break
        case "error":
          // Said once, as the line that ends the reply (`Failed: …`), when the turn is done.
          failure = e.message
          break
        case "done":
          set(
            produce((s) => {
              settle(s)
              s.phase = "idle"
              s.preparing = undefined
              s.progress = undefined
              // A call still running when the turn ended never got its result: failed, not spinning.
              // (Not the person's own `!command`, which is no part of the turn and runs on.)
              for (const it of s.items) if (it.kind === "tool" && it.status === "running" && !it.jobId && !it.own) it.status = "error"
              const end = endItem(e.reason, failure)
              if (end) s.items.push(end)
            }),
          )
          failure = undefined
          break
      }
    })
  })

  // One interaction on screen at a time. Parallel subagents can ask at once; later asks wait
  // their turn instead of replacing the one being answered.
  let turnQueue: Promise<unknown> = Promise.resolve()
  const inTurn = <T,>(show: (done: (r: T) => void) => void): Promise<T> => {
    const p = turnQueue.then(() => new Promise<T>((resolve) => show(resolve)))
    turnQueue = p.catch(() => {})
    return p
  }
  /** An approval on screen, which an answer from elsewhere (the web UI) can take down —
   *  shown now, or skipped when its turn comes. */
  const askLocal = (req: Parameters<Asker["ask"]>[0]): LocalAsk => {
    let dismissed: AskReply | undefined
    let finish: ((r: AskReply) => void) | undefined
    const reply = inTurn<AskReply>((resolve) => {
      if (dismissed) return resolve(dismissed)
      set(produce((s) => settle(s)))
      finish = (r) => {
        finish = undefined
        set("pending", undefined)
        resolve(r)
      }
      set("pending", { ...req, resolve: (r) => finish?.(r) })
    })
    return {
      reply,
      dismiss: (r) => {
        dismissed = r
        finish?.(r)
      },
    }
  }
  /** A question or a plan card on screen, which an answer from the web UI can take down. */
  const cardLocal = <R,>(show: (finish: (r: R) => void) => void, hide: () => void): LocalAsk<R> => {
    let dismissed: { r: R } | undefined
    let finish: ((r: R) => void) | undefined
    const reply = inTurn<R>((resolve) => {
      if (dismissed) return resolve(dismissed.r)
      finish = (r) => {
        finish = undefined
        hide()
        resolve(r)
      }
      show((r) => finish?.(r))
    })
    return {
      reply,
      dismiss: (r) => {
        dismissed = { r }
        finish?.(r)
      },
    }
  }
  const questionLocal = (req: QuestionRequest) =>
    cardLocal<QuestionReply>(
      (done) => set("question", { req, resolve: done }),
      () => set("question", undefined),
    )
  const planLocal = (req: PlanRequest) =>
    cardLocal<PlanReply>(
      (done) => set("plan", { ...req, resolve: done }),
      () => set("plan", undefined),
    )
  /** Set by the session's sharing (acp/share.ts): an approval, a question or a plan asked here and in
   *  the web UI, the first answer winning. */
  let hooks: CardHooks = {}
  const asker: Asker = {
    ask: (req) => (hooks.ask ? hooks.ask(req, askLocal(req)) : askLocal(req).reply),
    question: (req, callId) => (hooks.question ? hooks.question(req, callId, questionLocal(req)) : questionLocal(req).reply),
    plan: (req, callId) => (hooks.plan ? hooks.plan(req, callId, planLocal(req)) : planLocal(req).reply),
  }

  return {
    state,
    asker,
    setCardHooks(h: CardHooks) {
      hooks = h
    },
    /** The task's output tokens so far, the streaming reply estimated (`estimated`: some of it is). */
    taskTokens(): { n: number; estimated: boolean } {
      return { n: taskTokens + Math.ceil(liveChars / CHARS_PER_TOKEN), estimated: liveChars > 0 }
    },
    user(text: string, images?: string[]) {
      set(produce((s) => void s.items.push({ kind: "user", id: nextId(), text, ...(images?.length ? { images } : {}) })))
      set({ phase: "waiting", busySince: Date.now() })
    },
    /** A report read here (harness reports.md): its title and where it came from as a line, then
     *  its body as a reply is drawn — Markdown, a page as its note. Of the transcript only: it is
     *  not part of the conversation. */
    report(title: string, meta: string, body: string) {
      set(
        produce((s) => {
          s.items.push({ kind: "notice", id: nextId(), text: `Report: ${title}${meta ? ` — ${meta}` : ""}`, level: "info" })
          const it: Extract<Item, { kind: "assistant" }> = { kind: "assistant", id: nextId(), text: body, streaming: false }
          keepPages(state.sessionId, it)
          s.items.push(it)
        }),
      )
    },
    info(text: string, level: NoticeLevel = "info") {
      set(produce((s) => void s.items.push({ kind: "notice", id: nextId(), text, level })))
    },
    /** A `!` command the user ran: shown like a tool call, without touching the phase. */
    shellStart(command: string): string {
      const id = nextId()
      set(produce((s) => void s.items.push({ kind: "tool", id, name: "bash", args: { command }, status: "running", title: `! ${command.split("\n")[0]}`, own: true })))
      return id
    },
    shellEnd(id: string, r: { output: string; title?: string; isError?: boolean; meta?: Record<string, unknown> }, ms: number) {
      set(
        "items",
        (it) => it.kind === "tool" && it.id === id,
        produce((it) => {
          if (it.kind !== "tool") return
          it.status = r.isError ? "error" : "done"
          it.facts = resultFacts("bash", undefined, r)
          it.output = r.output
          it.ms = ms
        }),
      )
    },
    diff(title: string, patch: string) {
      set(produce((s) => void s.items.push({ kind: "diff", id: nextId(), title, patch })))
    },
    clear() {
      set({ items: [], usage: undefined, used: undefined, jobs: [] })
    },
    /** The session's jobs as the registry has them now (at a start or a resume, before any event). */
    setJobs(list: JobInfo[]) {
      set("jobs", [...list].sort(byRunning))
    },
    /** The person looked at the list (or at one job): nothing is unseen any more. */
    seenJobs(id?: string) {
      set(
        produce((s) => {
          for (const j of s.jobs) if (id === undefined || j.id === id) delete j.unseen
        }),
      )
    },
    toggleReasoning() {
      set("showReasoning", (v) => !v)
    },
    toggleTools() {
      set("expandTools", (v) => !v)
    },
    /** Show a stored conversation. `ended`: how its last turn ended, when it did not finish. */
    load(messages: Message[], ended?: { reason: string; error?: string }) {
      const items: Item[] = []
      const tools = new Map<string, Extract<Item, { kind: "tool" }>>()
      const answered = new Set<string>()
      for (const m of messages) {
        if (m.role === "user" && m.parts[0]?.type === "text" && m.parts[0].text === CONTINUE_PROMPT)
          items.push({ kind: "user", id: nextId(), text: "↻ continue" })
        else if (m.role === "user" && m.parts[0]?.type === "text" && m.parts[0].text.startsWith(STEER_MARK))
          items.push({ kind: "user", id: nextId(), text: m.parts[0].text.slice(STEER_MARK.length).trim(), mid: true })
        else if (m.role === "user" && m.machine && m.parts[0]?.type === "text") items.push({ kind: "user", id: nextId(), text: shownLine(m.parts[0].text), machine: true })
        else if (m.role === "user" && m.parts[0]?.type === "text" && stripMark(m.parts[0].text).mark)
          // A job's note given mid-turn: without its mark, as a steer is shown.
          items.push({ kind: "user", id: nextId(), text: stripMark(m.parts[0].text).body.trim(), mid: true, machine: true })
        else if (m.role === "user") {
          // What was typed; attachments (@files, ! output) went to the model but are not shown again.
          // A picture that was attached is remembered by its path, as the attachment named it
          // (project/attach.ts), for the display's images tab.
          const images = m.parts.flatMap((p) => (p.type === "text" ? [...p.text.matchAll(IMAGE_ATTACHMENT)].map((x) => x[1]!) : []))
          items.push({ kind: "user", id: nextId(), text: m.parts.filter((p, i) => p.type === "text" && (i === 0 || !ATTACHMENT.test(p.text))).map((p) => (p.type === "text" ? p.text : "")).join("\n"), ...(images.length ? { images } : {}) })
        }
        else if (m.role === "assistant") {
          for (const p of m.parts) {
            if (p.type === "text" && p.text.trim()) {
              const it: Extract<Item, { kind: "assistant" }> = { kind: "assistant", id: nextId(), text: p.text, streaming: false }
              keepPages(state.sessionId, it)
              items.push(it)
            }
            else if (p.type === "reasoning" && p.text.trim()) items.push({ kind: "reasoning", id: nextId(), text: p.text, streaming: false, started: 0 })
            else if (p.type === "tool_call") {
              let args: unknown
              try {
                args = JSON.parse(p.args)
              } catch {}
              const t: Extract<Item, { kind: "tool" }> = { kind: "tool", id: p.id, name: p.name, args, status: "done", title: callTitle(args) }
              tools.set(p.id, t)
              items.push(t)
            }
          }
        } else {
          const t = tools.get(m.callId)
          answered.add(m.callId)
          if (t) {
            t.status = m.isError ? "error" : "done"
            t.output = m.content
            // A stored call keeps its title (its arguments are stored); its duration and facts were not.
            if (m.isError) t.note = m.content.trim().split("\n")[0]!.slice(0, 100)
          }
        }
      }
      // A stored call whose result never came (the turn was stopped, the process ended) failed:
      // it is not drawn as done (display.md §2).
      for (const [id, t] of tools) if (!answered.has(id)) t.status = "error"
      const end = ended ? endItem(ended.reason, ended.error) : undefined
      if (end) items.push(end)
      set({ items, usage: undefined, used: undefined })
    },
  }
}

export interface CardHooks {
  ask?: (req: Parameters<Asker["ask"]>[0], local: LocalAsk) => Promise<AskReply>
  question?: (req: QuestionRequest, callId: string | undefined, local: LocalAsk<QuestionReply>) => Promise<QuestionReply>
  plan?: (req: PlanRequest, callId: string | undefined, local: LocalAsk<PlanReply>) => Promise<PlanReply>
}

export type View = ReturnType<typeof createView>
export type { Mode }
