// terminal_run and terminal_read (harness/tools/, acp.md *A terminal as the client*): type a
// command into the pane the person showed, and read that pane. Offered in a LLeMbas terminal
// only; the main agent's alone.
import { z } from "zod"
import { described, LOOP, TOOL_SPECS } from "../harness.ts"
import { fillPrompt } from "../prompt/fill.ts"
import { PaneError, readArgv, readLines, readResult, runProgram, sendArgv, typedCommand } from "../terminal/pane.ts"
import { absPath, defineTool, ToolError, type ToolContext } from "./tool.ts"

const T = LOOP.terminal.tools

/** The pane and the program, or the spec's sentence: the engine answers `unavailable` before a
 *  call gets here, so this is the case of a pane that went between the check and the call. */
function target(ctx: ToolContext, tool: "terminal_run" | "terminal_read") {
  const t = ctx.terminal
  const shown = t?.pane()
  if (!t?.executable || !shown) throw new ToolError(TOOL_SPECS[tool]!.unavailable!)
  return { executable: t.executable, ...shown }
}

export const terminalRunTool = defineTool({
  ...described("terminal_run"),
  purpose: "why",
  access: "terminal_run",
  requires: "terminal",
  schema: z.object({ command: z.string(), why: z.string() }),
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
    const { argv, stdin } = sendArgv(executable, pane, typed.command)
    try {
      await runProgram({ argv, stdin, what: "send-text", signal: ctx.signal })
    } catch (e) {
      if (e instanceof PaneError) throw new ToolError(e.message)
      throw e
    }
    return { output: fillPrompt(T.texts.typed, { pane: String(pane), command: typed.command }), title: `${typed.command} · typed into pane ${pane}`, meta: { pane } }
  },
})

export const terminalReadTool = defineTool({
  ...described("terminal_read", { lines: String(T.read_lines_default), lines_max: String(T.read_lines_max) }),
  access: "terminal_read",
  requires: "terminal",
  schema: z.object({ lines: z.number().int().min(1).max(T.read_lines_max).optional() }),
  permission: (_a, ctx) => {
    const shown = ctx.terminal?.pane()
    return { permission: "terminal_read", class: "read", patterns: [shown ? `pane ${shown.pane}` : "pane"] }
  },
  async run(a, ctx) {
    const { executable, pane } = target(ctx, "terminal_read")
    const lines = readLines(a.lines)
    let out: string
    try {
      out = await runProgram({ argv: readArgv(executable, pane, lines).argv, what: "get-text", signal: ctx.signal })
    } catch (e) {
      if (e instanceof PaneError) throw new ToolError(e.message)
      throw e
    }
    return { output: readResult(pane, out, lines), title: `pane ${pane} · last ${lines} lines`, meta: { pane } }
  },
})
