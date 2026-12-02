// terminal_run and terminal_read (harness/tools/, acp.md *A terminal as the client*): type a
// command into the pane the person showed, and read that pane. Offered in a LLeMbas terminal
// only; the main agent's alone.
import { z } from "zod"
import { described, LOOP, TOOL_SPECS } from "../harness.ts"
import { fillPrompt } from "../prompt/fill.ts"
import { PaneError, readArgv, readLines, readResult, runProgram, sendArgv, typedCommand } from "../terminal/pane.ts"
import { awaitPlaced, placedAnswer, promptFree, ranLine, settle, type PlacedOutcome, type Placement } from "../terminal/place.ts"
import { awaitCommand, ready, runAnswer, type RunOutcome } from "../terminal/status.ts"
import { absPath, defineTool, ToolError, type ToolContext } from "./tool.ts"

const T = LOOP.terminal.tools
const R = LOOP.terminal.run
const P = LOOP.terminal.place
const PX = P.texts
/** What `{{elsewhere}}` of terminal_run's description says in the CLI's own TUI, which has bash. */
export const RUN_ELSEWHERE = " Use it only when the command belongs in their session: it changes that shell's state (cd, export, activating an environment), continues what they were doing there, or they asked you to run it for them. For everything else use bash, which runs apart from their terminal and returns the output."

/** The pane and the program, or the spec's sentence: the engine answers `unavailable` before a
 *  call gets here, so this is the case of a pane that went between the check and the call. */
function target(ctx: ToolContext, tool: "terminal_run" | "terminal_read") {
  const t = ctx.terminal
  const shown = t?.pane()
  if (!t?.executable || !shown) throw new ToolError(TOOL_SPECS[tool]!.unavailable!)
  return { executable: t.executable, ...shown }
}

/** What `{{approval}}` says: in the CLI's TUI the person is asked on a card; in the terminal's
 *  display manual mode places the command at their prompt (acp.md, *A command placed at the prompt*). */
export const RUN_APPROVAL = T.texts.approval_asked
export const RUN_APPROVAL_PLACED = fillPrompt(PX.approval_placed, { place_wait: String(P.wait_seconds) })

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res) => {
    if (signal?.aborted) return res()
    const t = setTimeout(done, ms)
    function done() {
      clearTimeout(t)
      signal?.removeEventListener("abort", done)
      res()
    }
    signal?.addEventListener("abort", done, { once: true })
  })

