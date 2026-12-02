// The TUI's hook-up of the terminal's bars (harness/acp.md, *A terminal as the client*): in a
// LLeMbas terminal, with standard output a terminal and no multiplexer in between, the session's
// state is published as user vars through the renderer's own output, and emptied on the way out.
import type { App } from "../app.ts"
import { levelLabel } from "../provider/effort.ts"
import { StatePublisher } from "./uservars.ts"

interface RawOut {
  isDestroyed?: boolean
  writeOut?: (s: string) => void
}

/** Start publishing, or undefined where nothing is published. `stop` empties the vars: through
 *  the renderer while it lives, else straight to the terminal it gave back. */
export function publishState(app: App, renderer: unknown, out: { isTTY?: boolean; write(s: string): unknown } = process.stdout, display?: { ask(): string; asking?(): boolean }): { stop(): void; poke(): void } | undefined {
  const env = app.terminal?.env
  if (!env || env.multiplexed || !out.isTTY) return undefined
  const r = renderer as RawOut
  const write = (bytes: string) => {
    // Through the renderer while it draws, so the sequence is not cut into a frame.
    if (r.writeOut && !r.isDestroyed) r.writeOut(bytes)
    else out.write(bytes)
  }
  const pub = new StatePublisher(
    {
      session: () => app.engine.sessionId,
      title: () => {
        const id = app.engine.sessionId
        return id ? app.store?.session(id)?.title : undefined
      },
      model: () => app.engine.model.ref,
      mode: () => app.engine.mode,
      effort: () => levelLabel(app.engine.model, app.engine.effort),
      atPrompt: () => app.terminal?.atPrompt === true,
      // The account's month, as the status bar reads it.
      spend: () => import("../lembas/personal.ts").then((m) => m.accountUsage(5000).then((u) => m.spendLabel(u?.usage))),
      // The terminal's display: it takes a question whenever it is up, and says what it asks.
      ...(display ? { atPrompt: () => true, ask: display.ask, ...(display.asking ? { asking: display.asking } : {}) } : {}),
    },
    write,
  )
  if (app.terminal) {
    app.terminal.onPrompt = () => pub.poke()
    // A command placed at the person's prompt, or settled: `lembas_ask` and the state change.
    const before = app.terminal.onPlaced
    app.terminal.onPlaced = () => (before?.(), pub.poke())
  }
  pub.start(app.bus)
  return { stop: () => pub.stop(write), poke: () => pub.poke() }
}
