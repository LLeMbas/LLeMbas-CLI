// The terminal's display (harness/acp.md, *The terminal's display*): what a LLeMbas terminal
// shows of the agent in a pane beside the person's shell. No prompt box, no status bar, no menu:
// a header line, the conversation, one row per tool call, a card when something is asked. Input
// is what the terminal writes to this pane (src/terminal/input.ts), never a box.
//
// Every row is one line of a width that is known — the pane's columns less the row's indent —
// so nothing lines up by the length of a text.
import { StringDecoder } from "node:string_decoder"
import { createCliRenderer, type ScrollBoxRenderable } from "@opentui/core"
import { render, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { createApp, type App } from "../app.ts"
import { Bus } from "../bus/index.ts"
import { ConfigError, loadConfig } from "../config/load.ts"
import type { Mode } from "../config/schema.ts"
import { LOOP } from "../harness.ts"
import { ModelError } from "../provider/index.ts"
import { Store } from "../session/store.ts"
import type { TerminalContext } from "../terminal/context.ts"
import type { TerminalEnv } from "../terminal/env.ts"
import type { Scroll } from "../terminal/input.ts"
import { displayModel, terminalModelsFor } from "../terminal/models.ts"
import { createSurface, headerLine, MODEL_META, rowText, toolRow, type Surface } from "../terminal/surface.ts"
import { publishState } from "../terminal/tui.ts"
import { contextPercent, stateOf } from "../terminal/uservars.ts"
import { setWindowSession, windowSession } from "../terminal/windows.ts"
import { ItemRow } from "./components/messages.tsx"
import { PlanPanel } from "./components/plan.tsx"
import { TuiContext, useTui, type Ctx } from "./context.ts"
import { clipEnd } from "./layout.ts"
import { createView, type Item, type View } from "./state.ts"
import { loadTheme, markdownStyle, paintBackground, reasoningStyle, type Theme } from "./theme.ts"
import { undrawn } from "./transcript.ts"

const X = LOOP.terminal.surface.texts
const PX = LOOP.terminal.place.texts

export interface SurfaceOptions {
  cwd: string
  /** The terminal window this display belongs to. */
  window: string
  pane?: number
  /** A quick switch of the model for this start. */
  model?: string
  mode?: "manual" | "auto"
  /** Begin a new conversation for the window. */
  fresh?: boolean
  terminal: TerminalEnv
  terminalContext?: TerminalContext
  /** The sentence a context named on the command line was refused with: said, and the display runs. */
  contextRefused?: string
  store?: Store | false
  /** false: the conversation is named from its first question only (tests). */
  modelTitles?: false
}

/** Open the window's conversation — carried on, or a new one — as the display's session. */
export function openSurface(o: SurfaceOptions, view: View, bus: Bus): { app: App; resumed: boolean } {
  const store = o.store === false ? undefined : (o.store ?? new Store())
  const known = o.fresh ? undefined : windowSession(o.window)
  const existing = known && store?.session(known) ? known : undefined
  let quick = o.model
  // A conversation carries on with the model it was switched to.
  if (!quick && existing) quick = store?.meta<string>(existing, MODEL_META) ?? undefined
  const base = { cwd: o.cwd, asker: view.asker, bus, terminal: o.terminal, surface: { ...(o.pane !== undefined ? { pane: o.pane } : {}) }, kind: "display" as const, snapshots: false as const, store: store ?? (false as const), ...(o.mode ? { mode: o.mode as Mode } : {}), ...(o.modelTitles === false ? { modelTitles: false as const } : {}) }
  const make = (model: string | undefined) => createApp({ ...base, ...(model ? { model } : {}), ...(existing ? { resuming: existing } : {}) })
  let app: App
  // The terminal's own chat model (acp.md, *The terminal's two models*): asked of an app that
  // knows what the login serves, so one that has gone is passed over.
  let served: string[] = []
  try {
    served = loadConfig().refs.map((r) => r.ref)
  } catch {}
  const pick = displayModel({ quick, choice: terminalModelsFor(o.cwd).main_model, served })
  try {
    app = make(pick.model)
  } catch (e) {
    if (!(e instanceof ModelError) || !pick.model) throw e
    // A quick switch the login does not serve: what a new session starts on.
    app = make(undefined)
  }
  if (existing) {
    view.load(app.resume(existing), app.engine.storedEnd())
    view.info(X.resumed)
  } else if (o.model && app.store && app.engine.sessionId) app.store.setMeta(app.engine.sessionId, MODEL_META, app.engine.model.ref)
  if (app.engine.sessionId) setWindowSession(o.window, app.engine.sessionId)
  if (o.terminalContext && app.terminal) view.info(app.terminal.accept(o.terminalContext, { next: true }))
  if (o.contextRefused) view.info(o.contextRefused, "warn")
  return { app, resumed: existing !== undefined }
}

function ToolRow(p: { item: Extract<Item, { kind: "tool" }>; width: () => number; placed: () => string | undefined }) {
  const { theme } = useTui()
  const c = () => theme().colors
  const row = createMemo(() => toolRow(p.item, p.width(), p.placed() !== undefined && p.placed() === String((p.item.args as { command?: unknown } | undefined)?.command ?? "").trim()))
  const text = createMemo(() => rowText(row(), p.width()))
  const tone = () => (row().tone === "bad" ? c().error : row().tone === "warn" ? c().warn : row().tone === "run" ? c().accent : c().dim)
  return (
    <box flexDirection="column" height={p.item.note && p.item.status !== "done" ? 2 : 1} flexShrink={0}>
      <text wrapMode="none" height={1}>
        <span style={{ fg: p.item.name === "terminal_run" ? c().accent : c().label }}>{text().left.slice(0, 2)}</span>
        <span style={{ fg: c().text }}>{text().left.slice(2)}</span>
        <span style={{ fg: tone() }}>{text().right}</span>
      </text>
      <Show when={p.item.note && p.item.status !== "done"}>
        <text wrapMode="none" height={1} fg={p.item.status === "denied" ? c().warn : c().error}>
          {`  ${clipEnd(p.item.note ?? "", Math.max(1, p.width() - 2))}`}
        </text>
      </Show>
    </box>
  )
}


/** What is asked: an approval or a question, with the keys that answer it. A stack, not a row:
 *  each part wraps inside the card's own width. */
function AskCard(p: { surface: Surface; view: View; width: () => number; rev: () => number }) {
  const { theme } = useTui()
  const c = () => theme().colors
  const pending = () => p.view.state.pending
  const q = () => (p.rev(), p.view.state.question ? p.surface.question() : undefined)
  const inner = () => Math.max(8, p.width() - 2)
  return (
    <Show when={pending() || q()}>
      <box flexDirection="column" flexShrink={0} border={["left"]} borderColor={c().warn} paddingLeft={1} width={p.width()}>
        <Show when={pending()}>
          <text fg={c().label} wrapMode="none" height={1}>
            {clipEnd(`allow ${pending()!.tool}?`, inner())}
          </text>
          <box maxHeight={6} overflow="hidden">
            <text fg={c().text} wrapMode="word">
              {pending()!.request.command !== undefined ? `$ ${pending()!.request.command}` : pending()!.request.patterns.join(" ")}
            </text>
          </box>
          <Show when={pending()!.purpose}>
            <box maxHeight={4} overflow="hidden">
              <text fg={c().muted} wrapMode="word">
                {pending()!.purpose}
              </text>
            </box>
          </Show>
          <box maxHeight={3} overflow="hidden">
            <text fg={c().dim} wrapMode="word">
              {pending()!.decision.reason}
            </text>
          </box>
        </Show>
        <Show when={!pending() && q()}>
          <text fg={c().label} wrapMode="none" height={1}>
            {clipEnd(`${q()!.q.header}${q()!.total > 1 ? ` (${q()!.at + 1}/${q()!.total})` : ""}`, inner())}
          </text>
          <box maxHeight={6} overflow="hidden">
            <text fg={c().text} wrapMode="word">
              {q()!.q.question}
            </text>
          </box>
          <For each={q()!.q.options.slice(0, 9)}>
            {(opt, i) => (
              <text wrapMode="none" height={1}>
                <span style={{ fg: c().accent }}>{`${i() + 1} `}</span>
                <span style={{ fg: c().text }}>{clipEnd(`${opt.label}${opt.recommended ? " (recommended)" : ""}${opt.description ? ` — ${opt.description}` : ""}`, Math.max(1, inner() - 2))}</span>
              </text>
            )}
          </For>
        </Show>
        <text fg={c().accent} wrapMode="word">
          {(p.rev(), p.surface.hint())}
        </text>
      </box>
    </Show>
  )
}

/** A command at the person's prompt, while a call waits for them: what stands there and what
 *  they can do with it. Two lines of the card's own width; nothing to answer here. */
function PlacedCard(p: { command: () => string | undefined; width: () => number }) {
  const { theme } = useTui()
  const c = () => theme().colors
  const inner = () => Math.max(8, p.width() - 2)
  return (
    <Show when={p.command() !== undefined}>
      <box flexDirection="column" flexShrink={0} border={["left"]} borderColor={c().accent} paddingLeft={1} width={p.width()}>
        <text fg={c().text} wrapMode="none" height={1}>
          {clipEnd(PX.card.replace("{{command}}", p.command() ?? ""), inner())}
        </text>
        <text fg={c().accent} wrapMode="word">
          {PX.hint}
        </text>
      </box>
    </Show>
  )
}

export function SurfaceRoot(p: { app: App; view: View; theme: Theme; window: string; onQuit: () => void; onSurface?: (s: Surface) => void }) {
  const renderer = useRenderer()
  const { app, view } = p
  const theme = () => p.theme
  createEffect(() => paintBackground(renderer, theme(), app.loaded.config.theme_background))
  const md = createMemo((prev?: ReturnType<typeof markdownStyle>) => (prev?.destroy(), markdownStyle(theme())))
  const thought = createMemo((prev?: ReturnType<typeof reasoningStyle>) => (prev?.destroy(), reasoningStyle(theme())))
  const dims = useTerminalDimensions()
  const [rev, setRev] = createSignal(0)
  const refresh = () => setRev((n) => n + 1)
  app.bus.on((e) => (e.type === "mode" || e.type === "done" || e.type === "session" || e.type === "setting" || e.type === "model") && refresh())
  // A command placed at the prompt, or settled: the row, the card and the header say so.
  if (app.terminal) {
    const before = app.terminal.onPlaced
    app.terminal.onPlaced = () => (before?.(), refresh())
  }
  let scroll: ScrollBoxRenderable | undefined
  const page = () => Math.max(1, dims().height - 4)
  const scrollBy = (how: Scroll) => {
    if (!scroll) return
    if (how === "home") scroll.scrollTo(0)
    else if (how === "end") scroll.scrollTo(scroll.scrollHeight)
    else scroll.scrollBy(how === "up" ? -1 : how === "down" ? 1 : how === "page_up" ? -page() : page())
  }
  const surface = createSurface(app, view, { window: p.window, quit: p.onQuit, scroll: scrollBy })
  surface.onChange(refresh)
  p.onSurface?.(surface)
  // The transcript's column: the pane, less the scrollbox's own padding and bar.
  const width = () => Math.max(10, dims().width - 2)
  const ctx: Ctx = { app, view, theme, md, thought, dims: () => ({ width: width(), height: dims().height }), compact: () => true }
  const header = () => {
    rev()
    const now = view.state.now
    const asking = view.state.pending || view.state.question || surface.placedWaiting() !== undefined
    return headerLine(
      {
        model: app.engine.model.ref,
        mode: app.engine.mode,
        state: asking ? "asking" : stateOf(view.state.phase === "idle" ? null : (now?.phase ?? "queued")),
        percent: contextPercent(view.state.used ?? (view.state.usage ? view.state.usage.input + view.state.usage.output : undefined), view.state.context),
      },
      dims().width,
    )
  }
  const items = () => view.state.items.filter((it) => !(it.kind === "tool" && undrawn(it.name)))
  onCleanup(() => {
    md().destroy()
    thought().destroy()
  })
  return (
    <TuiContext.Provider value={ctx}>
      <box flexDirection="column" width={dims().width} height={dims().height}>
        <text height={1} flexShrink={0} wrapMode="none" fg={theme().colors.label} bg={theme().colors.panel}>
          {header()}
        </text>
        <scrollbox
          ref={(r: ScrollBoxRenderable) => (scroll = r)}
          flexGrow={1}
          stickyScroll
          stickyStart="bottom"
          viewportOptions={{ paddingRight: 1 }}
          verticalScrollbarOptions={{ trackOptions: { backgroundColor: theme().colors.panel, foregroundColor: theme().colors.dim } }}
        >
          <Show when={!items().length}>
            <box paddingLeft={1} paddingTop={1} width={width()}>
              <text fg={theme().colors.muted} wrapMode="word">
                {X.empty}
              </text>
            </box>
          </Show>
          <For each={items()}>
            {(item) => (
              <box id={`row-${item.id}`} flexDirection="column" flexShrink={0} width={width()}>
                <Show when={item.kind === "tool"} fallback={<ItemRow item={item} compact />}>
                  <ToolRow item={item as Extract<Item, { kind: "tool" }>} width={width} placed={() => (rev(), surface.placedWaiting())} />
                </Show>
              </box>
            )}
          </For>
        </scrollbox>
        <box flexShrink={0} flexDirection="column" width={dims().width}>
          <PlanPanel />
          <PlacedCard command={() => (rev(), view.state.pending || view.state.question ? undefined : surface.placedWaiting())} width={() => dims().width} />
          <AskCard surface={surface} view={view} width={() => dims().width} rev={rev} />
        </box>
      </box>
    </TuiContext.Provider>
  )
}

/** `lembas terminal`: returns the exit status when the display is closed. */
export async function runSurface(o: SurfaceOptions, hold: { release(): void }): Promise<number> {
  const bus = new Bus()
  const view = createView(bus)
  let opened: { app: App; resumed: boolean }
  try {
    opened = openSurface(o, view, bus)
  } catch (e) {
    hold.release()
    if (e instanceof ModelError || e instanceof ConfigError) {
      process.stderr.write(`lembas terminal: ${e.message}\n`)
      return LOOP.terminal.surface.exit.error
    }
    throw e
  }
  const { app } = opened
  const { theme, warning } = loadTheme(app.loaded.config.theme, app.loaded.config.icons)
  if (warning) view.info(warning, "warn")
  const renderer = await createCliRenderer({ exitOnCtrlC: false, targetFps: 30, autoFocus: false, useMouse: app.loaded.config.mouse !== false })
  let done: () => void
  const finished = new Promise<void>((r) => (done = r))
  let surface: Surface | undefined
  let published: { stop(): void; poke(): void } | undefined
  let closing = false
  let placedTimer: ReturnType<typeof setInterval> | undefined
  const quit = () => {
    if (closing) return
    closing = true
    if (placedTimer) clearInterval(placedTimer)
    // The turn ends cleanly: the request is closed, a waiting call is given up. What was typed
    // into the person's pane runs on there.
    try {
      app.engine.cancel()
    } catch {}
    process.stdin.off("data", onData)
    published?.stop()
    if (!renderer.isDestroyed) renderer.destroy()
    done()
  }
  // What the terminal writes to this pane, as it arrives: whole reads, so that a command line
  // that came in one write can be told from keys typed one by one.
  const decoder = new StringDecoder("utf8")
  const onData = (chunk: Buffer | string) => {
    const text = typeof chunk === "string" ? chunk : decoder.write(chunk)
    if (text && !closing) surface?.feed(text)
  }
  process.stdin.on("data", onData)
  renderer.once("destroy", () => quit())
  process.once("SIGHUP", quit)
  process.once("SIGTERM", quit)
  const fatal = (e: unknown) => {
    published?.stop()
    if (!renderer.isDestroyed) renderer.destroy()
    hold.release()
    process.stderr.write(`lembas terminal: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`)
    process.exit(LOOP.terminal.surface.exit.error)
  }
  process.on("uncaughtException", fatal)
  process.on("unhandledRejection", fatal)
  try {
    await render(
      () => (
        <SurfaceRoot
          app={app}
          view={view}
          theme={theme}
          window={o.window}
          onQuit={quit}
          onSurface={(s) => {
            surface = s
            published = publishState(app, renderer, process.stdout, { ask: () => s.ask(), asking: () => s.placedWaiting() !== undefined })
            // What became of a command left at the person's prompt is looked for once a second.
            placedTimer = setInterval(() => !closing && s.tick(), 1000)
            placedTimer.unref?.()
            // What is asked changes with the cards, not with a bus event.
            createEffect(() => (view.state.pending, view.state.question, published?.poke()))
          }}
        />
      ),
      renderer,
    )
  } catch (e) {
    fatal(e)
  }
  await finished
  published?.stop()
  hold.release()
  // A conversation nobody said anything in is not kept.
  try {
    app.discardIfEmpty()
    await Promise.race([app.close().catch(() => {}), Bun.sleep(3000)])
  } catch {}
  return LOOP.terminal.surface.exit.closed
}