export const terminalRunTool = defineTool({
  ...described("terminal_run", { elsewhere: RUN_ELSEWHERE, wait: String(R.wait_seconds), approval: RUN_APPROVAL }),
  purpose: "why",
  access: "terminal_run",
  requires: "terminal",
  schema: z.object({ command: z.string(), why: z.string(), at_prompt: z.boolean().optional() }),
  permission: (a, ctx) => {
    // Judged as bash would judge the line, where the person's shell stands.
    const shown = ctx.terminal?.pane()
    const cwd = shown?.cwd ? absPath(shown.cwd, ctx) : ctx.root
    const pane = shown ? String(shown.pane) : "?"
    return {
      permission: "terminal_run",
      class: "execute",
      patterns: [a.command],
      command: a.command,
      paths: [cwd],
      typed: fillPrompt(T.texts.ask, { pane }),
      // The display's manual mode: not asked on a card — placed at the prompt, the person's Enter runs it.
      ...(ctx.terminal?.places?.() ? { placed: fillPrompt(PX.reason, { pane }) } : {}),
    }
  },
  async run(a, ctx) {
    const { executable, pane } = target(ctx, "terminal_run")
    const typed = typedCommand(a.command)
    if ("refused" in typed) throw new ToolError(typed.refused)
    const command = typed.command
    const atPrompt = a.at_prompt === true
    const look = (lines: number) => runProgram({ argv: readArgv(executable, pane, lines).argv, what: "get-text", signal: ctx.signal })
    const fail = (e: unknown): never => {
      if (e instanceof PaneError) throw new ToolError(e.message)
      throw e
    }
    const place = ctx.terminal?.places?.() === true
    // One at a time: nothing more while a command the agent placed still stands at the prompt.
    let since = ""
    const standing = ctx.terminal?.placement?.get()
    if (standing) {
      const was = settle(standing, ctx.terminal?.status?.())
      if (was.state === "still") throw new ToolError(fillPrompt(PX.still_placed, { command: standing.command }))
      ctx.terminal?.placement?.set(undefined)
      since =
        was.state === "ran"
          ? fillPrompt(PX.later_ran, { command: standing.command, exit: was.exit !== undefined ? fillPrompt(PX.later_exit, { exit: String(was.exit) }) : "" })
          : was.state === "dismissed"
            ? fillPrompt(PX.later_dismissed, { command: standing.command })
            : fillPrompt(PX.later_gone, { command: standing.command })
    }
    // Before typing: never at a password prompt; not into a pane where a command runs.
    const before = ctx.terminal?.status?.()
    const seen = await look(Math.max(R.look_lines, P.look_lines)).catch(fail)
    const state = ready({ record: before, paneText: seen, atPrompt })
    if (state !== "ok") throw new ToolError(fillPrompt(R.texts[state], { pane: String(pane) }))
    // Only at an empty prompt: nothing is ever added to what the person typed. Placing asks the
    // record, the terminal's input mark and the pane's last line; auto mode the mark alone.
    const isFree = (record: typeof before, paneText: string) => promptFree({ record: atPrompt && record?.state === "running" ? undefined : record, input: ctx.terminal?.input?.(), paneText })
    const free = isFree(before, seen)
    if (!free.free && (place || free.by === "input")) {
      const output = [since, fillPrompt(PX.not_free, { pane: String(pane) })].filter(Boolean).join("\n")
      return { output, title: `${command} · ${PX.fact_not_free}`, meta: { pane, state: "not_free", fact: PX.fact_not_free } }
    }
    if (place) return placed()
    const { argv, stdin } = sendArgv(executable, pane, command)
    await runProgram({ argv, stdin, what: "send-text", signal: ctx.signal }).catch(fail)
    // Typed: from here the command runs in the person's pane whatever becomes of this call.
    ctx.terminal?.pending?.(command, pane, false)
    let outcome: RunOutcome
    let paneText: string | undefined
    try {
      outcome = await awaitCommand({ before, read: () => ctx.terminal?.status?.(), look: () => look(R.look_lines), atPrompt, signal: ctx.signal })
      if (outcome.kind !== "typed" && !ctx.signal?.aborted) paneText = await look(R.output_lines + 5).catch(() => undefined)
    } finally {
      // Only a call that got its answer knows how the command stands: a stop leaves the mark.
      if (!ctx.signal?.aborted) ctx.terminal?.pending?.(command, pane, true)
    }
    const answer = runAnswer({ pane, command, outcome, ...(paneText !== undefined ? { paneText } : {}) })
    if (outcome.kind === "ended" && paneText !== undefined) ctx.terminal?.typed?.(command)
    return {
      output: [since, answer.output].filter(Boolean).join("\n"),
      title: `${command}${answer.fact ? ` · ${answer.fact}` : ""}`,
      meta: { pane, state: outcome.kind, ...(answer.exit !== undefined ? { exit: answer.exit } : {}), ...(answer.fact ? { fact: answer.fact } : {}) },
    }

    /** Manual mode in the display: the command at the prompt, without Enter, and what became of it. */
    async function placed() {
      const { argv, stdin } = sendArgv(executable, pane, command, false)
      await runProgram({ argv, stdin, what: "send-text", signal: ctx.signal }).catch(fail)
      const known = before !== undefined && !atPrompt
      const placement: Placement = { command, pane, ...(known ? { id: before.id, seq: before.seq } : {}) }
      let outcome: PlacedOutcome = { kind: "unknown" }
      let placedText: string | undefined
      let ranText: string | undefined
      if (known) {
        // From here the line is the person's: this call only waits to see what they do with it.
        ctx.terminal?.placement?.set(placement, true)
        try {
          await sleep(P.settle_ms, ctx.signal)
          placedText = ctx.signal?.aborted ? undefined : await look(P.actual_lines).catch(() => undefined)
          outcome = await awaitPlaced({
            before,
            read: () => ctx.terminal?.status?.(),
            look: () => look(R.look_lines),
            free: async () => isFree(ctx.terminal?.status?.(), await look(P.look_lines)).free,
            // Entered: nothing stands at the prompt any more — the display's state is the tool's again.
            entered: () => ctx.terminal?.placement?.set(undefined),
            signal: ctx.signal,
          })
          if ((outcome.kind === "ran" || outcome.kind === "running" || outcome.kind === "waiting") && !ctx.signal?.aborted) ranText = await look(P.actual_lines).catch(() => undefined)
        } finally {
          // Left at the prompt — the time is up, or the wait was stopped: the line stays, and the
          // session goes on knowing of it. Anything else is settled.
          const left = outcome.kind === "left" || outcome.kind === "unknown"
          ctx.terminal?.placement?.set(left ? placement : undefined, false)
          if (left) ctx.terminal?.placement?.say(fillPrompt(PX.still_there, { command }))
          // Entered and not seen to end: the mark a typed command leaves.
          if (outcome.kind === "running" || outcome.kind === "waiting") ctx.terminal?.pending?.(command, pane, false)
        }
      }
      const ran = outcome.kind === "ran" || outcome.kind === "running" || outcome.kind === "waiting"
      const line = ran ? ranLine({ command, placedText, ranText }) : undefined
      const answer = placedAnswer({ pane, command, outcome, ...(line ? { line } : {}), ...(ranText !== undefined ? { paneText: ranText } : {}) })
      if (outcome.kind === "ran" && line && line.how !== "unseen") ctx.terminal?.typed?.(line.how === "edited" ? line.actual : command)
      const fact = answer.exit !== undefined ? `${answer.fact}, exit ${answer.exit}` : answer.fact
      return {
        output: [since, answer.output].filter(Boolean).join("\n"),
        title: `${command} · ${fact}`,
        meta: { pane, placed: true, state: outcome.kind, fact, ...(answer.exit !== undefined ? { placed_exit: answer.exit } : {}), ...(line ? { line: line.how } : {}) },
      }
    }
  },
})

