// LLeMbas CLI as an ACP agent (Agent Client Protocol, protocol version 1): `lembas serve --stdio`
// for an editor that speaks it, and — the same code — the far end of the LLeMbas link, where the
// web UI is the client.
//
// A session is an ordinary LLeMbas CLI session (createApp): the same tools, permissions, prompts and
// hardline as the TUI. What ACP adds is the plumbing: the client opens a session in a directory,
// sends prompts, and is streamed `session/update` notifications; an approval is a
// `session/request_permission` request to the client. A client that says it is LLeMbas
// (`clientCapabilities._meta.lembas`) also gets every engine event as a `_lembas/event`
// notification, so the web UI can draw what ACP has no words for (progress, usage, notices).
//
// **Limits are the device's.** On the link, `limits` comes from the device's own global `remote:`
// block: a directory outside `roots` is refused, a mode beyond `max_mode` is lowered to it, an
// untrusted project is refused, and an approval nobody answers in time is a denial. The hardline
// applies in every mode, as everywhere.
import { within } from "../within.ts"
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, statSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"
import { createApp, InteractiveOnlyError, type App, type SessionContext } from "../app.ts"
import { INTERACTIVE_REASON } from "../provider/interactive.ts"
import type { AskReply, Asker, Event } from "../bus/index.ts"
import { FileIndex } from "../project/files.ts"
import { loadSkills } from "../skill/index.ts"
import { commandSet, sourcesOf, type CommandInfo } from "../session/commands.ts"
import { loadConfig } from "../config/load.ts"
import { NOBODY_TO_ASK, type Answer, type QuestionReply, type QuestionRequest } from "../tool/ask_user.ts"
import { nobodyToApprove, type PlanReply, type PlanRequest } from "../tool/plan_submit.ts"
import { realPath } from "../permission/evaluate.ts"
import type { Plan } from "../plan/plan.ts"
import type { JobInfo } from "../jobs/registry.ts"
import { PLAN_META } from "../session/engine.ts"
import { ToolError } from "../tool/tool.ts"
import { dropAttachments, preparePrompt, storedAttachments } from "./prompt.ts"
import { addPendingDeleted, clearPendingDeleted, pendingDeleted } from "./pending.ts"
import { pickShell, shellLaunch } from "./shellrc.ts"
import { callTitle } from "../session/display.ts"
import { cancelOf, sessionTurnFile, sessionTurns, TurnLog } from "./turns.ts"
import { expandHome } from "../config/paths.ts"
import { asMode, MODES, type Mode } from "../config/schema.ts"
import { isLevel, readLevel, type Level } from "../provider/effort.ts"
import { HARNESS_VERSION } from "../harness.ts"
import { findProject, trustedRoots, trustedWithin, trustOf } from "../project/root.ts"
import { VERSION } from "../version.ts"
import { minimumFor, productOf, stdioProtocol } from "../lembas/connection.ts"
import { instances as loggedIn } from "../lembas/login.ts"
import { CWD_META, REMOTE_META, SCHEDULED_META, Store } from "../session/store.ts"
import { lastModels } from "../session/lastmodel.ts"
import type { Message } from "../provider/types.ts"
import type { Hub } from "./hub.ts"
import { INVALID_PARAMS, METHOD_NOT_FOUND, RpcError, type Peer } from "./rpc.ts"
import { jobList, jobOutput, jobSend, jobStop, jobTranscript, storedJobs, teamFindings, teamStop, teamTranscript, teamView, treeOf } from "./jobs.ts"
import { isNote } from "../session/prefix.ts"
import { outstandingReason } from "../session/outstanding.ts"
import { CANCELLED, changeBytes, completeBody, completeOnServer, currentLogin, diffContent, diffItems, editorBlock, editorSettings, loginOrRefuse, modelsForPicker, rewriteModel, rewriteParams, runRewrite, settingsToSet, type Login } from "./editor.ts"
import { CompletionContext } from "./complete_context.ts"
import { DeviceFiles, hashFd } from "./files.ts"
import { clientFor, ModelError, resolveModel } from "../provider/index.ts"
import { ProviderError, type ResolvedModel } from "../provider/types.ts"
import { lastModel, startModel } from "../session/lastmodel.ts"
import { readRaw } from "../config/settings.ts"
import { LOOP } from "../harness.ts"
import type { ShowRequest } from "../tool/show.ts"
import { deniedText, finalReply, judgeMonitor, monitorTimeout, notifyOf, permissionFor, refusalText, runMonitor, runOutcome, SCHEDULED, scheduledMode, type Report, type ScheduledTurn } from "./scheduled.ts"

/** The client's own id for a request (`_lembas/complete`, `_lembas/edit` and their cancels), read
 *  the same way wherever it is read. */
const requestId = (v: unknown): string | undefined => (typeof v === "string" && v ? v.slice(0, 100) : undefined)

export const ACP_VERSION = 1
/** The link's version (LLeMbas `services/device_link.py:PROTOCOL`, harness/acp.md *Versions*). 3:
 *  LLeMbas CLI 2.0 and LLeMbas 2.0, which speak it alone — a 1.x peer (1 and 2) and a 2.0 one refuse
 *  each other, each saying what to update. Within 3, every feature is still named in `capabilities`. */
export const LEMBAS_PROTOCOL = 3

export interface Limits {
  /** Directories a session may be opened in (and anything under them). Empty: none at all. */
  roots: string[]
  /** The most permissive mode a session may run in. */
  maxMode: Mode
  /** How long an approval waits before it counts as a denial. */
  approvalTimeoutMs: number
  /** Only trusted projects (their .agent config honoured). */
  requireTrust: boolean
  /** A terminal may be opened from the web UI (`remote.terminal`). Absent: no. */
  terminal?: boolean
  /** Its shell marks prompts, commands and the directory (`remote.terminal_integration`).
   *  Absent: yes. */
  terminalIntegration?: boolean
  /** `remote.enabled`, where the limits are the device's (the link, the service's hub). False:
   *  nothing new is opened or shared, whatever the roots say. Absent: not judged here. */
  enabled?: boolean
  /** Accept scheduled work (`remote.scheduled`, spec 3.5.0), with remote work on. Absent: no. */
  scheduled?: boolean
  /** `remote.files_that_run_code` (spec 3.11.0): device files may change files that run code.
   *  Absent: no. */
  filesThatRunCode?: boolean
  /** The link a terminal holds for /remote on a machine whose remote work is off: only
   *  the sessions shared from that terminal can be reached; the web UI opens none of its own. */
  sharedOnly?: boolean
}

/** The requests that are answered for a session whatever the limits have become (acp.md, *The
 *  device's limits*): stopping, asking and deleting are never refused for a limit. */
export const ALWAYS_ANSWERED = ["session/cancel", "_lembas/session/status", "_lembas/session/delete"]

/** A request for a session that is already open, under the limits as they are now: refused in
 *  the words a new session in its directory would be (`stop`: what it was doing is stopped), or
 *  served in a mode no looser than `max_mode`. */
export function openUnder(L: Limits | undefined, o: { cwd: string; mode: Mode; method: string; byName?: boolean }): { refused: string; stop: true } | { mode: Mode } {
  if (!L || o.byName || ALWAYS_ANSWERED.includes(o.method)) return { mode: o.mode }
  const why = refusalFor(L, o.cwd)
  if (why) return { refused: why, stop: true }
  return { mode: clampMode(o.mode, L.maxMode) }
}

/** Why a remote session may not be opened in `dir` under these limits, or undefined when it may. */
export function refusalFor(L: Limits | undefined, dir: string): string | undefined {
  if (!L) return undefined
  if (L.sharedOnly) return "remote work is off on this machine (remote.enabled); only the sessions its terminal shares (/remote) can be reached"
  if (L.enabled === false) return "remote work is off on this machine — lembas remote enable there (remote.enabled)"
  if (!L.roots.length) return "this device allows no folders for remote work yet — lembas remote add <dir> there (remote.roots)"
  if (!underRoots(dir, L.roots)) return `${dir} is outside the directories this device accepts remote work in — to allow it, run lembas remote add <dir> there (remote.roots)`
  if (L.requireTrust && trustOf(findProject(dir).root) !== "trusted" && !trustedWithin(realPath(dir)))
    return `${dir} is not in a trusted project on this device — trust it there first (lembas trust)`
  return undefined
}

/** The session_meta key saying a session has been in the web UI's hands: made by the link,
 *  opened by it from the store, or shared to it from a terminal. Such a session stays deletable
 *  from the web UI whatever becomes of its directory's trust — see deletableFor. */
export { REMOTE_META }

/** Why the instance may not delete this session, or undefined when it may.
 *
 *  Not `refusalFor`, the rule for *opening* a session: that rule asks for trust
 *  (remote.require_trust), which a delete has no use for — deleting a session's rows runs nothing in
 *  its directory, reads none of its project's config, starts none of its MCP servers. Judged by it,
 *  a delete would be refused for exactly the sessions the web UI had shown as chats: one shared by
 *  name (/remote) from a directory that is not trusted, once its terminal had let go of it; or one
 *  the web UI started in a trusted subdirectory of an untrusted project, whose stored root is that
 *  project's. The chat would be deleted, the refusal go nowhere, and the session stay in /sessions.
 *
 *  So: a session the web UI holds or a terminal shares now, or one marked as having been in its
 *  hands (REMOTE_META), may be deleted. Any other — from before the mark, or never shown — only
 *  inside remote.roots, and never on a machine whose remote work is off: the instance cannot list
 *  sessions, and is not given a way to reach one it has never been shown outside where it works. */
export function deletableFor(L: Limits | undefined, root: string, shown: boolean): string | undefined {
  if (!L || shown) return undefined
  if (L.sharedOnly) return "remote work is off on this machine (remote.enabled); only the sessions its terminal shares (/remote) can be reached"
  if (L.enabled === false) return "remote work is off on this machine — lembas remote enable there (remote.enabled)"
  if (!underRoots(root, L.roots)) return `${root} is outside the directories this device accepts remote work in (remote.roots)`
  return undefined
}

/** Mark a session as having been in the web UI's hands (REMOTE_META). Never in the way of what
 *  is being done: a store that cannot be written to only loses the mark. */
export function markRemote(store: Store | undefined, id: string | undefined) {
  if (!store || !id) return
  try {
    store.setMeta(id, REMOTE_META, true)
  } catch {}
}

/** One shell the web UI opened here. */
interface Terminal {
  proc: ReturnType<typeof Bun.spawn>
  pty: { write(d: string | Uint8Array): void; resize(cols: number, rows: number): void; close?(): void }
  /** The rc files its shell integration was given, removed with it. */
  cleanup(): void
  /** Where it was opened: judged again whenever something is typed into it. */
  cwd: string
}

/** Said with `_lembas/terminal/exit` when the device's limits closed a terminal. */
export const TERMINAL_OFF = "Terminals are switched off on this computer, or its folder is no longer accepted for remote work — closed there."

/** Most terminals one link may hold at once. */
const MAX_TERMINALS = 4

/** An effort level as the instance sends it (an effort, "off" or "default"); anything else is not
 *  one. Whether the model offers it is the session's to decide (readLevel). */
export function effortOf(v: unknown): Level | undefined {
  return isLevel(v) ? v : undefined
}

const MODE_RANK: Record<Mode, number> = { auto: 0, edit: 1, manual: 2, plan: 3 }
export function clampMode(wanted: Mode, max: Mode): Mode {
  return MODE_RANK[wanted] < MODE_RANK[max] ? max : wanted
}

export function underRoots(dir: string, roots: string[]): boolean {
  // Symlinks followed (realPath), so a link inside a root that points out of it is outside.
  const target = realPath(dir)
  return roots.some((r) => {
    return within(target, realPath(expandHome(r)))
  })
}

/** The ACP tool kind for a LLeMbas CLI tool, for the client's icon. */
export function toolKind(name: string): string {
  if (["read", "list", "view_image"].includes(name)) return "read"
  if (["write", "edit", "multiedit", "apply_patch"].includes(name)) return "edit"
  if (["glob", "grep", "session_search", "knowledge_search", "notes_search"].includes(name)) return "search"
  if (["bash", "job_stop"].includes(name)) return "execute"
  if (["job_output", "job_list"].includes(name)) return "read"
  if (["web_fetch", "web_search"].includes(name)) return "fetch"
  // A message between agents (job_send, report) is nothing the kinds name.
  return "other"
}

export interface Session {
  id: string
  app: App
  cwd: string
  prompting: boolean
  /** The link's agent passing its events on and asking its approvals now: with the hub,
   *  a session outlives the link it was started on, and the next link takes it over. */
  agent?: AcpAgent
  off?: () => void
  /** Prompts that came while it worked: they wait their turn instead of being refused. */
  queue?: Promise<unknown>
  /** The turn the harness started by itself and runs now (a note waking the session, acp.md *A turn
   *  the harness starts*): no prompt of the client's began it, and `end` lets the queue move on. */
  own?: { turnId: string; end: () => void }
  /** Its turns by id: a prompt sent twice runs once. */
  turns: TurnLog<PromptResult>
  /** The prompts waiting their turn, by id: what takes one out of the queue (`session/cancel`
   *  with its turnId) — it is answered as cancelled then, and never runs. */
  waiting?: Map<string, () => void>
  /** The command set last sent to the client, to send it again only when it changed. */
  commands?: string
  /** Spec 3.8.0: the report the run under way has written (the last one), for its answer. */
  report?: Report
  /** How the session was opened, when a schedule opened it: what its list of tools follows. */
  opened?: ScheduledTurn
  /** The scheduled turn it runs now (spec 3.5.0): its mode is the ceiling, its approvals wait
   *  the schedule's wait and say so, and nobody answers a question or a plan. */
  scheduled?: ScheduledTurn
}

/** Whether a turn runs in the session now, whoever started it: a prompt of the client's, or the
 *  harness's own (a note waking it). What status, steer, compact, rewind and letting go ask. */
export const working = (s: Session): boolean => s.prompting || s.own !== undefined

/** Whether the session is anything but idle: a turn runs or waits its turn — or none does, and
 *  work of it is still out: a subagent that works or waits, a report about to wake it, a
 *  background command (session/outstanding.ts; acp.md, *A session that still has work out*). What
 *  the service asks before it starts again for an update, closes the link for a change of limits,
 *  or lets a terminal have the session: each of those would lose that work. */
export const occupied = (s: Session): boolean => working(s) || s.queue !== undefined || s.app.out().has_work

/** Why a terminal may not have this session now, in words — or undefined when it may. */
export function keeps(s: Session): string | undefined {
  if (working(s) || s.queue !== undefined) return "this session is working on a prompt from the web UI — wait for it to finish, then open it"
  return outstandingReason(s.app.out())
}

/** A `task` event of a turn no prompt of the client's began — the harness's own. It is kept in the
 *  session's turn log as a terminal's turns are (running, then the last one finished, with no
 *  answer of this side's), and it holds the queue: a prompt that arrives meanwhile runs after it,
 *  never beside it. True for such a turn's events. */
