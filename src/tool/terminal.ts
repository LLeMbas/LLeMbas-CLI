// terminal_run and terminal_read (harness/tools/, acp.md *A terminal as the client*): type a
// command into the pane the person showed, and read that pane. Offered in a LLeMbas terminal
// only; the main agent's alone.
import { z } from "zod"
import { described, LOOP, TOOL_SPECS } from "../harness.ts"
import { fillPrompt } from "../prompt/fill.ts"
import { PaneError, readArgv, readLines, readResult, runProgram, sendArgv, typedCommand } from "../terminal/pane.ts"
import { awaitCommand, ready, runAnswer, type RunOutcome } from "../terminal/status.ts"
import { absPath, defineTool, ToolError, type ToolContext } from "./tool.ts"

const T = LOOP.terminal.tools
const R = LOOP.terminal.run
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

export const terminalRunTool = defineTool({
  ...described("terminal_run", { elsewhere: RUN_ELSEWHERE, wait: String(R.wait_seconds) }),
  purpose: "why",
  access: "terminal_run",
  requires: "terminal",
  schema: z.object({ command: z.string(), why: z.string(), at_prompt: z.boolean().optional() }),
  permission: (a, ctx) => {
    // Judged as bash would judge the line, where the person's shell stands.
    const shown = ctx.terminal?.pane()
    const cwd = shown?.cwd ? absPath(shown.cwd, ctx) : ctx.root
    return {
      permission: "terminal_run",
      class: "execute",
      patterns: [a.command],
      command: a.command,
      paths: [cwd],
      typed: fillPrompt(T.texts.ask, { pane: shown ? String(shown.pane) : "?" }),
    }
  },
  async run(a, ctx) {
    const { executable, pane } = target(ctx, "terminal_run")
    const typed = typedCommand(a.command)
    if ("refused" in typed) throw new ToolError(typed.refused)
    const look = (lines: number) => runProgram({ argv: readArgv(executable, pane, lines).argv, what: "get-text", signal: ctx.signal })
    const fail = (e: unknown): never => {
      if (e instanceof PaneError) throw new ToolError(e.message)
      throw e
    }
    // Before typing: never at a password prompt; not into a pane where a command runs.
    const before = ctx.terminal?.status?.()
    const state = ready({ record: before, paneText: await look(R.look_lines).catch(fail), atPrompt: a.at_prompt === true })
    if (state !== "ok") throw new ToolError(fillPrompt(R.texts[state], { pane: String(pane) }))
    const { argv, stdin } = sendArgv(executable, pane, typed.command)
    await runProgram({ argv, stdin, what: "send-text", signal: ctx.signal }).catch(fail)
    // Typed: from here the command runs in the person's pane whatever becomes of this call.
    ctx.terminal?.pending?.(typed.command, pane, false)
    let outcome: RunOutcome
    let paneText: string | undefined
    try {
      outcome = await awaitCommand({ before, read: () => ctx.terminal?.status?.(), look: () => look(R.look_lines), atPrompt: a.at_prompt === true, signal: ctx.signal })
      if (outcome.kind !== "typed" && !ctx.signal?.aborted) paneText = await look(R.output_lines + 5).catch(() => undefined)
    } finally {
      // Only a call that got its answer knows how the command stands: a stop leaves the mark.
      if (!ctx.signal?.aborted) ctx.terminal?.pending?.(typed.command, pane, true)
    }
    const answer = runAnswer({ pane, command: typed.command, outcome, ...(paneText !== undefined ? { paneText } : {}) })
    if (outcome.kind === "ended" && paneText !== undefined) ctx.terminal?.typed?.(typed.command)
    return {
      output: answer.output,
      title: `${typed.command}${answer.fact ? ` · ${answer.fact}` : ""}`,
      meta: { pane, state: outcome.kind, ...(answer.exit !== undefined ? { exit: answer.exit } : {}), ...(answer.fact ? { fact: answer.fact } : {}) },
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
    return { output: [waited, readResult(pane, out, lines)].filter(Boolean).join("\n"), title: `pane ${pane} · last ${lines} lines`, meta: { pane } }
  },
})