export const terminalReadTool = defineTool({
  ...described("terminal_read", { lines: String(T.read_lines_default), lines_max: String(T.read_lines_max), wait_max: String(T.read_wait_max_seconds) }),
  access: "terminal_read",
  requires: "terminal",
  schema: z.object({ lines: z.number().int().min(1).max(T.read_lines_max).optional(), wait: z.number().int().min(1).max(T.read_wait_max_seconds).optional() }),
  permission: (_a, ctx) => {
    const shown = ctx.terminal?.pane()
    return { permission: "terminal_read", class: "read", patterns: [shown ? `pane ${shown.pane}` : "pane"] }
  },
  async run(a, ctx) {
    const { executable, pane } = target(ctx, "terminal_read")
    const lines = readLines(a.lines)
    // `wait`: first for the pane's shell to say it is back at its prompt, where it says anything.
    let waited = ""
    // A command left at the person's prompt: `wait` waits for them to run or dismiss it, and the
    // answer says what became of it.
    let standing = ctx.terminal?.placement?.get()
    let was = standing ? settle(standing, ctx.terminal?.status?.()) : undefined
    if (standing && a.wait && was?.state === "still") {
      const until = Date.now() + Math.min(a.wait, T.read_wait_max_seconds) * 1000
      while (was.state === "still" && Date.now() < until && !ctx.signal?.aborted) {
        await sleep(R.poll_ms, ctx.signal)
        was = settle(standing, ctx.terminal?.status?.())
      }
    }
    let placedNote = ""
    if (standing && was && was.state !== "unknown") {
      const pn = String(standing.pane)
      placedNote =
        was.state === "ran"
          ? fillPrompt(PX.read_ran, { pane: pn, exit: was.exit !== undefined ? fillPrompt(PX.later_exit, { exit: String(was.exit) }) : "" })
          : was.state === "dismissed"
            ? fillPrompt(PX.read_dismissed, { pane: pn })
            : was.state === "gone"
              ? fillPrompt(PX.read_gone, { pane: pn })
              : fillPrompt(PX.read_still, { pane: pn })
      if (was.state !== "still") ctx.terminal?.placement?.set(undefined)
    }
    standing = undefined
    const first = a.wait ? ctx.terminal?.status?.() : undefined
    if (a.wait && first?.state === "running") {
      const until = Date.now() + Math.min(a.wait, T.read_wait_max_seconds) * 1000
      let now: ReturnType<NonNullable<NonNullable<typeof ctx.terminal>["status"]>> = first
      while (now?.state === "running" && Date.now() < until && !ctx.signal?.aborted) {
        await new Promise((r) => setTimeout(r, R.poll_ms))
        now = ctx.terminal?.status?.()
      }
      waited =
        now?.state === "running"
          ? fillPrompt(R.texts.read_running, { pane: String(pane), seconds: String(a.wait) })
          : fillPrompt(R.texts.read_ended, { pane: String(pane), exit: now?.exit !== undefined && now.id === first.id ? fillPrompt(R.texts.read_exit, { exit: String(now.exit) }) : "" })
    }
    let out: string
    try {
      out = await runProgram({ argv: readArgv(executable, pane, lines).argv, what: "get-text", signal: ctx.signal })
    } catch (e) {
      if (e instanceof PaneError) throw new ToolError(e.message)
      throw e
    }
    return { output: [placedNote, waited, readResult(pane, out, lines)].filter(Boolean).join("\n"), title: `pane ${pane} · last ${lines} lines`, meta: { pane } }
  },
})
