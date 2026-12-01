// `/terminal-context <file>` (harness/acp.md, *A terminal as the client*): the LLeMbas terminal
// types this line into the TUI when the person sends it something from a pane. Listed only in
// such a terminal; anywhere else the TUI has no such command, as before.
import type { App } from "../app.ts"
import { TerminalContextError } from "./context.ts"
import { terminalEnv } from "./env.ts"

interface Ctx {
  app: App
  view: { info(text: string, level?: "info" | "success" | "warn" | "error"): void }
}

export interface TerminalCommand {
  name: string
  args: string
  description: string
  run(c: Ctx, arg: string): void
}

/** Read the file (once; it is removed) and say the transcript's one line, or why it is not used. */
export function receiveContext(c: Ctx, arg: string): void {
  const t = c.app.terminal
  if (!t) return c.view.info("terminal context is for a session started in a LLeMbas terminal", "warn")
  try {
    c.view.info(t.receive(arg, { next: true }))
  } catch (e) {
    if (!(e instanceof TerminalContextError)) throw e
    c.view.info(e.message, "warn")
  }
}

/** The commands a LLeMbas terminal adds; none outside one. */
export function terminalCommands(env: Record<string, string | undefined> = process.env): TerminalCommand[] {
  if (!terminalEnv(env)) return []
  return [
    {
      name: "terminal-context",
      args: "<file>",
      description: "attach what your terminal showed (a file it wrote; read once and removed) to your next message",
      run: receiveContext,
    },
  ]
}