function ownTurn(s: Session, e: Event): boolean {
  if (e.type !== "task" || !e.turnId) return false
  if (e.state === "start") {
    // While a prompt of the client's runs, every turn is that prompt's.
    if (s.prompting) return false
    let end!: () => void
    const over = new Promise<void>((r) => (end = r))
    s.own = { turnId: e.turnId, end }
    s.turns.started(e.turnId)
    const tail = (s.queue ?? Promise.resolve()).then(() => over)
    s.queue = tail
    void tail.then(() => {
      if (s.queue === tail) s.queue = undefined
    })
    return true
  }
  if (s.own?.turnId !== e.turnId) return false
  s.turns.ended(e.turnId)
  s.own.end()
  s.own = undefined
  return true
}

/** What `session/prompt` answers. */
export type PromptResult = { stopReason: string; _meta?: { lembas: Record<string, unknown> } }

/** A prompt's text only, for a terminal of an older build that takes no blocks. */
function promptText(blocks: unknown): string {
  if (!Array.isArray(blocks)) throw new RpcError(INVALID_PARAMS, "prompt must be an array of content blocks")
  return (blocks as any[])
    .filter((b) => b?.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n\n")
    .trim()
}

/** A session's turn log: one file, the service's and every terminal's. */
const turnStore = (sessionId: string) => sessionTurnFile<PromptResult>(sessionId)
const turnLog = (sessionId: string) => sessionTurns<PromptResult>(sessionId)

/** `Context` (harness/acp.md): what the client holds for a session, read from `_meta.lembas` of
 *  `session/new` and `session/prompt`. Undefined when none of its fields is there (a prompt's
 *  `_meta.lembas` with a turnId alone changes nothing); fields the client leaves out are unset. */
export function contextOf(meta: any): SessionContext | undefined {
  const m = meta?.lembas
  if (!m || typeof m !== "object") return undefined
  const out: SessionContext = {}
  const str = (v: unknown) => (typeof v === "string" ? v : "")
  if (typeof m.system_prompt === "string") out.instructions = m.system_prompt
  if (m.personalization === null) out.personalization = null
  else if (m.personalization && typeof m.personalization === "object")
    out.personalization = { personality: str(m.personalization.personality), personality_custom: str(m.personalization.personality_custom), instructions: str(m.personalization.instructions) }
  // `library` (an instance's knowledge bases, 1.1.0) is not read: the CLI's knowledge bases are its
  // own (spec 3.0.0), and a 3.0.0 instance sends none.
  return Object.keys(out).length ? out : undefined
}

/** The `plan` session update: ACP's flat entries for an editor, the structure for the web UI
 *  (`_meta.lembas.plan`, null when cleared). */
export function planUpdate(plan: Plan | null | undefined) {
  const entries = (plan?.phases.flatMap((p) => p.tasks) ?? []).map((t) => ({
    content: t.text,
    status: t.status === "done" || t.status === "dropped" ? "completed" : t.status === "doing" ? "in_progress" : "pending",
    priority: "medium",
  }))
  return { sessionUpdate: "plan", entries, _meta: { lembas: { plan: plan ?? null } } }
}

/** The turn id the web UI gave a prompt, or a new one. */
export function turnIdOf(p: any): string {
  const id = p?._meta?.lembas?.turnId
  return typeof id === "string" && id.trim() ? id.trim().slice(0, 100) : crypto.randomUUID()
}

/** What every client is told this build answers of the `_lembas/*` extension — the web UI offers
 *  only what works here instead of finding out from a method-not-found. */
export const CAPABILITIES = [
  "directories",
  "configure",
  "steer",
  // A session id lasts — across a restart here or there it is opened from the store again — and
  // the terminals' sessions are announced and reachable.
  "sessions",
  // The session's own state is asked here rather than guessed from the instance's rows; deleting,
  // compacting and naming it reach the one session both sides show.
  "status",
  "delete",
  "compact",
  "title",
  // Protocol 2: @ file search, the command set, images and files in a prompt, ask_user and
  // plan_submit answered from the web, the model event, turn ids.
  "files",
  "commands",
  "attachments",
  "ask",
  "plan",
  "model",
  "turns",
  // Harness spec 1.1.0: what only the client knows comes with the session (its instructions,
  // personalization, library scope), the plan travels as a structure, library calls
  // carry the chat's scope, and a client may rewind a session.
  "context",
  "library",
  "plan_state",
  "rewind",
  // Harness spec 2.0.0: the session's background jobs — the `job` and `job_note` events, the
  // `_lembas/jobs` and `_lembas/job/*` methods, `jobs` in `status`, `job` on an approval, and a
  // note's turn marked `machine`.
  "jobs",
  // Harness spec 3.0.0: the show tool, offered in a session the client opened when the client
  // said it can show files; the device sends the file with `_lembas/show`.
  "show",
  // Harness spec 3.4.0: the progress phases (the `phase` event, `progress` in status); the subagent
  // tree (the `team` event with the tree, `_lembas/team*`, `subagent` on an approval); the chat's
  // Subagents setting read from `_meta.lembas.agents` (an agent chat's subagents are this device's).
  "progress",
  "tree",
  "agents",
  // Harness spec 3.5.0: scheduled turns (`scheduled` in session/new and session/prompt, the run's
  // outcome in the answer, `scheduled` on an approval) and `_lembas/monitor`. Whether this device
  // accepts them now is `limits.scheduled`.
  "scheduled",
  // Harness spec 3.8.0 (reports.md §6): `scheduled.notify` read; report_write offered to a run's
  // model, and the report it writes carried in the turn's answer.
  "reports",
  // Harness spec 3.9.0: `model` on a Dir of `_lembas/directories` — the model last used in
  // exactly that directory — and `list: false`, the directory alone.
  "directory_model",
  // Harness spec 3.10.0 (acp.md, *A turn the harness starts*): a turn a note starts by itself is a
  // turn in `status`, takes a steer, makes a prompt wait, hands back `unsent` on its `task` end
  // and is in `history` with `machine`.
  "harness_turns",
  // Harness spec 3.11.0 (acp.md, *An editor as the client*): autocomplete, the rewrite of a
  // selection, the editor block of a prompt, the models for a picker and the person's two model
  // settings — and, for a client that said `editor: true`, edits as ACP diff items.
  "editor",
  // Harness spec 3.11.0: for a client that said `media: true`, the show tool also hands over a file
  // that is not text, fetched with `_lembas/show/read`.
  "media",
] as const
export const STOP: Record<string, string> = { stop: "end_turn", steps: "max_turn_requests", budget: "max_tokens", cancelled: "cancelled", error: "end_turn" }

/** `_meta.lembas.min_client`: the minimum the logged-in server's discovery named for the product
 *  a client says it is (`llembas-nvim` → `min_clients.nvim`), as this machine last heard it — at
 *  login, at a refresh, at the service's dial. Undefined when not logged in, when the client is not
 *  a LLeMbas product, or when the server names no minimum for it. */
export function minClientFor(clientInfoName: unknown): string | undefined {
  const product = productOf(clientInfoName)
  if (!product) return undefined
  try {
    const all = Object.values(loggedIn())
    return all.length === 1 ? minimumFor(all[0]!.min_clients, product) : undefined
  } catch {
    return undefined
  }
}

/** `clientInfo` as one loggable word, `name/version` — or undefined when the client gave none. */
export function clientName(info: unknown): string | undefined {
  const word = (v: unknown) => (typeof v === "string" ? v.replace(/[^\x21-\x7e]+/g, " ").trim().slice(0, 80) : "")
  const o = info && typeof info === "object" ? (info as { name?: unknown; version?: unknown }) : {}
  const name = word(o.name)
  if (!name) return undefined
  const version = word(o.version)
  return version ? `${name}/${version}` : name
}

/** A turn's `error` event as the prompt's answer carries it: a code and one line. */
export function turnError(e: { message: string; code?: string }): { code: string; message: string } {
  const line = e.message.split("\n").find((l) => l.trim()) ?? "the turn failed"
  return { code: e.code ?? "failed", message: line.trim().slice(0, 600) }
}

type AskRequest = Parameters<Asker["ask"]>[0]

/** `session/request_permission`'s params for an approval — the same card whichever process asks
 *  (the hub for a session a terminal runs). `patient`: a person may answer at the terminal
 *  too, so the instance waits rather than timing the card out. */
export function permissionParams(sessionId: string, req: AskRequest, o: { patient?: boolean; toolCallId?: string; scheduled?: ScheduledTurn; editor?: boolean } = {}) {
  const offerAlways = !req.request.alwaysAsk
  // Spec 3.11.0 (acp.md *Edits as diffs*): to a client that said it is an editor the change travels
  // as ACP diff items — each file's text now and after — while the texts fit; to any other, and
  // beyond that, as the unified diff in one text item.
  const files = req.preview?.files
  const items = files?.length && diffContent({ editor: o.editor === true, when: "ask", bytes: changeBytes(files) })[0] === "diff" ? diffItems(files) : undefined
  return {
    sessionId,
    toolCall: {
      toolCallId: o.toolCallId ?? crypto.randomUUID(),
      // The card's title is the whole command, or the tool's name: a card is read before it is
      // answered. The call's short title (display.md §1) belongs on tool_call, not here.
      title: req.request.command ?? req.tool,
      kind: toolKind(req.tool),
      status: "pending",
      rawInput: req.args,
      ...(items ? { content: items } : req.preview?.diff ? { content: [{ type: "content", content: { type: "text", text: req.preview.diff } }] } : {}),
    },
    options: [
      { optionId: "once", kind: "allow_once", name: "Allow once" },
      ...(offerAlways ? [{ optionId: "session", kind: "allow_always", name: "Always, this session" }] : []),
      { optionId: "deny", kind: "reject_once", name: "Deny" },
    ],
    _meta: {
      lembas: {
        tool: req.tool,
        reason: req.decision.reason,
        purpose: req.purpose,
        always: req.decision.always ?? req.request.always,
        ...(o.patient ? { patient: true } : {}),
        // Which subagent asks (capability jobs), so the card can say — it may ask while the session itself is idle.
        ...(req.source ? { job: { id: req.source.jobId, agent: req.source.agent, description: req.source.description } } : {}),
        // Spec 3.4.0 (capability tree): a subagent of the tree whose call only the person can allow.
        ...(req.source?.subagent ? { subagent: req.source.subagent } : {}),
        // Spec 3.5.0 (capability scheduled): a scheduled turn's call — the client puts it to the
        // person where they are, and the device waits the schedule's wait.
        ...(o.scheduled ? { scheduled: { schedule_id: o.scheduled.scheduleId, run_id: o.scheduled.runId, wait_s: Math.round(o.scheduled.waitMs / 1000) } } : {}),
      },
    },
  }
}

/** The client's answer to that, as the engine's reply. */
export function replyFrom(answer: any, offerAlways: boolean): AskReply {
  const chosen = answer?.outcome?.outcome === "selected" ? String(answer.outcome.optionId) : "deny"
  const command = typeof answer?._meta?.lembas?.command === "string" ? answer._meta.lembas.command : undefined
  if (chosen === "once") return command ? { kind: "once", command } : { kind: "once" }
  if (chosen === "session" && offerAlways) return { kind: "session" }
  const feedback = typeof answer?._meta?.lembas?.feedback === "string" ? answer._meta.lembas.feedback : undefined
  return feedback ? { kind: "deny", feedback } : { kind: "deny" }
}

/** `_lembas/question`'s params: the ask_user card, keyed by its tool call. */
/** The longest option label LLeMbas shows (it cuts the rest); the card gets labels this long, the
 *  model's answer the whole of each one chosen (questionReplyFrom). */
export const LABEL_MAX = 240

export function questionParams(sessionId: string, req: QuestionRequest, toolCallId: string | undefined, o: { patient?: boolean } = {}) {
  const questions = req.questions.map((q) => ({ ...q, options: q.options.map((x) => ({ ...x, label: x.label.slice(0, LABEL_MAX) })) }))
  return { sessionId, toolCallId: toolCallId ?? crypto.randomUUID(), ...(req.why ? { why: req.why } : {}), questions, _meta: { lembas: o.patient ? { patient: true } : {} } }
}

/** `_lembas/plan`'s params: the plan_submit card, with the plan's markdown and its structure
 *  (capability `plan_state`; a client without it draws `text`). */
export function planParams(sessionId: string, req: PlanRequest, toolCallId: string | undefined, o: { patient?: boolean } = {}) {
  return { sessionId, toolCallId: toolCallId ?? crypto.randomUUID(), path: req.path, text: req.text, plan: req.plan, _meta: { lembas: o.patient ? { patient: true } : {} } }
}

/** The client's answer to `_lembas/question`, as the tool's reply. Anything else is a dismissal. */
export function questionReplyFrom(answer: any, req: QuestionRequest): QuestionReply {
  if (answer?.outcome !== "answered" || !Array.isArray(answer.answers)) return { dismissed: true }
  const answers: Answer[] = []
  for (const [i, a] of (answer.answers as any[]).entries()) {
    if (i >= req.questions.length) break
    if (a?.kind === "options" && Array.isArray(a.labels)) {
      // A label cut for the card is the option's whole label again.
      const full = (l: string) => req.questions[i]!.options.find((x) => x.label === l)?.label ?? req.questions[i]!.options.find((x) => x.label.slice(0, LABEL_MAX) === l)?.label ?? l
      answers[i] = { kind: "options", labels: a.labels.filter((l: unknown): l is string => typeof l === "string").map(full) }
    }
    else if ((a?.kind === "custom" || a?.kind === "back") && typeof a.text === "string") answers[i] = { kind: a.kind, text: a.text }
    // A question left blank (the card says one may be): a hole, which the tool's reply reads as
    // "(no answer)" -- not the whole card dismissed, which lost the answers given beside it.
    // `null` is read the same way, from a LLeMbas that sent that before `skipped` was agreed.
    else if (a === null || a?.kind === "skipped") continue
    else return { dismissed: true }
  }
  return { answers }
}

/** The client's answer to `_lembas/plan`. `maxMode`: the device's limit — an approval cannot put
 *  the session in a mode beyond it; where even manual is beyond it, nothing is decided. */
export function planReplyFrom(answer: any, maxMode?: Mode): PlanReply {
  if (answer?.outcome === "approve") {
    const wanted: Mode = answer.mode === "manual" ? "manual" : "edit"
    const mode = maxMode ? clampMode(wanted, maxMode) : wanted
    return mode === "edit" || mode === "manual" ? { kind: "approve", mode } : { kind: "dismissed" }
  }
  if (answer?.outcome === "revise" && typeof answer.feedback === "string" && answer.feedback.trim()) return { kind: "revise", feedback: answer.feedback.trim() }
  return { kind: "dismissed" }
}

/** Text the expander added to a user message (an @file, an image, a listing, a `!` command's output). */
// What the model was given beside the words typed — attachments, and a session note
// (session/prefix.ts) — is not shown as typed.
// The editor's block (acp.md *Editor context in a prompt*) is the client's word, not the person's.
const ATTACHMENT = { test: (t: string) => /^<(file|directory|shell|image) /.test(t) || t.startsWith("<editor>\n") || t.startsWith("<terminal>\n") || isNote(t) }

/** A stored session as turns the web UI can draw: each person's message, then what the
 *  model said, thought and ran in answer, up to the next one. A message's attachments are chips,
 *  not text. */
export function historyTurns(messages: Message[], cwd = "") {
  type Tool = { id: string; name: string; args: string; output?: string; isError?: boolean }
  type Turn = { role: "user"; text: string; turnId?: string; attachments?: ReturnType<typeof storedAttachments>; machine?: true } | { role: "assistant"; text: string; reasoning: string; tools: Tool[] }
  const turns: Turn[] = []
  let reply: Extract<Turn, { role: "assistant" }> | undefined
  const calls = new Map<string, Tool>()
  for (const m of messages) {
    if (m.role === "user") {
      reply = undefined
      const texts = m.parts.map((p) => (p.type === "text" ? p.text : ""))
      // The words typed are the first part; an attachment never is — so a message that happens to
      // start like one is still shown.
      const text = texts.filter((t, i) => i === 0 || !ATTACHMENT.test(t)).join("\n").trim()
      const attachments = storedAttachments(texts, cwd)
      // A turn the harness started (a note, with its mark) is in the history as what it is.
      if (text || attachments.length) turns.push({ role: "user", text, ...(m.turnId ? { turnId: m.turnId } : {}), ...(attachments.length ? { attachments } : {}), ...(m.machine ? { machine: true as const } : {}) })
      continue
    }
    if (!reply) {
      reply = { role: "assistant", text: "", reasoning: "", tools: [] }
      turns.push(reply)
    }
    if (m.role === "assistant") {
      for (const p of m.parts) {
        if (p.type === "text") reply.text += p.text
        else if (p.type === "reasoning") reply.reasoning += p.text
        else if (p.type === "tool_call") {
          const t: Tool = { id: p.id, name: p.name, args: p.args }
          calls.set(p.id, t)
          reply.tools.push(t)
        }
      }
    } else {
      const t = calls.get(m.callId)
      if (t) {
        t.output = m.content.slice(0, 20_000)
        t.isError = m.isError === true
      }
    }
  }
  return turns
}

export class AcpAgent {
  private sessions: Map<string, Session>
  private terminals = new Map<string, Terminal>()
  private lembas = false
  /** The `_lembas` protocol the client says it speaks (`clientCapabilities._meta.lembas.protocol`):
   *  question and plan cards only for 2 or later — a client may say `lembas` and have neither. */
  private clientProtocol = 1
  /** Called once `initialize` has been answered: for the link, the moment it is linked. */
  onInitialized?: () => void
  /** The client as it named itself in `initialize` (`llembas-nvim/1.0.0`), for the log. */
  client?: string
  private get cards() {
    return this.lembas && this.clientProtocol >= 2
  }
  /** True when serving a remote LLeMbas web-UI link (not a local `serve --stdio` editor). */
  private get isLink() {
    return Boolean(this.instanceConnection || this.limits)
  }
  /** The client shows files (`show: true` in `clientCapabilities._meta.lembas`, spec 3.0.0): the
   *  show tool is offered in the sessions it opens, and nowhere else. */
  private shows = false
  /** initialize has been answered: notifications about sessions may go out from now on. */
  private ready = false
  /** Spec 3.11.0: the client said it is an editor (`editor: true`) — edits travel as diff items. */
  private editorClient = false
  /** The client shows files that are not text (`media: true`). */
  private media = false
  /** ACP's `clientCapabilities.fs`: the client reads and writes text files for the agent. */
  private clientFs = { read: false, write: false }
  /** The login autocomplete is sent with, held between requests: nothing is read per keystroke. */
  private login?: Login
  /** The one autocomplete request under way: a newer one stops it. */
  private completion?: { id?: string; abort: AbortController }
  /** Every rewrite under way — stopped with the client — and those that carried an id, by it. */
  private rewrites = new Set<AbortController>()
  private rewriteIds = new Map<string, AbortController>()
  /** Files handed to the client by the show tool, for `_lembas/show/read`, while their request is
   *  open: each an open descriptor, so what is read is the file the tool was allowed to show. */
  private handles = new Map<string, { fd: number; size: number; mtimeMs: number }>()
  /** `_lembas/fs/*`: the device's files, on the link only. */
  private files = new DeviceFiles(() => (this.limits ? { roots: this.limits.roots, maxMode: this.limits.maxMode, enabled: this.limits.enabled, sharedOnly: this.limits.sharedOnly, runsCode: this.limits.filesThatRunCode === true } : undefined))

  constructor(
    private peer: Peer,
    private limits?: Limits,
    /** On the link: the connection that is the instance on the other end (the login's webui
     *  connection), so a model the instance names (`deepseek-flash`) is `example/deepseek-flash`
     *  here. */
    private instanceConnection?: string,
    /** The hub: sessions the terminals here run, reached through it. */
    private hub?: Hub,
    /** The `_lembas` protocol this link says: 2 where the instance speaks it, else 1. */
    private protocol: number = LEMBAS_PROTOCOL,
  ) {
    peer.handle("initialize", (p) => this.initialize(p))
    peer.handle("authenticate", () => ({}))
    peer.handle("session/new", (p) => this.newSession(p))
    peer.handle("session/prompt", (p) => this.prompt(p))
    peer.handle("session/set_mode", (p) => this.setMode(p))
    peer.handle("_lembas/directories", (p) => this.directories(p))
    peer.handle("_lembas/configure", (p) => this.configure(p))
    peer.handle("_lembas/steer", (p) => this.steer(p))
    peer.handle("_lembas/session/history", (p) => this.history(p))
    peer.handle("_lembas/session/status", (p) => this.status(p))
    peer.handle("_lembas/session/delete", (p) => this.deleteSession(p))
    peer.handle("_lembas/session/compact", (p) => this.compact(p))
    peer.handle("_lembas/session/title", (p) => this.retitle(p))
    peer.handle("_lembas/session/rewind", (p) => this.rewind(p))
    peer.handle("_lembas/terminal/open", (p) => this.terminalOpen(p))
    peer.handle("_lembas/files/search", (p) => this.filesSearch(p))
    peer.handle("_lembas/commands", (p) => this.commands(p))
    peer.handle("_lembas/jobs", (p) => this.jobs(p))
    peer.handle("_lembas/job/output", (p) => this.job("output", p))
    peer.handle("_lembas/job/stop", (p) => this.job("stop", p))
    peer.handle("_lembas/job/send", (p) => this.job("send", p))
    peer.handle("_lembas/job/transcript", (p) => this.job("transcript", p))
    peer.handle("_lembas/team", (p) => this.tree("team", p))
    peer.handle("_lembas/team/transcript", (p) => this.tree("team_transcript", p))
    peer.handle("_lembas/team/findings", (p) => this.tree("team_findings", p))
    peer.handle("_lembas/team/stop", (p) => this.tree("team_stop", p))
    peer.handle("_lembas/monitor", (p) => this.monitor(p))
    // Spec 3.11.0: an editor as the client, files that are not text shown, and device files.
    peer.handle("_lembas/complete", (p) => this.complete(p))
    peer.on("_lembas/complete/cancel", (p) => this.completeCancel(p))
    peer.on("_lembas/complete/warm", (p) => this.completeWarm(p))
    peer.handle("_lembas/sessions/list", (p) => this.listSessions(p))
    peer.handle("_lembas/sessions/resume", (p) => this.resumeSession(p))
    peer.handle("_lembas/edit", (p) => this.edit(p))
    peer.on("_lembas/edit/cancel", (p) => this.rewriteIds.get(requestId(p?.id) ?? "")?.abort())
    peer.handle("_lembas/models", async () => modelsForPicker(loginOrRefuse(currentLogin())))
    peer.handle("_lembas/editor/settings", (p) => this.editorSettings(p))
    peer.handle("_lembas/show/read", (p) => this.showRead(p))
    peer.handle("_lembas/fs/list", (p) => this.files.list(p))
    peer.handle("_lembas/fs/stat", (p) => this.files.stat(p))
    peer.handle("_lembas/fs/read", (p) => this.files.read(p))
    peer.handle("_lembas/fs/write", (p) => this.files.write(p))
    peer.handle("_lembas/fs/mkdir", (p) => this.files.mkdir(p))
    peer.handle("_lembas/fs/move", (p) => this.files.move(p))
    peer.handle("_lembas/fs/copy", (p) => this.files.copy(p))
    peer.handle("_lembas/fs/delete", (p) => this.files.delete(p))
    peer.handle("_lembas/fs/search", (p) => this.files.search(p))
    peer.on("_lembas/terminal/input", (p) => this.terminalInput(p))
    peer.on("_lembas/terminal/resize", (p) => this.terminalResize(p))
    peer.on("_lembas/terminal/close", (p) => this.terminalClose(String(p?.terminalId ?? "")))
    // ACP's notification, answered with nothing — and the same as a request, answered with what
    // was found (acp.md `session/cancel`).
    peer.on("session/cancel", (p) => void this.cancel(p).catch(() => {}))
    peer.handle("session/cancel", (p) => this.cancel(p))
    // With the hub (the service), the sessions are its, not this link's: a link that drops
    // and comes back -- the instance updated, the network blinked -- finds them still working, and
    // the instance follows them again instead of losing the turn. Without it (`serve --stdio`), the
    // sessions end with the client.
    this.sessions = hub?.held ?? new Map()
    for (const s of this.sessions.values()) this.adopt(s)
    hub?.attach(this)
    peer.onClose(() => {
      hub?.detach(this)
      if (!hub) for (const s of this.sessions.values()) s.app.cancel()
      for (const id of [...this.terminals.keys()]) this.terminalClose(id)
      // What this client had under way goes with it: its autocomplete, its rewrites, its uploads.
      this.completion?.abort.abort()
      for (const a of this.rewrites) a.abort()
      for (const h of this.handles.values()) closeSync(h.fd)
      this.handles.clear()
      this.files.close()
    })
  }

  private initialize(p: any) {
    const said = p?.clientCapabilities?._meta?.lembas
    this.lembas = Boolean(said)
    // Both use the lower of the two protocols (harness connection.md §5): a client that says a
    // higher one than this build has is answered this build's, and told so in words.
    const agreed = stdioProtocol(this.protocol, said?.protocol)
    this.clientProtocol = agreed.use
    const notice = agreed.told
      ? `this LLeMbas CLI ${VERSION} speaks protocol ${this.protocol}, and the client said ${said.protocol}: both use ${agreed.use}. Update LLeMbas CLI for what the client's newer protocol adds.`
      : undefined
    // Who the client is (ACP's `clientInfo`; a LLeMbas client says `llembas-<product>`): for the
    // log, where a person or a bug report can find which client and version this was. Nothing is
    // decided by it. Model-free text from outside: one line, no control characters, capped.
    this.client = clientName(p?.clientInfo)
    // The lowest version of the client's own product the server it works through still serves
    // (harness connection.md §5), where this machine's login knows it: the client compares and
    // says so itself. Not on the link — there the client is the server.
    const minClient = this.isLink ? undefined : minClientFor(p?.clientInfo?.name)
    if (!this.isLink) console.error(`client: ${this.client ?? "unnamed"}, protocol ${said ? agreed.use : "none (plain ACP)"}${notice ? ` — ${notice}` : ""}`)
    this.shows = said?.show === true
    this.editorClient = said?.editor === true
    this.media = said?.media === true
    const fs = p?.clientCapabilities?.fs
    // Honoured on `serve --stdio` only: the link's client is a server, which holds no buffers of
    // this machine's files — taking its word would have every file tool read from it and write to it.
    this.clientFs = this.limits ? { read: false, write: false } : { read: fs?.readTextFile === true, write: fs?.writeTextFile === true }
    for (const s of this.sessions.values()) if (s.agent === this) this.equipShow(s)
    // The sessions this link took over (the hub's) get their command set once the client
    // knows the agent — after this answer, not before it.
    setTimeout(() => {
      this.ready = true
      this.onInitialized?.()
      for (const s of this.sessions.values()) if (s.agent === this) this.sendCommands(s, true)
      for (const t of this.hub?.shared.values() ?? []) if (t.commands) this.commandsShared(t.sessionId, t.commands)
      this.flushDeleted()
    }, 0)
    return {
      protocolVersion: ACP_VERSION,
      agentCapabilities: {
        // Not ACP's session/load (that replays the history as updates): a session id the instance
        // kept is simply prompted again, and opened from the store here when it is not in memory.
        loadSession: false,
        // Images and files in a prompt, stored as the TUI stores a paste.
        promptCapabilities: { image: true, audio: false, embeddedContext: true },
        mcpCapabilities: { http: false, sse: false },
      },
      authMethods: [],
      agentInfo: { name: "LLeMbas CLI", version: VERSION },
      _meta: {
        lembas: {
          protocol: this.protocol,
          ...(notice ? { notice } : {}),
          ...(minClient ? { min_client: minClient } : {}),
          harness_spec: HARNESS_VERSION,
          limits: this.limits ? { roots: this.limits.roots, max_mode: this.limits.maxMode, scheduled: this.limits.scheduled === true, files_that_run_code: this.limits.filesThatRunCode === true } : null,
          // The login's connection: a `model` event's ref `<connection>/<name>` is the
          // instance's own model `<name>`; any other ref is one only this device has.
          connection: this.instanceConnection ?? null,
          // "terminal" and "shell" (a terminal says its shell and whether its prompts
          // are marked) only where remote.terminal allows a terminal at all.
          // "fs" (the device's files) on the link only: an editor on stdio has the disk itself.
          capabilities: [...CAPABILITIES, ...(this.limits ? ["fs"] : []), ...(this.limits?.terminal ? ["terminal", "shell"] : [])],
        },
      },
    }
  }

  /** Why a remote session may not be opened in `dir`, or undefined when it may. */
  refusal(dir: string): string | undefined {
    return refusalFor(this.limits, dir)
  }

  /** `_lembas/directories`: what the web UI offers when a chat is pointed at this device.
   *  Without a path: the places — the remote roots and every trusted directory inside them. With one:
   *  its subdirectories (`list: false`: the directory alone). Each says whether a session may be opened there, by the same rule
   *  session/new applies; the device still decides when the session is asked for. */
  private directories(p: any) {
    const L = this.limits
    if (!L) throw new RpcError(INVALID_PARAMS, "directories are offered on the LLeMbas link only")
    // Spec 3.9.0 (capability directory_model): the model last used in exactly that directory, where
    // a session could be opened in it. As remembered — the client checks the person still has it.
    const modelOf = lastModels()
    const describe = (dir: string) => {
      const why = this.refusal(dir)
      const model = why ? undefined : modelOf(dir)
      return { path: dir, name: basename(dir) || dir, accepted: !why, ...(why ? { reason: why } : {}), ...(model ? { model } : {}) }
    }
    const wanted = typeof p?.path === "string" ? p.path.trim() : ""
    if (!wanted) {
      const roots = L.roots.map((r) => resolve(expandHome(r)))
      const places = [...new Set([...roots, ...trustedRoots().filter((t) => underRoots(t, L.roots))])].filter((d) => existsSync(d) && statSync(d).isDirectory())
      return { path: "", places: places.sort().map(describe) }
    }
    if (!isAbsolute(expandHome(wanted))) throw new RpcError(INVALID_PARAMS, "an absolute path, please")
    const dir = resolve(expandHome(wanted))
    if (!underRoots(dir, L.roots)) throw new RpcError(INVALID_PARAMS, `${dir} is outside the directories this device accepts remote work in (remote.roots)`)
    if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new RpcError(INVALID_PARAMS, `${dir} is not a directory on this machine`)
    const up = dirname(dir)
    const parent = up !== dir && underRoots(up, L.roots) ? up : ""
    // `list: false`: the directory alone, nothing listed — how a client asks for its model.
    if (p?.list === false) return { ...describe(dir), parent }
    let entries: ReturnType<typeof describe>[] = []
    let error: string | undefined
    try {
      entries = readdirSync(dir, { withFileTypes: true })
        // Hidden directories and node_modules are left out of the list; a path typed by hand still works.
        .filter((d) => d.isDirectory() && !d.name.startsWith(".") && d.name !== "node_modules")
        .map((d) => d.name)
        .sort((a, b) => a.localeCompare(b))
        .slice(0, 300)
        .map((name) => describe(resolve(dir, name)))
    } catch (e) {
      error = (e as Error).message
    }
    return { ...describe(dir), parent, entries, ...(error ? { error } : {}) }
  }

  private newSession(p: any) {
    const cwd = typeof p?.cwd === "string" ? expandHome(p.cwd) : ""
    if (!cwd || !isAbsolute(cwd)) throw new RpcError(INVALID_PARAMS, "cwd must be an absolute path")
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new RpcError(INVALID_PARAMS, `${cwd} is not a directory on this machine`)
    // Spec 3.5.0: a scheduled session is judged first — off is the same fixed refusal whatever else.
    const scheduled = this.judgeScheduled(p?._meta?.lembas?.scheduled)
    const refused = this.refusal(cwd)
    if (refused) throw new RpcError(INVALID_PARAMS, refused, scheduled ? { reason: "folder" } : undefined)
    const L = this.limits
    const wanted = asMode(p?._meta?.mode) ?? undefined
    // A scheduled session runs in the schedule's mode, never `_meta.mode`.
    const mode = scheduled ? scheduled.mode : L ? clampMode(wanted ?? L.maxMode, L.maxMode) : wanted
    const session: Session = { id: "", cwd, prompting: false, app: undefined as unknown as App, turns: new TurnLog(), ...(scheduled ? { scheduled, opened: scheduled } : {}) }
    // No model-made title: the client names its own conversations (LLeMbas has its chat's), and a
    // title request would be a second call the account pays for, for nothing.
    // The chat's model and effort: `lembas_model` is the instance's own name for it, the
    // one its /v1 serves; `model` a ref of this machine's, for an editor that knows them. A session
    // the client opens on its model runs on that model and no other (spec 3.0.0): one this device
    // cannot speak to is refused, never answered on a model of the device's own.
    const served = p?._meta?.lembas_model
    const model = served !== undefined ? this.chatModel(served) : typeof p?._meta?.model === "string" ? p._meta.model : undefined
    const effort = effortOf(p?._meta?.effort)
    try {
      // A schedule's session uses the directory's model and never becomes it (spec 3.9.0).
      session.app = createApp({ cwd, mode, asker: this.asker(session), modelTitles: false, model, ...(effort !== undefined ? { effort } : {}), kind: scheduled ? "scheduled" : this.isLink ? "link" : "stdio", ...(scheduled ? { automated: true as const } : {}) })
    } catch (e) {
      // Scheduled work never runs on an interactive-only model (interactive.md §2): the sentence, and why.
      throw new RpcError(INVALID_PARAMS, (e as Error).message, e instanceof InteractiveOnlyError ? { reason: INTERACTIVE_REASON } : undefined)
    }
    if (served !== undefined) {
      const why = this.notServed(session.app, model!)
      if (why) {
        session.app.discardIfEmpty()
        void session.app.close()
        throw new RpcError(INVALID_PARAMS, why)
      }
    }
    // The store's id: the same session the terminals here list and can open.
    const id = session.app.engine.sessionId ?? crypto.randomUUID()
    session.id = id
    session.turns = turnLog(id)
    if (this.isLink) markRemote(session.app.store, id)
    if (scheduled) {
      try {
        // How it was opened, kept with the session: opened from the store again — after a restart
        // of the service — it is still a schedule's, with the tools it was opened with.
        session.app.store?.setMeta(id, SCHEDULED_META, scheduled)
      } catch {}
      // …and the model it is on, kept from here on.
      session.app.forgetful()
    }
    // The client's chat on a server link: its memory calls land in that chat's data group (acp.md *Memory*).
    // Local `serve --stdio` editor sessions have no server Chat row, so leave scope unset (account default).
    if (this.isLink) session.app.setScope(id)
    this.takeContext(session, p)
    this.sessions.set(id, session)
    this.adopt(session)
    // After the answer that names the session, so the client knows whose commands they are
    // (and whose plan, where the session has one).
    setTimeout(() => {
      this.sendCommands(session, true)
      this.sendPlan(session)
      if (this.editorClient) this.completionCtx.warm(cwd)
    }, 0)
    return {
      sessionId: id,
      modes: { currentModeId: session.app.engine.mode, availableModes: this.modes().map((m) => ({ id: m, name: m })) },
      // `instance` (spec 3.0.0): the model is one this link's instance serves, as the model event says.
      _meta: { lembas: { model: session.app.engine.model.ref, mode: session.app.engine.mode, effort: session.app.engine.effort, instance: this.isInstance(session.app.engine.model.connectionName) } },
    }
  }

  /** The ref of the model the instance names (`lembas_model`), or the reason it cannot be run here:
   *  thrown as -32602 (harness/acp.md, *The chat's model, full stop*). */
  private chatModel(served: unknown): string {
    if (typeof served !== "string" || !served.trim()) throw new RpcError(INVALID_PARAMS, "lembas_model must be the instance's name of a model")
    const ref = this.refFor(served)
    if (!ref) throw new RpcError(INVALID_PARAMS, `${served.trim()} is the instance's model, and this device is not linked to an instance: it cannot run it`)
    return ref
  }

  /** Why the instance's model cannot run in `app`, or undefined when it can: the device is not
   *  logged in to this link's instance, or that instance does not serve the model to it. */
  private notServed(app: App, ref: string): string | undefined {
    const name = this.instanceConnection!
    const conn = app.loaded.connections[name]
    const served = ref.slice(name.length + 1)
    if (!conn) return `this device is not logged in to ${name}, the instance this link is to, so it cannot run its model ${served} (lembas login there)`
    const m = app.engine.model
    if (m.connectionName !== name) return `${served} is not a model of ${name} on this device`
    if (Object.keys(conn.models).length && !conn.models[m.id]) return `${conn.webui?.name ?? name} does not serve ${served} to this device (it serves: ${Object.keys(conn.models).slice(0, 12).join(", ")})`
    return undefined
  }

  /** Whether a model spoken to through `connection` is this link's instance's. */
  isInstance(connection: string | undefined): boolean {
    return Boolean(connection && this.instanceConnection && connection === this.instanceConnection)
  }

  /** A model the instance names, as a ref on its connection here (`<login>/<served>`, which resolves
   *  to the served id, provider/refs.ts); undefined when this link has no instance. */
  private refFor(served: unknown): string | undefined {
    if (typeof served !== "string" || !served.trim() || !this.instanceConnection) return undefined
    return `${this.instanceConnection}/${served.trim()}`
  }

  /** `_lembas/configure`: the chat's model or effort changed on the instance between two
   *  prompts. The model first, since switching sets the new model's default effort. */
  private configure(p: any) {
    const t = this.terminalFor(p)
    if (t) return t.client.request("hub/configure", { sessionId: t.sessionId, model: this.refFor(p?.model), effort: p?.effort }, 30_000)
    const s = this.get(p)
    if (p?.model !== undefined) {
      if (this.isLink) {
        const ref = this.chatModel(p.model)
        if (s.app.canonicalRef(ref) !== s.app.engine.model.ref) {
          const conn = s.app.loaded.connections[this.instanceConnection!]
          const id = s.app.canonicalRef(ref)
          if (!conn) throw new RpcError(INVALID_PARAMS, `this device is not logged in to ${this.instanceConnection}, so it cannot run ${p.model}`)
          if (Object.keys(conn.models).length && !conn.models[id]) throw new RpcError(INVALID_PARAMS, `${conn.webui?.name ?? this.instanceConnection} does not serve ${p.model} to this device`)
          // The person's change is the directory's model from now (spec 3.9.0) — a schedule's session
          // apart, which the app was told never to remember.
          s.app.chooseModel(ref)
        }
      } else {
        // Local stdio editor client: resolve against the device's own signed-in models.
        const raw = typeof p.model === "string" ? p.model.trim() : ""
        if (!raw) throw new RpcError(INVALID_PARAMS, "model must be a non-empty string")
        try {
          if (s.app.canonicalRef(raw) !== s.app.engine.model.ref) s.app.chooseModel(raw)
        } catch (e) {
          throw new RpcError(INVALID_PARAMS, (e as Error).message)
        }
      }
    }
    const effort = effortOf(p?.effort)
    // A level the model does not offer is read as its start level; the answer says the one used.
    if (effort !== undefined) s.app.engine.effort = readLevel(s.app.engine.model, effort)
    // Spec 3.4.0: the chat's Subagents setting, changed between turns.
    if (p?.agents) this.takeAgents(s, { agents: p.agents })
    return { model: s.app.engine.model.ref, effort: s.app.engine.effort }
  }

  private modes(): Mode[] {
    const max = this.limits?.maxMode
    return max ? MODES.filter((m) => MODE_RANK[m] >= MODE_RANK[max]) : [...MODES]
  }

  private get(p: any): Session {
    const id = String(p?.sessionId ?? "")
    const held = this.sessions.get(id)
    // The limits as they are at this moment, for a session already open as for a new one
    // (acp.md, *The device's limits*): `load` judges one it opens, this one that is open.
    if (held) this.fit(held)
    const s = held ?? this.load(id)
    if (!s) throw new RpcError(INVALID_PARAMS, "no such session")
    return s
  }

  /** Judge an open session by the limits as they are now. One that no longer fits — remote work
   *  turned off, its directory taken out of the roots, its project's trust withdrawn — is refused
   *  in the words a new session there would be, and what it was doing is stopped: its turn, what
   *  waits behind it, its background jobs. One that fits runs no looser than `max_mode`. */
  private fit(s: Session): void {
    const now = openUnder(this.limits, { cwd: s.cwd, mode: s.app.engine.mode, method: "" })
    if ("refused" in now) {
      this.halt(s)
      throw new RpcError(INVALID_PARAMS, now.refused)
    }
    s.app.engine.mode = now.mode
  }

  /** Stop everything a session is doing, quietly: the person turned it off at the device. */
  private halt(s: Session): void {
    try {
      for (const take of [...(s.waiting?.values() ?? [])]) take()
      s.app.cancel()
      s.app.stopSubagents?.()
      s.app.registry.stopAll(s.id, true)
    } catch {}
  }

  /** The limits changed (the link looks every few seconds, link.ts): applied now to what is open,
   *  without waiting for a request — turns stopped, modes lowered, terminals closed. Returns how
   *  many sessions and terminals were stopped. */
  enforce(): number {
    const L = this.limits
    if (!L) return 0
    let n = 0
    for (const s of this.sessions.values()) {
      if (refusalFor(L, s.cwd)) {
        if (occupied(s)) n++
        this.halt(s)
      } else s.app.engine.mode = clampMode(s.app.engine.mode, L.maxMode)
    }
    for (const [id, t] of [...this.terminals]) {
      if (L.terminal && !refusalFor(L, t.cwd)) continue
      n++
      this.terminalClose(id)
      this.peer.notify("_lembas/terminal/exit", { terminalId: id, code: null, reason: TERMINAL_OFF })
    }
    return n
  }

  /** A session this machine has in its store but not in memory: after a restart of either
   *  side, or one a terminal had open and let go of. Opened under the same rules as a new one. */
  private load(id: string): Session | undefined {
    if (!id || !this.lembas) return undefined
    let row: ReturnType<Store["session"]>
    try {
      row = (this.store ??= new Store()).session(id)
    } catch {
      return undefined
    }
    if (!row || !existsSync(row.root)) return undefined
    // Where it was started, not its project's root: judged by the rule a new session there
    // was, so one started in a trusted subdirectory of an untrusted project opens again.
    const dir = this.workdirOf(row)
    const refused = this.refusal(dir)
    if (refused) throw new RpcError(INVALID_PARAMS, refused)
    const L = this.limits
    const session: Session = { id, cwd: dir, prompting: false, app: undefined as unknown as App, turns: turnLog(id) }
    // `resume` reads what kind of session it is: a schedule's comes back as one, on its own model.
    session.app = createApp({ cwd: dir, ...(L ? { mode: L.maxMode } : {}), asker: this.asker(session), modelTitles: false, resuming: id, kind: this.isLink ? "link" : "stdio" })
    session.app.resume(id)
    if (this.isLink) markRemote(session.app.store, id)
    // A schedule's session stays one: nothing in it becomes its directory's model, and its list
    // of tools is the one it was opened with — report_write for a schedule that notifies
    // (reports.md §2). `opened` used to live in memory only, so a continuing schedule's next run
    // after a restart of the service was not offered the tool its prompt told it to call.
    try {
      const kept = session.app.store?.meta<ScheduledTurn | true>(id, SCHEDULED_META)
      if (kept && typeof kept === "object") session.opened = kept
    } catch {}
    if (this.isLink) session.app.setScope(id)
    if (L) session.app.engine.mode = clampMode(session.app.engine.mode, L.maxMode)
    this.sessions.set(id, session)
    this.adopt(session)
    setTimeout(() => (this.sendCommands(session, true), this.sendPlan(session)), 0)
    return session
  }

  /** The client's context for the session (`_meta.lembas` of session/new or session/prompt),
   *  the newer replacing the older. */
  private takeContext(s: Session, p: any) {
    const ctx = contextOf(p?._meta)
    if (ctx) s.app.setContext(ctx, this.instanceConnection)
    this.takeAgents(s, p?._meta?.lembas)
  }

  /** Spec 3.4.0 (capability agents): the chat's Subagents setting, sent with every turn by the
   *  instance — absent (an older one, an editor on serve --stdio): the device's own, as before.
   *  `said`: the person's earlier words in the chat. */
  private takeAgents(s: Session, m: any) {
    if (!this.lembas) return
    const team = s.app.team.team
    const a = m?.agents
    if (Number.isInteger(a?.min) && Number.isInteger(a?.max) && a.min >= 1 && a.max >= 1) team.setSetting(Math.min(a.min, a.max), a.max)
    if (m?.subagents === false) team.subagents = false
    if (Array.isArray(m?.said) && !s.app.engine.saidBefore.length) s.app.engine.saidBefore = m.said.filter((x: unknown): x is string => typeof x === "string")
  }

  /** The session's plan, as a `plan` update — after session/new and after opening from the
   *  store, when it has one (a change is forwarded as it happens). */
  private sendPlan(s: Session) {
    if (!this.ready || this.peer.isClosed || s.agent !== this) return
    const plan = s.app.engine.plan
    if (plan) this.update(s, planUpdate(plan))
  }

  /** This link passes the session's events on, and asks its approvals. */
  private adopt(s: Session) {
    s.off?.()
    s.agent = this
    this.equipShow(s)
    s.off = s.app.bus.on((e) => {
      const own = ownTurn(s, e)
      if (s.agent !== this) return
      this.forward(s, e, own)
      // A turn can change the set (skill_manage made a skill, a command file was written).
      if (e.type === "task" && e.state === "end") this.sendCommands(s)
    })
  }

  /** The show tool's display, for a session this link holds: the client's viewer, reached with
   *  `_lembas/show`, where the client said it shows files; otherwise none, and show is not offered. */
  private equipShow(s: Session) {
    const ctx = s.app.engine.o.toolCtx
    this.equipReport(s)
    this.equipEditor(s)
    // Nobody is looking at a scheduled run (spec 3.5.0): show is not offered there.
    if (!this.shows || s.scheduled) return void (delete ctx.show, delete ctx.showsMedia)
    ctx.showsMedia = this.media
    ctx.show = async (req, callId) => {
      if (s.agent !== this || this.peer.isClosed) return { shown: false, reason: "the client is not connected" }
      const answer = (r: { shown?: unknown; reason?: unknown } | undefined) =>
        r?.shown === true ? ({ shown: true } as const) : ({ shown: false, reason: typeof r?.reason === "string" && r.reason ? r.reason : "the client did not show it" } as const)
      if (!("file" in req)) return answer(await this.peer.request("_lembas/show", { sessionId: s.id, toolCallId: callId ?? "", ...req }, 30_000))
      return answer(await this.showMedia(s, req, callId))
    }
  }

  /** A file that is not text (spec 3.11.0, capability `media`): the client is told what it is and
   *  given a handle to fetch it by, good while this request is open and for that one file as it
   *  is now. On `serve --stdio` the client is on this machine, and is told where the file is too. */
  private async showMedia(s: Session, req: Extract<ShowRequest, { file: string }>, callId?: string) {
    const { file, ...said } = req
    const fd = openSync(file, "r")
    const st = fstatSync(fd)
    const handle = `h_${crypto.randomUUID()}`
    this.handles.set(handle, { fd, size: st.size, mtimeMs: st.mtimeMs })
    try {
      const hash = await hashFd(fd)
      return (await this.peer.request(
        "_lembas/show",
        { sessionId: s.id, toolCallId: callId ?? "", ...said, size: st.size, hash, handle, ...(this.limits ? {} : { uri: `file://${file.split("/").map(encodeURIComponent).join("/")}` }) },
        LOOP.files.show.media_wait_seconds * 1000,
      )) as { shown?: unknown; reason?: unknown } | undefined
    } finally {
      if (this.handles.delete(handle)) closeSync(fd)
    }
  }

  /** `_lembas/show/read`: a part of a file the show tool handed over — that file and no other,
   *  only while its `_lembas/show` is unanswered, and only as it was when the tool ran. */
  private showRead(p: any) {
    const h = this.handles.get(String(p?.handle ?? ""))
    if (!h) throw new RpcError(INVALID_PARAMS, "that file is not being handed over any more — a handle is good until its _lembas/show is answered", { reason: "invalid" })
    const st = fstatSync(h.fd)
    if (st.size !== h.size || st.mtimeMs !== h.mtimeMs) throw new RpcError(INVALID_PARAMS, "the file changed on this computer while it was being fetched", { reason: "changed" })
    const max = LOOP.files.chunk_max_bytes
    const offset = Number.isInteger(p?.offset) && p.offset > 0 ? (p.offset as number) : 0
    const length = Math.min(max, Number.isInteger(p?.length) && p.length >= 0 ? (p.length as number) : max)
    const buf = Buffer.alloc(Math.max(0, Math.min(length, h.size - offset)))
    const n = buf.length ? readSync(h.fd, buf, 0, buf.length, offset) : 0
    return { data: buf.subarray(0, n).toString("base64"), offset, eof: offset + n >= h.size }
  }

  /** The client's editor for the file tools of a session it opened (acp.md *Unsaved text*): where
   *  it offers ACP's fs/read_text_file and fs/write_text_file, a tool starts from its buffer and
   *  writes through it. Whatever goes wrong there — an error, no answer in time — the tool uses
   *  the disk, as before. The call was judged before the tool ran: nothing is asked of the client
   *  that the tool would not have opened itself. */
  private equipEditor(s: Session) {
    const ctx = s.app.engine.o.toolCtx
    // An editor is told what each edit changed (acp.md *Edits as diffs*): the file tools note it
    // here by call. Kept for no other client — the texts of every edit are not carried for nothing.
    if (this.editorClient) ctx.changed ??= new Map()
    else delete ctx.changed
    if (!this.clientFs.read && !this.clientFs.write) return void (delete ctx.editor, delete ctx.editorSeen)
    const wait = LOOP.editor.buffers.timeout_seconds * 1000
    const live = () => s.agent === this && !this.peer.isClosed
    ctx.editorSeen ??= new Map()
    ctx.editor = {
      ...(this.clientFs.read
        ? {
            read: async (abs: string) => {
              if (!live()) return undefined
              const r = (await this.peer.request("fs/read_text_file", { sessionId: s.id, path: abs }, wait).catch(() => undefined)) as { content?: unknown } | undefined
              return typeof r?.content === "string" ? r.content : undefined
            },
          }
        : {}),
      ...(this.clientFs.write
        ? {
            write: async (abs: string, content: string) => {
              if (!live()) return false
              // Taken, refused (the client answered with an error), or unknown: no answer came —
              // the client may still apply it, so the disk is not written as well.
              return this.peer.request("fs/write_text_file", { sessionId: s.id, path: abs, content }, wait).then(
                () => true as const,
                (e) => (e instanceof RpcError && !e.noAnswer ? false : ("unknown" as const)),
              )
            },
          }
        : {}),
    }
  }

  /** `_lembas/complete`: autocomplete. One HTTP request to the server with the login this agent
   *  holds; when a session or workspace `cwd` is given, gathers only the related context needed
   *  for the cursor's current situation in a stable session order so KV-cache prefill hits stay
   *  warm across keystrokes. A newer request stops the older, which is answered as cancelled. */
  private async complete(p: any) {
    const body = completeBody(p)
    const root = this.completionRoot(p)
    const open = Array.isArray(p?.open)
      ? p.open
          .filter((x: any) => x && typeof x.path === "string" && typeof x.text === "string")
          .slice(0, 12)
          .map((x: any) => ({ path: x.path, text: x.text }))
      : undefined
    let gathered = body.context ?? []
    try {
      gathered = this.completionCtx.gather({
        root,
        path: body.path,
        language: body.language,
        prefix: body.prefix,
        suffix: body.suffix,
        open,
        clientContext: body.context,
      })
    } catch {}
    if (gathered.length) body.context = gathered
    const login = loginOrRefuse((this.login ??= currentLogin()))
    this.completion?.abort.abort()
    const id = requestId(p?.id)
    const mine = { ...(id ? { id } : {}), abort: new AbortController() }
    this.completion = mine
    try {
      return await completeOnServer(login, body, mine.abort.signal)
    } catch (e) {
      if (mine.abort.signal.aborted) return CANCELLED
      // A sign-in the server no longer takes: read again next time, it may have been made anew.
      if (e instanceof RpcError && (e.data as { reason?: string } | undefined)?.reason === "not_logged_in") this.login = undefined
      throw e
    } finally {
      if (this.completion === mine) this.completion = undefined
    }
  }

  private completionRoot(p: any): string | undefined {
    const sid = typeof p?.sessionId === "string" ? p.sessionId : ""
    if (sid) {
      const held = this.sessions.get(sid)
      if (held) return held.cwd
    }
    const raw = typeof p?.cwd === "string" ? p.cwd.trim() : ""
    if (raw && isAbsolute(expandHome(raw))) {
      const dir = resolve(expandHome(raw))
      if (existsSync(dir) && statSync(dir).isDirectory() && !this.refusal(dir)) return dir
    }
    return undefined
  }

  /** `_lembas/complete/warm`: pre-warm the workspace FileIndex and direct imports for a file so
   *  the first completion request is already prefilled. */
  private completeWarm(p: any) {
    try {
      const root = this.completionRoot(p)
      if (!root) return
      const path = typeof p?.path === "string" ? p.path : undefined
      const text = typeof p?.text === "string" ? p.text : undefined
      this.completionCtx.warm(root, path, text)
    } catch {}
  }

  /** `_lembas/sessions/list`: list recent sessions for a project directory (for IDE resume). */
  private listSessions(p: any) {
    const raw = typeof p?.cwd === "string" ? p.cwd.trim() : ""
    let root: string | undefined
    if (raw && isAbsolute(expandHome(raw))) {
      const dir = resolve(expandHome(raw))
      const refused = this.refusal(dir)
      if (refused) throw new RpcError(INVALID_PARAMS, refused)
      root = findProject(dir).root
    }
    // On the link the list is of one directory the device accepts, never of the whole machine.
    if (this.limits && root === undefined) throw new RpcError(INVALID_PARAMS, "a directory is required: _lembas/sessions/list lists the sessions of one project (cwd)")
    const limit = Math.max(1, Math.min(50, Number(p?.limit) || 25))
    const rows = (this.store ??= new Store()).sessions(limit, root, true)
    return {
      sessions: rows.map((r) => ({
        id: r.id,
        title: r.title || "Untitled session",
        root: r.root,
        model: r.model,
        updated: r.updated,
        created: r.created,
      })),
    }
  }

  /** `_lembas/sessions/resume`: load an existing session from the store into memory and return
   *  its state + history turns so an editor can pick up where it left off. */
  private resumeSession(p: any) {
    const id = String(p?.sessionId ?? "").trim()
    if (!id) throw new RpcError(INVALID_PARAMS, "sessionId is required")
    const s = this.sessions.get(id) ?? this.load(id)
    if (!s) throw new RpcError(INVALID_PARAMS, "no such session")
    const store = (this.store ??= new Store())
    const row = store.session(id)
    const turns = row ? historyTurns(store.messages(id), s.cwd) : []
    return {
      sessionId: s.id,
      title: row?.title || "",
      cwd: s.cwd,
      modes: { currentModeId: s.app.engine.mode, availableModes: this.modes().map((m) => ({ id: m, name: m })) },
      _meta: { lembas: { model: s.app.engine.model.ref, mode: s.app.engine.mode, effort: s.app.engine.effort, instance: this.isInstance(s.app.engine.model.connectionName) } },
      turns,
    }
  }

  private completeCancel(p: any) {
    const id = requestId(p?.id)
    const running = this.completion
    if (id && running && running.id === id) running.abort.abort()
  }

  /** `_lembas/editor/settings`: the person's two model settings on the server — read, or with
   *  `set` written first. */
  private async editorSettings(p: any) {
    const set = settingsToSet(p)
    const settings = await editorSettings(loginOrRefuse(currentLogin()), set)
    if (!settings) throw new RpcError(INVALID_PARAMS, "the LLeMbas server this computer is logged in to has no editor settings yet (it needs a newer LLeMbas server)", { reason: "unsupported" })
    return settings
  }

  /** `_lembas/edit`: the rewrite of a selection — one model request with no tools, on the main
   *  model; nothing is read from the disk and nothing written. The client shows the result as a
   *  diff. Not a turn of any session. */
  private async edit(p: any) {
    const params = rewriteParams(p)
    const id = requestId(p?.id)
    if (this.rewrites.size >= LOOP.editor.rewrite.concurrent_max)
      throw new RpcError(INVALID_PARAMS, `${LOOP.editor.rewrite.concurrent_max} rewrites are already being written — wait for one, or cancel it`, { reason: "busy" })
    // Tracked from here — before the model is even known — so a cancel that comes while it is
    // being found, and the client going away, both reach it; with an id or without.
    const abort = new AbortController()
    this.rewrites.add(abort)
    if (id) this.rewriteIds.get(id)?.abort(), this.rewriteIds.set(id, abort)
    try {
      return await this.rewrite(p, params, id, abort)
    } catch (e) {
      if (abort.signal.aborted) return CANCELLED
      throw e
    } finally {
      this.rewrites.delete(abort)
      if (id && this.rewriteIds.get(id) === abort) this.rewriteIds.delete(id)
    }
  }

  private async rewrite(p: any, params: ReturnType<typeof rewriteParams>, id: string | undefined, abort: AbortController) {
    const asked = typeof p?.model === "string" && p.model.trim() ? p.model.trim() : undefined
    const sessionId = typeof p?.sessionId === "string" ? p.sessionId : ""
    const s = sessionId ? this.sessions.get(sessionId) : undefined
    if (sessionId && !s) throw new RpcError(INVALID_PARAMS, "no such session", { reason: "invalid" })
    let model: ResolvedModel
    let client: ReturnType<typeof clientFor>
    try {
      let loaded = s?.app.loaded
      let start: string | undefined
      if (!loaded) {
        // No session: as a new one in `cwd` would start (acp.md, *How a session of the device's own starts*).
        let cwd: string | undefined
        if (typeof p?.cwd === "string" && p.cwd.trim()) {
          cwd = resolve(expandHome(p.cwd.trim()))
          if (!isAbsolute(expandHome(p.cwd.trim())) || !existsSync(cwd) || !statSync(cwd).isDirectory()) throw new RpcError(INVALID_PARAMS, `${p.cwd} is not a directory on this machine`, { reason: "invalid" })
          const refused = this.refusal(cwd)
          if (refused) throw new RpcError(INVALID_PARAMS, refused, { reason: "outside" })
        }
        const project = cwd ? findProject(cwd) : undefined
        const trusted = project ? trustOf(project.root) === "trusted" : false
        loaded = loadConfig(project ? { projectConfigDir: project.dir, trusted } : {})
        const projectModel = project && trusted && typeof readRaw(join(project.dir, "config.yaml")).model === "string" ? loaded.config.model : undefined
        start = startModel({ project: projectModel, directory: cwd && !projectModel ? lastModel(cwd) : undefined, global: projectModel ? undefined : loaded.config.model, served: loaded.refs.map((r) => r.ref) }).model
      }
      // The person's main model, as the server keeps it — asked only when nothing nearer decides.
      const login = asked || s ? undefined : currentLogin()
      const main = login ? await editorSettings(login).then((x) => x?.main.model, () => undefined) : undefined
      const chosen = rewriteModel({ asked, session: s?.app.engine.model.ref, main, served: loaded.refs.map((r) => r.ref), start })
      model = resolveModel(loaded, chosen.model)
      client = clientFor(model)
    } catch (e) {
      if (e instanceof ModelError) throw new RpcError(INVALID_PARAMS, e.message, { reason: "not_logged_in" })
      throw e
    }
    // Cancelled while the model was being found: nothing is sent to it.
    if (abort.signal.aborted) return CANCELLED
    try {
      const text = await runRewrite({
        client,
        params,
        // A session's rewrite thinks as the session does; without one, as the model does by itself.
        effort: s && s.app.engine.model.ref === model.ref ? s.app.engine.effort : null,
        signal: abort.signal,
        ...(id ? { onDelta: (delta: string) => this.peer.notify("_lembas/edit/delta", { id, delta }) } : {}),
      })
      return { text, model: model.ref }
    } catch (e) {
      if (abort.signal.aborted) return CANCELLED
      if (e instanceof ProviderError) throw new RpcError(-32603, e.message)
      throw e
    }
  }

  /** report_write for a session a schedule opened for its run (harness reports.md §2, §6): in the
   *  list when the server said the schedule notifies; the report is kept on the session — the
   *  last one written is the run's — and goes back with the turn's answer. A turn of the session
   *  that is not the schedule's (the person writing into it) finds the tool unavailable. */
  private equipReport(s: Session) {
    const ctx = s.app.engine.o.toolCtx
    if (ctx.report || !s.opened?.notify || s.opened.notify === "never") return
    let calls = 0
    let run = ""
    ctx.report = {
      active: () => s.scheduled !== undefined && s.prompting,
      file: (report) => {
        const id = s.scheduled?.runId ?? ""
        if (id !== run) (calls = 0), (run = id)
        s.report = report
        return ++calls
      },
    }
  }

  /** `available_commands_update`: the session's command set, when it changed (or always). */
  private sendCommands(s: Session, always = false) {
    if (!this.ready || this.peer.isClosed || s.agent !== this) return
    let list: CommandInfo[]
    try {
      list = commandSet(sourcesOf(s.app))
    } catch {
      return
    }
    const key = JSON.stringify(list)
    if (!always && key === s.commands) return
    s.commands = key
    this.update(s, { sessionUpdate: "available_commands_update", availableCommands: list })
  }

  /** A terminal's command set, passed on by the hub. */
  commandsShared(sessionId: string, list: CommandInfo[]) {
    if (!this.ready) return
    this.update({ id: sessionId } as Session, { sessionUpdate: "available_commands_update", availableCommands: list })
  }

  /** `_lembas/commands`: the command set for a composer that has a directory, or a
   *  session, and nothing sent yet. */
  private commands(p: any) {
    const t = this.terminalFor(p)
    if (t?.commands) return { commands: t.commands }
    const id = typeof p?.sessionId === "string" ? p.sessionId : ""
    const held = id ? this.sessions.get(id) : undefined
    if (held) return { commands: commandSet(sourcesOf(held.app)) }
    const dir = id ? (t?.workdir ?? this.rootOf(id)) : this.directoryOf(p)
    const project = findProject(dir)
    const trusted = trustOf(project.root) === "trusted"
    const config = loadConfig({ projectConfigDir: project.dir, trusted }).config
    const projectDir = trusted && existsSync(project.dir) ? project.dir : undefined
    return { commands: commandSet({ projectDir, skills: () => loadSkills({ projectDir, external: config.skills?.external_dirs, disabled: config.skills?.disabled }) }) }
  }

  /** `cwd` from a request: absolute, a directory here, and one a session could be opened in. */
  private directoryOf(p: any): string {
    const cwd = typeof p?.cwd === "string" ? expandHome(p.cwd.trim()) : ""
    if (!cwd || !isAbsolute(cwd)) throw new RpcError(INVALID_PARAMS, "a sessionId, or a cwd that is an absolute path")
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new RpcError(INVALID_PARAMS, `${cwd} is not a directory on this machine`)
    const refused = this.refusal(cwd)
    if (refused) throw new RpcError(INVALID_PARAMS, refused)
    return resolve(cwd)
  }

  /** Where a session works: held here, a terminal's, or one in the store (under the same rules). */
  private rootOf(id: string): string {
    const held = this.sessions.get(id)
    if (held) return held.app.engine.o.toolCtx.cwd
    const shared = this.hub?.shared.get(id)
    if (shared) return shared.workdir
    const row = (this.store ??= new Store()).session(id)
    if (!row) throw new RpcError(INVALID_PARAMS, "no such session")
    const dir = this.workdirOf(row)
    const refused = this.refusal(dir)
    if (refused) throw new RpcError(INVALID_PARAMS, refused)
    return dir
  }

  /** The directory a stored session works in: the one it was started in (CWD_META), while
   *  that still exists, is inside the session's project and inside the remote roots; otherwise its
   *  project's root. Not always the root: a session started in a subdirectory would come back at
   *  the root, and its @path mentions and its terminal's directory with it. */
  workdirOf(row: { id: string; root: string }): string {
    let cwd: unknown
    try {
      cwd = (this.store ??= new Store()).meta<string>(row.id, CWD_META)
    } catch {}
    if (typeof cwd !== "string" || !isAbsolute(cwd)) return row.root
    try {
      if (!statSync(cwd).isDirectory()) return row.root
    } catch {
      return row.root
    }
    if (!underRoots(cwd, [row.root])) return row.root
    if (this.limits && !underRoots(cwd, this.limits.roots)) return row.root
    return cwd
  }

  private indexes = new Map<string, FileIndex>()
  private completionCtx = new CompletionContext((root) => this.indexFor(root))
  private indexFor(root: string): FileIndex {
    let i = this.indexes.get(root)
    if (!i) {
      i = new FileIndex(root)
      this.indexes.set(root, i)
    }
    return i
  }

  /** `_lembas/files/search`: what the TUI's @ picker finds for `query` — the same index,
   *  ranking and frecency, gitignored files left out. Paths are relative to `root`, the directory
   *  @path mentions in a prompt are read from. */
  private filesSearch(p: any) {
    const id = typeof p?.sessionId === "string" ? p.sessionId : ""
    const root = id ? this.rootOf(id) : this.directoryOf(p)
    const limit = Math.max(1, Math.min(50, Number(p?.limit) || 20))
    const query = typeof p?.query === "string" ? p.query : ""
    const found = this.indexFor(root).search(query, limit)
    return { root, files: found.map((f) => ({ path: f.replace(/\/$/, ""), kind: f.endsWith("/") ? "dir" : "file" })) }
  }
  private store?: Store

  notifyInstance(method: string, params: unknown) {
    this.peer.notify(method, params)
  }

  /** Whether the instance can be told about a session now: the link is up, initialized,
   *  and its client said it is LLeMbas. Before that a word sent is a word lost. */
  canNotify(): boolean {
    return this.ready && this.lembas && !this.peer.isClosed && this.limits !== undefined
  }

  /** A session deleted on this machine, to the instance; kept in the pending list
   *  (pending.ts) for the next link when it cannot be told now. */
  notifyDeleted(id: string) {
    if (this.canNotify()) this.notifyInstance("_lembas/session/deleted", { sessionId: id })
    else addPendingDeleted([id])
  }

  /** The deletes nobody could pass on while there was no link: sent once the link's client
   *  is known to be LLeMbas, then forgotten. Only on the LLeMbas link — `serve --stdio` speaks to an
   *  editor, which has no chats to delete and must not empty the list. */
  private flushDeleted() {
    if (!this.canNotify()) return
    const ids = pendingDeleted()
    for (const id of ids) this.notifyInstance("_lembas/session/deleted", { sessionId: id })
    clearPendingDeleted(ids)
  }

  /** An event of a session a terminal runs, passed on as if it ran here. */
  emitShared(sessionId: string, e: Event) {
    this.forward({ id: sessionId } as Session, e)
  }

  /** An approval of a session a terminal runs: the same card, answered by whoever comes first. */
  askInstance(params: unknown) {
    return this.peer.request("session/request_permission", params)
  }

  /** A question or a plan of a session a terminal runs — only to a client that said it is
   *  LLeMbas; any other has no such card, and the terminal's answers alone. */
  askInstanceCard(method: "_lembas/question" | "_lembas/plan", params: unknown) {
    if (!this.cards) return Promise.reject(new RpcError(INVALID_PARAMS, "the client shows no such card"))
    return this.peer.request(method, params).catch((e) => {
      // A client that said 2 and has no such method after all: no more cards on this link.
      if (e instanceof RpcError && e.code === METHOD_NOT_FOUND) this.clientProtocol = 1
      throw e
    })
  }

  /** `_lembas/session/history`: a session's turns, for the web UI to draw one it has not
   *  seen yet — a terminal's, shared after it began. */
  private history(p: any) {
    const id = String(p?.sessionId ?? "")
    const store = (this.store ??= new Store())
    const row = store.session(id)
    if (!row) throw new RpcError(INVALID_PARAMS, "no such session")
    const dir = this.hub?.shared.get(id)?.workdir ?? this.sessions.get(id)?.app.engine.o.toolCtx.cwd ?? this.workdirOf(row)
    const refused = this.hub?.shared.has(id) ? undefined : this.refusal(dir)
    if (refused) throw new RpcError(INVALID_PARAMS, refused)
    return { sessionId: id, title: row.title, root: row.root, turns: historyTurns(store.messages(id), dir) }
  }

  /** The terminal running a session, when one does. Its mode beyond the device's limit stops a
   *  prompt from the web UI unless the session was shared by name (/remote). */
  private terminalFor(p: any, anyway = false) {
    const s = this.hub?.shared.get(String(p?.sessionId ?? ""))
    if (!s || s.client.isClosed) return undefined
    // Shared by the device's limits, not by name: judged when it was shared (hub/share), and
    // again on every request, as they are now. Stopping, asking and deleting are never refused.
    if (!anyway && !s.explicit && this.limits) {
      const why = refusalFor(this.limits, s.cwd)
      if (why) throw new RpcError(INVALID_PARAMS, why)
    }
    return s
  }

  private async prompt(p: any): Promise<PromptResult> {
    const turnId = turnIdOf(p)
    const t = this.terminalFor(p)
    // A scheduled prompt is judged before anything else, and never becomes a person's turn: a
    // session open in a terminal runs what is typed there, on the terminal's model and under its
    // rules — so a schedule's run is refused while its session is open in one (acp.md, *Refused*).
    if (t && p?._meta?.lembas?.scheduled !== undefined && p._meta.lembas.scheduled !== null) {
      this.judgeScheduled(p._meta.lembas.scheduled)
      throw new RpcError(INVALID_PARAMS, SCHEDULED.texts.terminal, { reason: "terminal" })
    }
    if (t) {
      const L = this.limits
      if (L && !t.explicit && MODE_RANK[t.mode] < MODE_RANK[L.maxMode])
        throw new RpcError(INVALID_PARAMS, `this session runs in ${t.mode} in the terminal, beyond what remote work may use here (${L.maxMode}) — change its mode there, or share it by name with /remote`)
      // The blocks themselves: the terminal expands commands, @files and attachments as
      // its own keyboard would; `text` for a terminal of a build before that.
      const context = contextOf(p?._meta)
      return t.client.request("session/prompt", { sessionId: t.sessionId, text: promptText(p.prompt), prompt: p.prompt, turnId, ...(context ? { context, instance: this.instanceConnection } : {}) })
    }
    const s = this.get(p)
    // A turn id this session has taken already: not run again — the original's answer,
    // now or when it is done.
    if (s.turns.has(turnId)) return s.turns.run(turnId, () => Promise.reject(new Error("unreachable")))
    // An id this session knows as a steered message's: the same message, sent again as a prompt by
    // a client that could not tell what became of it. The model is not given it twice.
    const steered = s.app.engine.steerState(turnId)
    if (steered) return { stopReason: "end_turn", _meta: { lembas: { turnId, steered } } }
    // Spec 3.5.0: a scheduled turn is judged again (the setting may have been turned off since the
    // session was opened); a prompt without `scheduled` is the person's, in the run's agent chat.
    const scheduled = this.judgeScheduled(p?._meta?.lembas?.scheduled)
    this.takeContext(s, p)
    const prepared = preparePrompt(s.app, s.id, p.prompt, { roots: this.limits?.roots })
    // Spec 3.11.0 (capability editor): what the person is looking at, as the client says it — one
    // block after their text, an attachment of the message. Nothing is read because of it.
    const editor = prepared.kind === "run" ? editorBlock(p?._meta?.lembas?.editor, s.app.project.root) : undefined
    if (editor && prepared.kind === "run") prepared.extra.push(editor)
    // Working already: the prompt waits for the turn to end and runs next. It used to be
    // refused, and a web UI that had misjudged the session as idle lost its message to an error.
    const run = async (started: () => void): Promise<PromptResult> => {
      s.prompting = true
      // The turn that runs now says whether the session is a scheduled run's (it may wait behind another).
      // The turn that runs now is the schedule's, or the person's own in the run's chat: scheduled
      // work never uses an interactive-only model — refused before anything is sent to it, and
      // before anything about the session is changed.
      const interactiveOnly = s.app.setAutomated(scheduled !== undefined)
      if (interactiveOnly) {
        s.app.setAutomated(false)
        s.prompting = false
        delete s.scheduled
        throw new RpcError(INVALID_PARAMS, interactiveOnly, { reason: INTERACTIVE_REASON })
      }
      if (scheduled) (s.scheduled = scheduled), s.app.forgetful()
      else delete s.scheduled
      started()
      try {
        return await this.runPrepared(s, prepared, turnId)
      } catch (e) {
        // A command's own model that scheduled work may not use: the same refusal, with its reason.
        if (e instanceof InteractiveOnlyError) throw new RpcError(INVALID_PARAMS, e.message, { reason: INTERACTIVE_REASON })
        throw e
      } finally {
        s.prompting = false
        // What comes next is the person's until a prompt says otherwise.
        s.app.setAutomated(false)
      }
    }
    /** The queue's tail is this turn until it is over. */
    const chain = (next: Promise<PromptResult>): Promise<PromptResult> => {
      const tail = next.catch(() => {})
      s.queue = tail
      void tail.then(() => {
        if (s.queue === tail) s.queue = undefined
      })
      return next
    }
    return s.turns.run(turnId, (started) => {
      // Idle: it starts now, in this tick — a steer sent right after it must find the session working.
      if (!s.queue) return chain(run(started))
      // It waits its turn — and may be taken back while it does (`session/cancel` with its id):
      // answered as cancelled at once, and when its place in the queue comes nothing runs.
      let withdrawn = false
      let bail!: (r: PromptResult) => void
      const gone = new Promise<PromptResult>((r) => (bail = r))
      const cancelled: PromptResult = { stopReason: "cancelled", _meta: { lembas: { turnId, ...(scheduled ? { scheduled: runOutcome({ runId: scheduled.runId, reason: "cancelled", text: "" }) } : {}) } } }
      const waiting = (s.waiting ??= new Map())
      waiting.set(turnId, () => ((withdrawn = true), waiting.delete(turnId), bail(cancelled)))
      const turn = () => (waiting.delete(turnId), withdrawn ? Promise.resolve(cancelled) : run(started))
      const ran = chain(s.queue.then(turn, turn))
      ran.catch(() => {})
      return Promise.race([ran, gone])
    })
  }

  /** One prompt of a session held here, as the TUI would run it: a command's action, or
   *  the expanded prompt with its attachments, under the command's model and mode for this turn. */
  private async runPrepared(s: Session, prepared: ReturnType<typeof preparePrompt>, turnId: string): Promise<PromptResult> {
    const app = s.app
    const turn = s.scheduled
    if (turn) return this.runScheduled(s, prepared, turnId, turn)
    const done = (meta: Record<string, unknown>): PromptResult => ({ stopReason: "end_turn", _meta: { lembas: { turnId, ...meta } } })
    if (prepared.kind === "message") {
      app.bus.emit({ type: "notice", level: "info", message: `/${prepared.name}: ${prepared.text}` })
      return done({ command: prepared.name, message: prepared.text })
    }
    if (prepared.kind === "action") {
      if (prepared.name === "compact") {
        try {
          return done({ command: "compact", summary: await app.engine.compact() })
        } catch (e) {
          throw new RpcError(INVALID_PARAMS, `compaction failed: ${(e as Error).message}`)
        }
      }
      if (prepared.name === "undo") {
        const r = app.turns.undo()
        app.bus.emit({ type: "notice", level: r ? "info" : "warn", message: r ? (r.files.length ? `undone — restored ${r.files.join(", ")}` : "undone — no files had changed") : "nothing to undo in this session" })
        return done({ command: "undo", undone: r ?? null })
      }
      const mode = this.limits ? clampMode("plan", this.limits.maxMode) : "plan"
      app.engine.mode = mode
      app.bus.emit({ type: "mode", mode })
      return done({ command: "plan", mode })
    }
    for (const a of prepared.atPaths) this.indexFor(app.engine.o.toolCtx.cwd).used(a.replace(/\/$/, ""))
    const prev = { model: app.engine.model.ref, mode: app.engine.mode, effort: app.engine.effort }
    // Why the turn failed, when it does: said in the answer too (acp.md `session/prompt`,
    // `_meta.lembas.error`), since a client that reads only the answer would otherwise show a turn
    // that ended with nothing and no reason.
    let failure: { code: string; message: string } | undefined
    const off = app.bus.on((e) => {
      if (e.type === "error") failure = turnError(e)
    })
    try {
      if (prepared.model) app.switchModel(prepared.model, "borrowed")
      if (prepared.mode) app.engine.mode = this.limits ? clampMode(prepared.mode, this.limits.maxMode) : prepared.mode
      const reason = await app.turns.prompt(prepared.prompt, prepared.extra, prepared.shown, { turnId, attachments: prepared.attachments })
      // Messages sent mid-task (`_lembas/steer`) that the task ended before taking in: handed back,
      // so the web UI sends them as the next turn rather than losing them.
      const unsent = this.leftover(s)
      const error = reason === "error" ? (failure ?? { code: "failed", message: "the turn failed" }) : undefined
      return { stopReason: STOP[reason] ?? "end_turn", _meta: { lembas: { turnId, ...(unsent.length ? { unsent } : {}), ...(prepared.command ? { command: prepared.command } : {}), ...(error ? { error } : {}) } } }
    } finally {
      off()
      // A command's model and mode hold for its prompt only — unless the turn itself changed the
      // mode (a plan approved), which then stays.
      // The model back, and the effort the person had on it — not the model's default.
      if (prepared.model) app.returnModel(prev)
      if (prepared.mode && app.engine.mode === (this.limits ? clampMode(prepared.mode, this.limits.maxMode) : prepared.mode)) app.engine.mode = prev.mode
    }
  }

  /** What a prompt's turn ended before taking in (`_lembas/steer`). With a client there to read
   *  the answer it is handed back (`unsent`); with none — the link is down as the turn ends — it
   *  is kept with the session for the next turn's first step, as after a turn the harness
   *  started (engine.carry): an answer nobody reads would lose it. One or the other. */
  private leftover(s: Session): string[] {
    const agent = s.agent ?? this
    if (!agent.peer.isClosed) return s.app.engine.takeInbox()
    s.app.engine.carry()
    return []
  }

  /** A scheduled request's settings as this device runs them (spec 3.5.0), or undefined when the
   *  request is not scheduled; a refusal is thrown as -32602 with `data.reason`. */
  private judgeScheduled(meta: any): ScheduledTurn | undefined {
    if (meta === undefined || meta === null) return undefined
    const m = typeof meta === "object" ? meta : {}
    const L = this.limits
    const judged = scheduledMode({ accept: L?.scheduled === true && L.enabled !== false && !L.sharedOnly, mode: m.mode, max_mode: L?.maxMode ?? "edit", approval_wait_s: m.approval_wait_s })
    if ("refused" in judged) throw new RpcError(INVALID_PARAMS, refusalText(judged.refused as "scheduled_off" | "plan"), { reason: judged.refused })
    const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 200) : "")
    // Spec 3.8.0: `notify` from a server that has reports; none from an older one.
    return { scheduleId: str(m.schedule_id), runId: str(m.run_id), title: str(m.title), mode: judged.mode, waitMs: judged.wait_s * 1000, ...(m.notify !== undefined ? { notify: notifyOf(m.notify) } : {}) }
  }

  /** One scheduled turn: the schedule's mode is the ceiling for the turn — a command in the prompt
   *  narrows it, never widens it — and the answer carries the run's outcome. */
  private async runScheduled(s: Session, prepared: ReturnType<typeof preparePrompt>, turnId: string, turn: ScheduledTurn): Promise<PromptResult> {
    const app = s.app
    const meta = (extra: Record<string, unknown>, reason: string, text: string, error?: string) => ({
      turnId,
      ...extra,
      scheduled: runOutcome({ runId: turn.runId, reason, text, error, notify: turn.notify, report: s.report }),
    })
    if (prepared.kind !== "run") {
      // A scheduled run's text is the server's; a command that is only an action has no reply.
      return { stopReason: "end_turn", _meta: { lembas: meta({ command: prepared.name }, "stop", "") } }
    }
    app.engine.mode = prepared.mode ? clampMode(prepared.mode, turn.mode) : turn.mode
    // A run files at most one report, and each run its own.
    delete s.report
    let error: string | undefined
    const off = app.bus.on((e) => {
      if (e.type === "error") error = e.message
    })
    const prev = { model: app.engine.model.ref, effort: app.engine.effort }
    try {
      if (prepared.model) app.switchModel(prepared.model, "borrowed")
      const reason = await app.turns.prompt(prepared.prompt, prepared.extra, prepared.shown, { turnId, attachments: prepared.attachments })
      const unsent = this.leftover(s)
      return { stopReason: STOP[reason] ?? "end_turn", _meta: { lembas: meta(unsent.length ? { unsent } : {}, reason, finalReply(app.engine.messages), error) } }
    } finally {
      off()
      if (prepared.model) app.returnModel(prev)
      app.engine.mode = turn.mode
      // Nothing of a run's subagents works after its answer: by a turn that ended as meant they
      // have all reported (the turn waited for them); one that was stopped, failed or ran out of
      // steps or budget takes them with it — nobody would read what they report.
      if (app.out().run_waits) app.stopSubagents()
    }
  }

  /** `_lembas/monitor` (spec 3.5.0): a schedule's watch command, run here only where the
   *  schedule's mode allows it without asking — a watch has nobody to ask. */
  private async monitor(p: any) {
    const turn = this.judgeScheduled({ mode: p?.mode, schedule_id: p?.schedule_id, run_id: p?.run_id })!
    const cwd = typeof p?.cwd === "string" ? expandHome(p.cwd) : ""
    if (!cwd || !isAbsolute(cwd)) throw new RpcError(INVALID_PARAMS, "cwd must be an absolute path", { reason: "folder" })
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new RpcError(INVALID_PARAMS, `${cwd} is not a directory on this machine`, { reason: "folder" })
    const refused = this.refusal(cwd)
    if (refused) throw new RpcError(INVALID_PARAMS, refused, { reason: "folder" })
    const command = typeof p?.command === "string" ? p.command.trim() : ""
    if (!command) throw new RpcError(INVALID_PARAMS, "command must be a command line")
    const judged = judgeMonitor(command, turn.mode, { ...permissionFor(cwd), cwd })
    if ("refused" in judged) throw new RpcError(INVALID_PARAMS, judged.text, { reason: "permission" })
    return runMonitor(command, cwd, monitorTimeout(p?.timeout_s))
  }

  /** `_lembas/session/status`: whether the session is working, and where it runs — asked
   *  after a restart or a dropped link, so the instance follows a turn still running instead of
   *  sending its prompt a second time. */
  private async status(p: any) {
    const id = String(p?.sessionId ?? "")
    const t = this.terminalFor(p, true)
    if (t) {
      // The terminal knows its turns; what the hub saw of them, when it cannot be asked.
      const turns = await t.client
        .request<{ turnId?: string; queued?: string[]; lastTurnId?: string; plan?: Plan | null; jobs?: JobInfo[] }>("hub/status", { sessionId: t.sessionId }, 3000)
        .catch(() => ({ ...(t.turnId ? { turnId: t.turnId } : {}), queued: [], ...(t.lastTurnId ? { lastTurnId: t.lastTurnId } : {}), plan: this.storedPlan(id), jobs: this.storedJobsOf(id) }))
      return { sessionId: id, exists: true, held: "terminal", busy: t.busy, title: t.title, ...turns, queued: turns.queued ?? [], plan: turns.plan ?? null, jobs: turns.jobs ?? [] }
    }
    const s = this.sessions.get(id)
    if (s)
      return {
        sessionId: id,
        exists: true,
        held: "here",
        // Every turn that runs, whoever started it: a wake turn is named like any other.
        busy: working(s),
        title: (this.store ??= new Store()).session(id)?.title ?? "",
        ...(s.turns.running ? { turnId: s.turns.running } : {}),
        queued: s.turns.queued(),
        ...(s.turns.last ? { lastTurnId: s.turns.last } : {}),
        plan: s.app.engine.plan ?? null,
        jobs: jobList(s.app),
        progress: s.app.engine.progress.current,
        tree: treeOf(s.app),
      }
    const found = (this.store ??= new Store()).session(id)
    // One the client was never shown and that lies outside where this device accepts remote work
    // is answered as one that does not exist (acp.md, *Which sessions a client may reach*).
    const row = found && !this.unreachable(id, found.root) ? found : undefined
    // Not open: the last turn it finished, as kept across a restart, its plan and its jobs as stored.
    const last = row ? turnStore(id).load().at(-1)?.[0] : undefined
    return { sessionId: id, exists: Boolean(row), held: "none", busy: false, title: row?.title ?? "", queued: [], ...(last ? { lastTurnId: last } : {}), plan: row ? this.storedPlan(id) : null, jobs: row ? this.storedJobsOf(id) : [] }
  }

  /** Whether a stored session is out of this client's reach (acp.md, *Which sessions a client may
   *  reach*): on the link, one it does not hold, no terminal shares and it was never shown
   *  (REMOTE_META) is reached only inside the roots, with remote work on — the rule a delete
   *  follows. An editor on stdio is the person's own and reaches every session. */
  private unreachable(id: string, root: string): boolean {
    if (!this.limits) return false
    const store = (this.store ??= new Store())
    const shown = this.sessions.has(id) || Boolean(this.hub?.shared.has(id)) || store.meta<boolean>(id, REMOTE_META) === true
    return deletableFor(this.limits, root, shown) !== undefined
  }

  /** A stored session's jobs (capability `jobs`), or none. */
  private storedJobsOf(id: string): JobInfo[] {
    try {
      return storedJobs((this.store ??= new Store()), id)
    } catch {
      return []
    }
  }

  /** `_lembas/jobs`: the session's background jobs, running first — the terminal's through the
   *  hub when a terminal has it, as `status` goes. */
  private async jobs(p: any) {
    const t = this.terminalFor(p)
    if (t) return t.client.request("hub/job", { sessionId: t.sessionId, op: "list" }, 15_000)
    return { jobs: jobList(this.get(p).app) }
  }

  /** `_lembas/team`, `/transcript`, `/findings`, `/stop` (spec 3.4.0, capability tree): the
   *  session's subagent tree — the terminal's through the hub, as the jobs go. */
  private async tree(op: "team" | "team_transcript" | "team_findings" | "team_stop", p: any) {
    const t = this.terminalFor(p)
    if (t) return t.client.request("hub/job", { sessionId: t.sessionId, op, id: p?.id, since: p?.since }, 15_000)
    const app = this.get(p).app
    switch (op) {
      case "team":
        return teamView(app, p?.since)
      case "team_transcript":
        return teamTranscript(app, p?.id)
      case "team_findings":
        return teamFindings(app, p?.id)
      case "team_stop":
        return teamStop(app, p?.id)
    }
  }

  /** `_lembas/job/output`, `/stop`, `/send`, `/transcript` (acp/jobs.ts): one job of the session. */
  private async job(op: "output" | "stop" | "send" | "transcript", p: any) {
    const t = this.terminalFor(p)
    if (t) return t.client.request("hub/job", { sessionId: t.sessionId, op, id: p?.id, since: p?.since, text: p?.text }, 15_000)
    const app = this.get(p).app
    switch (op) {
      case "output":
        return jobOutput(app, p?.id, p?.since)
      case "stop":
        return jobStop(app, p?.id)
      case "send":
        return jobSend(app, p?.id, p?.text)
      case "transcript":
        return jobTranscript(app, p?.id)
    }
  }

  /** A stored session's plan (the engine keeps it under PLAN_META), or null. */
  private storedPlan(id: string): Plan | null {
    try {
      const p = (this.store ??= new Store()).meta<Plan | null>(id, PLAN_META)
      return p && typeof p === "object" && "version" in p ? p : null
    } catch {
      return null
    }
  }

  /** `_lembas/session/rewind`: the client is editing or regenerating from a turn. That turn and
   *  every later one leave the conversation and the history, as /undo drops a turn — the files
   *  are not touched. Refused for a turn the session does not have, or while it works. */
  private async rewind(p: any) {
    const turnId = typeof p?.turnId === "string" ? p.turnId.trim() : ""
    if (!turnId) throw new RpcError(INVALID_PARAMS, "turnId, please")
    const t = this.terminalFor(p)
    if (t) return t.client.request("hub/rewind", { sessionId: t.sessionId, turnId }, 15_000)
    const s = this.get(p)
    if (working(s) || s.turns.queued().length) throw new RpcError(INVALID_PARAMS, "this session is working — rewind it when the reply is done")
    const reverted = s.app.turns.rewind(turnId)
    if (reverted === undefined) throw new RpcError(INVALID_PARAMS, `this session has no turn ${turnId}`)
    s.turns.forget(reverted)
    return { reverted: reverted.length }
  }

  /** `_lembas/session/delete`: the chat was deleted in the web UI, so the session is too —
   *  stopped first if it works, and a terminal that has it open starts a new one. */
  private async deleteSession(p: any) {
    const id = String(p?.sessionId ?? "")
    const store = (this.store ??= new Store())
    const t = this.terminalFor(p, true)
    if (t) return t.client.request("hub/delete", { sessionId: t.sessionId }, 30_000)
    const row = store.session(id)
    if (!row) return { deleted: false }
    // Not `refusal`: that is the rule for opening one, and asks for trust a delete has no use for.
    const shown = this.sessions.has(id) || Boolean(this.hub?.shared.has(id)) || store.meta<boolean>(id, REMOTE_META) === true
    const refused = deletableFor(this.limits, row.root, shown)
    if (refused) throw new RpcError(INVALID_PARAMS, refused)
    const s = this.sessions.get(id)
    if (s) {
      s.app.cancel()
      // Its jobs go with it: nothing is left running for a session that no longer exists.
      s.app.registry.stopAll(id)
      await s.queue?.catch(() => {})
      this.sessions.delete(id)
      await s.app.close().catch(() => {})
    }
    dropAttachments(id)
    turnStore(id).drop()
    return { deleted: store.deleteSession(id) }
  }

  /** `_lembas/session/compact`: /compact, asked from the web UI. */
  private async compact(p: any) {
    const t = this.terminalFor(p)
    if (t) return t.client.request("hub/compact", { sessionId: t.sessionId }, 600_000)
    const s = this.get(p)
    if (working(s)) throw new RpcError(INVALID_PARAMS, "this session is working — compact it when the reply is done")
    try {
      return { summary: await s.app.engine.compact() }
    } catch (e) {
      throw new RpcError(INVALID_PARAMS, `compaction failed: ${(e as Error).message}`)
    }
  }

  /** `_lembas/session/title`: the chat was renamed in the web UI. */
  private retitle(p: any) {
    const title = typeof p?.title === "string" ? p.title.trim().slice(0, 200) : ""
    const t = this.terminalFor(p)
    if (t) return t.client.request("hub/title", { sessionId: t.sessionId, title }, 15_000)
    const id = String(p?.sessionId ?? "")
    const store = (this.store ??= new Store())
    const row = store.session(id)
    if (!row || this.unreachable(id, row.root)) throw new RpcError(INVALID_PARAMS, "no such session")
    store.setTitle(id, title)
    return { title }
  }

  /** `_lembas/steer`: a message the person sent while the task runs, given to the model at
   *  its next step — what typing into the TUI while it works does (busy_input: steer). */
  private steer(p: any) {
    const text = typeof p?.text === "string" ? p.text.trim() : ""
    if (!text) throw new RpcError(INVALID_PARAMS, "nothing to send")
    // The sender's id for it: handed back in the `steered` event, so the web UI shows the
    // message at the point of the reply where the model took it in.
    const id = typeof p?.messageId === "string" && p.messageId ? p.messageId.slice(0, 64) : undefined
    const t = this.terminalFor(p)
    if (t) return t.client.request("hub/steer", { sessionId: t.sessionId, text, messageId: id }, 15_000)
    const s = this.get(p)
    // Any turn that runs takes it in, the harness's own included: a message typed while the model
    // answers a subagent's report joins that turn.
    if (!working(s)) throw new RpcError(INVALID_PARAMS, "this session is not working on anything; send it as a prompt")
    s.app.engine.enqueue(text, id)
    return { queued: s.app.engine.queued }
  }

  /** `_lembas/terminal/open`: a login shell as this user, in a PTY, in a directory a remote
   *  session could use — only with `remote.terminal: true`. What is typed is a person's, not a
   *  model's, so the hardline and the modes do not apply, exactly as in a terminal opened here. */
  private terminalOpen(p: any) {
    const L = this.limits
    if (!L?.terminal) throw new RpcError(INVALID_PARAMS, "Terminals are switched off on this computer. To allow them, run `lembas remote terminal on` there (remote.terminal).")
    const cwd = typeof p?.cwd === "string" && p.cwd.trim() ? resolve(expandHome(p.cwd.trim())) : resolve(expandHome(L.roots[0] ?? "~"))
    const refused = this.refusal(cwd)
    if (refused) throw new RpcError(INVALID_PARAMS, refused)
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new RpcError(INVALID_PARAMS, `${cwd} is not a folder on this computer — choose one that exists`)
    if (this.terminals.size >= MAX_TERMINALS) throw new RpcError(INVALID_PARAMS, `This computer already has ${MAX_TERMINALS} terminals open — close one, then open another.`)
    const id = crypto.randomUUID()
    const cols = Math.max(20, Math.min(500, Number(p?.cols) || 80))
    const rows = Math.max(5, Math.min(300, Number(p?.rows) || 24))
    const picked = pickShell()
    if (!picked) throw new RpcError(INVALID_PARAMS, "No shell was found on this computer to open a terminal with — set SHELL to one (on Windows: install PowerShell).")
    // Marks for the web UI's terminal: the user's own startup files first, then OSC 133/7.
    const launch = shellLaunch(picked.shell, id, L.terminalIntegration !== false, process.env, picked.args)
    let proc: ReturnType<typeof Bun.spawn>
    try {
      proc = Bun.spawn(launch.argv, {
        cwd,
        env: { ...process.env, TERM: "xterm-256color", ...launch.env },
        terminal: {
          cols,
          rows,
          data: (_t: unknown, d: Uint8Array) => this.peer.notify("_lembas/terminal/output", { terminalId: id, data: Buffer.from(d).toString("base64") }),
        },
      } as Parameters<typeof Bun.spawn>[1])
    } catch (e) {
      // The runtime's pseudo-terminal is POSIX's: where it has none (Windows), say so plainly.
      launch.cleanup()
      throw new RpcError(INVALID_PARAMS, `A terminal could not be opened on this computer (${basename(picked.shell)}): ${(e as Error).message.split("\n")[0]}`)
    }
    const pty = (proc as unknown as { terminal: Terminal["pty"] }).terminal
    this.terminals.set(id, { proc, pty, cleanup: launch.cleanup, cwd })
    void proc.exited.then((code) => {
      launch.cleanup()
      if (!this.terminals.delete(id)) return
      this.peer.notify("_lembas/terminal/exit", { terminalId: id, code })
    })
    return { terminalId: id, cwd, cols, rows, shell: launch.kind, integration: launch.integration }
  }

  /** An open terminal under the limits as they are now: closed, and said, when terminals were
   *  switched off or its folder is no longer accepted. */
  private terminalNow(id: string): Terminal | undefined {
    const t = this.terminals.get(id)
    if (!t) return undefined
    const L = this.limits
    if (L?.terminal && !refusalFor(L, t.cwd)) return t
    this.terminalClose(id)
    this.peer.notify("_lembas/terminal/exit", { terminalId: id, code: null, reason: TERMINAL_OFF })
    return undefined
  }

  private terminalInput(p: any) {
    const t = this.terminalNow(String(p?.terminalId ?? ""))
    if (!t || typeof p?.data !== "string") return
    t.pty.write(Buffer.from(p.data, "base64"))
  }

  private terminalResize(p: any) {
    const t = this.terminals.get(String(p?.terminalId ?? ""))
    if (!t) return
    t.pty.resize(Math.max(20, Math.min(500, Number(p?.cols) || 80)), Math.max(5, Math.min(300, Number(p?.rows) || 24)))
  }

  private terminalClose(id: string) {
    const t = this.terminals.get(id)
    if (!t) return
    this.terminals.delete(id)
    try {
      t.proc.kill("SIGHUP")
    } catch {}
    t.cleanup()
    try {
      t.pty.close?.()
    } catch {}
  }

  private setMode(p: any) {
    const wanted = asMode(p?.modeId)
    if (!wanted) throw new RpcError(INVALID_PARAMS, `unknown mode ${p?.modeId}`)
    const t = this.terminalFor(p)
    if (t) {
      const mode = this.limits && !t.explicit ? clampMode(wanted, this.limits.maxMode) : wanted
      return t.client.request("hub/mode", { sessionId: t.sessionId, mode }, 30_000)
    }
    const s = this.get(p)
    const mode = this.limits ? clampMode(wanted, this.limits.maxMode) : wanted
    s.app.engine.mode = mode
    s.app.bus.emit({ type: "mode", mode })
    return {}
  }

  /** `session/cancel`: stop the running turn — or, with `_meta.lembas.turnId`, that turn and no
   *  other: stopped when it runs, taken out of the queue when it waits (its prompt is answered as
   *  cancelled and never runs), nothing when it is neither. What was found is the answer. */
  private async cancel(p: any): Promise<{ cancelled: "running" | "queued" | "none" }> {
    const named = p?._meta?.lembas?.turnId
    const turn = typeof named === "string" && named.trim() ? named.trim().slice(0, 100) : undefined
    const t = this.terminalFor(p, true)
    if (t) {
      // The terminal knows its turns. One named is asked of it; a terminal of a build that has no
      // such request is not told to stop whatever runs there.
      if (turn !== undefined) return t.client.request<{ cancelled: "running" | "queued" | "none" }>("hub/cancel", { sessionId: t.sessionId, turnId: turn }, 15_000).catch(() => ({ cancelled: "none" as const }))
      t.client.notify("hub/cancel", { sessionId: t.sessionId })
      return { cancelled: t.busy ? "running" : "none" }
    }
    const s = this.sessions.get(String(p?.sessionId ?? ""))
    if (!s) return { cancelled: "none" }
    // ACP's own cancel: whatever runs, as ever.
    if (turn === undefined) {
      const ran = working(s)
      s.app.cancel()
      return { cancelled: ran ? "running" : "none" }
    }
    const found = cancelOf({ turn, ...(s.turns.running ? { running: s.turns.running } : {}), queued: s.turns.queued() })
    if (found.withdraws !== undefined) {
      const take = s.waiting?.get(found.withdraws)
      if (!take) return { cancelled: "none" }
      take()
    } else if (found.stops !== undefined) s.app.cancel()
    return { cancelled: found.cancelled }
  }

  private update(s: Session, update: Record<string, unknown>) {
    this.peer.notify("session/update", { sessionId: s.id, update })
  }

  private forward(s: Session, e: Event, own = false) {
    // A model change says whether the model is this link's instance's: its ref is the
    // provider's now (`deepseek/x`), so the ref alone no longer tells.
    let event: Event | Record<string, unknown> = e.type === "model" ? { ...e, instance: this.isInstance(e.connection) } : e.type === "team" ? { ...e, tree: treeOf(s.app) } : e
    // The end of a turn the harness started has no prompt's answer to carry what was steered into
    // it too late. To a client that hears events it goes back on the event (`unsent`, as in a
    // prompt's answer) — said before the queue is said to be empty, so an emptied queue is never
    // read as messages taken in. With nobody listening it is kept with the session and goes in at
    // the next turn's first step (engine.carry): one or the other, never both.
    let handedBack = false
    if (own && e.type === "task" && e.state === "end") {
      if (this.lembas && !this.peer.isClosed) {
        const unsent = s.app.engine.unsent
        if (unsent.length) (event = { ...e, unsent }), (handedBack = true)
      } else s.app.engine.carry()
    }
    if (this.lembas) this.peer.notify("_lembas/event", { sessionId: s.id, event })
    if (handedBack) s.app.engine.takeInbox()
    switch (e.type) {
      case "text":
        return this.update(s, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: e.text } })
      case "reasoning":
        return this.update(s, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: e.text } })
      case "tool_start":
        // One title for a call (display.md §1): the same as the transcript's and the progress line's.
        return this.update(s, { sessionUpdate: "tool_call", toolCallId: e.id, title: e.title ?? callTitle(e.args) ?? e.name, kind: toolKind(e.name), status: "in_progress", rawInput: e.args })
      case "tool_end":
        return this.update(s, {
          sessionUpdate: "tool_call_update",
          toolCallId: e.id,
          status: e.result.isError ? "failed" : "completed",
          content: [{ type: "content", content: { type: "text", text: e.result.output.slice(0, 20_000) } }, ...this.changed(s, e.id, e.result.isError === true)],
        })
      case "tool_denied":
        // Refused, not run: `failed` to a plain ACP client, `denied` to one that reads _meta.lembas.
        // A refused call never started, so no tool_call announced it (the approval card, if one
        // was shown, has an id of its own): this is the call's first and only update, and an
        // update of an id nobody knows would be dropped.
        return this.update(s, {
          sessionUpdate: "tool_call",
          toolCallId: e.id,
          title: e.title ?? e.name,
          kind: toolKind(e.name),
          status: "failed",
          ...(e.args !== undefined ? { rawInput: e.args } : {}),
          content: [{ type: "content", content: { type: "text", text: e.reason } }],
          _meta: { lembas: { denied: true } },
        })
      case "plan":
        return this.update(s, planUpdate(e.plan))
      case "mode":
        return this.update(s, { sessionUpdate: "current_mode_update", currentModeId: e.mode })
    }
  }

  /** The files an edit that ran changed, as ACP diff items (acp.md *Edits as diffs*): to a client
   *  that said it is an editor, after the tool's text, while the texts fit. */
  private changed(s: Session, callId: string, failed: boolean) {
    const kept = s.app?.engine.o.toolCtx.changed
    const files = kept?.get(callId)
    kept?.delete(callId)
    if (failed || !files?.length) return []
    return diffContent({ editor: this.editorClient, when: "done", bytes: changeBytes(files) }).includes("diff") ? diffItems(files) : []
  }

  /** Approvals go to the client; nobody answering in time is a denial. ask_user and plan_submit
   *  go to it too, as `_lembas/question` and `_lembas/plan` — to a client that said it is
   *  LLeMbas; for any other there is nobody to ask, as before. A card the device stops waiting for
   *  (its time ran out, the link dropped) is taken down with `_lembas/permission/settled`. */
  private asker(s: Session): Asker {
    const agentOf = () => s.agent ?? this
    // Nobody is at a scheduled run to answer a question or a plan (spec 3.5.0).
    const canAsk = () => agentOf().cards && !agentOf().peer.isClosed && !s.scheduled
    /** The client does not know the method after all: as if it had never been offered (and never again). */
    const unknown = (a: AcpAgent, e: unknown) => {
      if (!(e instanceof RpcError) || e.code !== METHOD_NOT_FOUND) return false
      a.clientProtocol = 1
      return true
    }
    const settle = (a: AcpAgent, toolCallId: string) => a.peer.notify("_lembas/permission/settled", { sessionId: s.id, toolCallId })
    return {
      ask: async (req): Promise<AskReply> => {
        // Whichever link holds the session now; none (dropped, not back yet) is nobody to ask.
        const agent = agentOf()
        // A scheduled turn's approval waits the schedule's wait (spec 3.5.0), and says so.
        const turn = s.scheduled
        const timeout = turn ? turn.waitMs : (agent.limits?.approvalTimeoutMs ?? 0)
        const params = permissionParams(s.id, req, { ...(turn ? { scheduled: turn } : {}), editor: agent.editorClient })
        try {
          if (agent.peer.isClosed) throw new Error("not linked")
          const answer = await agent.peer.request("session/request_permission", params, timeout || undefined)
          return replyFrom(answer, !req.request.alwaysAsk)
        } catch {
          settle(agent, params.toolCall.toolCallId)
          return { kind: "deny", feedback: turn ? deniedText(turn.waitMs) : "Nobody answered the approval in time, so it was refused." }
        }
      },
      // Getters: whether there is anybody to ask is decided when the tool runs, by the link
      // holding the session then — the engine offers the card only where one can be shown.
      get question() {
        if (!canAsk()) return undefined
        return async (req: QuestionRequest, callId?: string): Promise<QuestionReply> => {
          const agent = agentOf()
          if (!canAsk()) throw new ToolError(NOBODY_TO_ASK)
          const params = questionParams(s.id, req, callId)
          try {
            return questionReplyFrom(await agent.peer.request("_lembas/question", params, agent.limits?.approvalTimeoutMs || undefined), req)
          } catch (e) {
            if (unknown(agent, e)) throw new ToolError(NOBODY_TO_ASK)
            settle(agent, params.toolCallId)
            return { dismissed: true }
          }
        }
      },
      get plan() {
        if (!canAsk()) return undefined
        return async (req: PlanRequest, callId?: string): Promise<PlanReply> => {
          const agent = agentOf()
          const params = planParams(s.id, req, callId)
          try {
            return planReplyFrom(await agent.peer.request("_lembas/plan", params, agent.limits?.approvalTimeoutMs || undefined), agent.limits?.maxMode)
          } catch (e) {
            if (unknown(agent, e)) throw new ToolError(nobodyToApprove(req.path))
            settle(agent, params.toolCallId)
            return { kind: "dismissed" }
          }
        }
      },
    }
  }
}
