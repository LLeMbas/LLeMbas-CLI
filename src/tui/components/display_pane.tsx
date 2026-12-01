import { readFileSync, statSync } from "node:fs"
import { basename, relative } from "node:path"
import { TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { createEffect, createMemo, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js"
import { MAX_PASTE_BYTES, sniffImage } from "../../project/image.ts"
import { imageSize } from "../../provider/tokens.ts"
import { absPath } from "../../tool/tool.ts"
import { useTui } from "../context.ts"
import {
  buildLiveSnapshot,
  DISPLAY_TABS,
  effectiveTab,
  extractBash,
  extractChanges,
  extractFiles,
  extractImages,
  fitImage,
  freshImage,
  imageProtocol,
  resolveIndex,
  type DisplayNavState,
  type DisplayTab,
  type ImageEntry,
} from "../displays.ts"
import { clipEnd, paneHints, tabCells, type TabSpec } from "../layout.ts"
import { num } from "../locale.ts"
import { filetypeOf } from "./messages.tsx"
import { contextWords } from "./status.tsx"

const TAB_NAMES: Record<DisplayTab, TabSpec["names"]> = {
  live: ["Live", "Live", "L"],
  files: ["Files", "Files", "F"],
  changes: ["Changes", "Chg", "C"],
  bash: ["Bash", "Bash", "B"],
  images: ["Images", "Img", "I"],
}

const PLAN_MARK: Record<string, string> = { todo: "☐", doing: "▸", done: "☑", dropped: "✗" }
const SOURCE_WORD: Record<ImageEntry["source"], string> = { viewed: "viewed", shown: "shown", attached: "attached" }

function toolStatusGlyph(status: string): string {
  if (status === "running") return "◐"
  if (status === "error") return "✗"
  if (status === "denied") return "⊘"
  return "✓"
}

const sizeWords = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)

/** A picture's bytes as they are on disk now, believed only by their own signature — or why it
 *  cannot be drawn. Nothing but these bytes ever goes to the terminal for a picture: no text of the
 *  model's, and no path or address handed on for something else to fetch. */
export function readPicture(path: string): { bytes: Uint8Array; size: number; px?: { width: number; height: number } } | { error: string; size?: number } {
  let size: number
  try {
    const st = statSync(path)
    if (!st.isFile()) return { error: "not a file" }
    size = st.size
  } catch {
    return { error: "no longer on disk" }
  }
  if (size > MAX_PASTE_BYTES) return { error: `over ${MAX_PASTE_BYTES / 1e6} MB — not drawn`, size }
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(readFileSync(path))
  } catch {
    return { error: "cannot be read", size }
  }
  if (!sniffImage(bytes)) return { error: "not a PNG, JPEG, GIF or WebP by its bytes", size }
  return { bytes, size, px: imageSize(bytes) }
}

/** The display pane. Every row has a known size: `width` and `height` are the pane's own cells
 *  (layout.ts), the header, tab bar, sub-header and key line are one or two rows each, and the body
 *  takes what is left. `zoomed`: it stands in the transcript's place on a narrow terminal. */
export function DisplayPane(p: {
  width: number
  height: number
  zoomed?: boolean
  nav: () => DisplayNavState
  onSelectTab: (tab: DisplayTab) => void
  scrollRef?: (r: ScrollBoxRenderable) => void
  /** The session's words for the header: its model, mode and effort; where it works; the month's spend. */
  session?: () => { model: string; mode: string; effort: string; where: string; spend: string }
}) {
  const { theme, view, app } = useTui()
  const renderer = useRenderer()
  const c = () => theme().colors

  // Tick while busy so elapsed times and live progress stay fresh.
  const [now, setNow] = createSignal(Date.now())
  createEffect(() => {
    if (view.state.phase === "idle" && !view.state.jobs.some((j) => j.state === "running")) return
    const t = setInterval(() => setNow(Date.now()), 500)
    onCleanup(() => clearInterval(t))
  })

  const files = createMemo(() => extractFiles(view.state.items))
  const changes = createMemo(() => extractChanges(view.state.items, view.state.pending))
  const bash = createMemo(() => extractBash(view.state.items))
  const images = createMemo(() => extractImages(view.state.items, (path) => absPath(path, app.engine.o.toolCtx as Parameters<typeof absPath>[1])))
  const hasProposed = createMemo(() => Boolean(view.state.pending?.preview?.diff))
  const hasFresh = createMemo(() => freshImage(view.state.items))
  const activeTab = createMemo(() => effectiveTab(p.nav(), hasProposed(), hasFresh()))
  const live = createMemo(() => buildLiveSnapshot(view.state, now()))

  const teamMembers = createMemo(() => {
    now()
    const tree = app.team.team.tree()
    return tree.filter((m) => m.manager !== null)
  })

  const fileIdx = () => resolveIndex(p.nav(), "files", files().length)
  const changeIdx = () => resolveIndex(p.nav(), "changes", changes().length)
  const bashIdx = () => resolveIndex(p.nav(), "bash", bash().length)
  const imageIdx = () => resolveIndex(p.nav(), "images", images().length)

  const currentFile = () => (fileIdx() >= 0 ? files()[fileIdx()] : undefined)
  const currentChange = () => (changeIdx() >= 0 ? changes()[changeIdx()] : undefined)
  const currentBash = () => (bashIdx() >= 0 ? bash()[bashIdx()] : undefined)
  const currentImage = () => (imageIdx() >= 0 ? images()[imageIdx()] : undefined)

  // ── sizes: everything below is derived from the pane's own width and height ──
  /** Columns inside the pane: its border (beside the transcript) and one column of padding each side. */
  const inner = () => Math.max(1, p.width - (p.zoomed ? 0 : 1) - 2)
  /** Two header rows where there is room for them, one on a short terminal. */
  const headRows = () => (p.height >= 16 ? 2 : 1)
  /** Rows the body has: the pane less its header, tab bar, sub-header and key line. */
  const bodyRows = () => Math.max(1, p.height - headRows() - 3)

  const cells = createMemo(() =>
    tabCells(
      inner(),
      DISPLAY_TABS.map((tab) => ({
        id: tab,
        names: TAB_NAMES[tab],
        count: tab === "live" ? 0 : tab === "files" ? files().length : tab === "changes" ? changes().length : tab === "bash" ? bash().length : images().length,
        mark: tab === "changes" && hasProposed() ? "●" : tab === "live" && view.state.phase !== "idle" ? "◉" : undefined,
      })),
    ),
  )

  const subHeader = (): { left: string; right: string; warn: boolean } => {
    const tab = activeTab()
    if (tab === "live") return { left: live().statusLine, right: p.nav().pinned ? "pinned" : "auto", warn: Boolean(live().waiting) }
    if (tab === "files") {
      const f = currentFile()
      if (!f) return { left: "No files read yet", right: "0/0", warn: false }
      return { left: `${f.title}${f.subtitle ? ` · ${f.subtitle}` : ""}`, right: `${fileIdx() + 1}/${files().length}`, warn: f.status === "error" || f.status === "denied" }
    }
    if (tab === "changes") {
      const ch = currentChange()
      if (!ch) return { left: "No file changes yet", right: "0/0", warn: false }
      return { left: `${ch.title}${ch.subtitle ? ` · ${ch.subtitle}` : ""}`, right: `${changeIdx() + 1}/${changes().length}`, warn: ch.status === "proposed" || ch.status === "error" || ch.status === "denied" }
    }
    if (tab === "images") {
      const im = currentImage()
      if (!im) return { left: "No pictures yet", right: "0/0", warn: false }
      return { left: `${basename(im.path)} · ${SOURCE_WORD[im.source]}`, right: `${imageIdx() + 1}/${images().length}`, warn: false }
    }
    const b = currentBash()
    if (!b) return { left: "No bash commands yet", right: "0/0", warn: false }
    return { left: `$ ${b.title}${b.subtitle ? ` · ${b.subtitle}` : ""}`, right: `${bashIdx() + 1}/${bash().length}`, warn: b.status === "error" || b.status === "denied" }
  }
  /** The counter's own columns; the rest of the row is the title's. */
  const rightWidth = () => Math.min(inner(), Bun.stringWidth(subHeader().right))
  const leftWidth = () => Math.max(0, inner() - rightWidth() - 1)

  // Diff width inside the body (its padding and the scrollbar's column taken off).
  const diffWidth = () => Math.max(8, inner() - 1)

  // ── the session header ──
  const head = () => p.session?.() ?? { model: "", mode: "", effort: "", where: "", spend: "" }
  const headLine = () => [head().model, head().mode, head().effort].filter(Boolean).join(" · ")
  const ctxLine = () => {
    const ctx = contextWords(view.state, true)
    const tokens = view.taskTokens().n
    void now()
    return [ctx.text, view.state.rate ? `${Math.round(view.state.rate)} tok/s` : "", view.state.phase !== "idle" && tokens ? `${num(tokens)} out` : "", head().spend, head().where].filter(Boolean).join(" · ")
  }
  const ctxColor = () => {
    const level = contextWords(view.state, true).level
    return level === "critical" ? c().statusCritical : level === "bad" ? c().statusBad : level === "warn" ? c().statusWarn : level === "good" ? c().statusGood : c().muted
  }

  // ── pictures ──
  const setting = () => app.loaded.config.images
  const [settingRev, setSettingRev] = createSignal(0)
  onCleanup(app.bus.on((e) => e.type === "setting" && e.key === "images" && setSettingRev((n) => n + 1)))
  const protocol = () => (settingRev(), imageProtocol(setting()))
  const picture = createMemo(() => {
    const im = activeTab() === "images" ? currentImage() : undefined
    return im ? { entry: im, ...readPicture(im.path) } : undefined
  })
  const [drawError, setDrawError] = createSignal<string>()
  createEffect(() => (picture(), setDrawError(undefined)))
  /** A cell's height over its width, from the terminal's pixel size when it said one. */
  const cellAspect = () => {
    const r = (renderer as unknown as { resolution?: { width: number; height: number } | null }).resolution
    const w = renderer.width
    const h = renderer.height
    return r && r.width > 0 && r.height > 0 && w > 0 && h > 0 ? r.height / h / (r.width / w) : 2
  }
  /** The picture's box: what the body leaves under its two lines of words, the aspect kept. */
  const box = () => {
    const pic = picture()
    const px = pic && "bytes" in pic ? pic.px : undefined
    return px ? fitImage(px, inner(), Math.max(1, bodyRows() - 3), cellAspect()) : { width: inner(), height: Math.max(1, bodyRows() - 3) }
  }
  /** A path as it reads from the project: inside it, from its root. */
  const shownPath = (path: string) => {
    const rel = relative(app.project.root, path)
    return rel && !rel.startsWith("..") ? rel : path
  }
  const pictureWords = () => {
    const pic = picture()
    if (!pic) return ""
    const px = "bytes" in pic && pic.px ? `${num(pic.px.width)}×${num(pic.px.height)}` : ""
    return [px, pic.size !== undefined ? sizeWords(pic.size) : "", "error" in pic ? pic.error : (drawError() ?? "")].filter(Boolean).join(" · ")
  }

  const rows = () => (
    <>
      {/* Session header */}
      <box height={headRows()} flexShrink={0} flexDirection="column" paddingLeft={1} paddingRight={1}>
        <text height={1} wrapMode="none" truncate fg={c().statusStrong}>
          {headLine() || " "}
        </text>
        <Show when={headRows() > 1}>
          <text height={1} wrapMode="none" fg={ctxColor()}>
            {clipEnd(ctxLine(), inner()) || " "}
          </text>
        </Show>
      </box>

      {/* Tab bar: one box per tab, each as wide as its label, so a click lands on a known cell */}
      <box height={1} flexShrink={0} flexDirection="row" gap={1} paddingLeft={1} paddingRight={1} backgroundColor={c().menu}>
        <For each={cells()}>
          {(cell) => {
            const tab = cell.id as DisplayTab
            const isActive = () => activeTab() === tab
            const waiting = () => tab === "changes" && hasProposed()
            return (
              <box width={cell.width} height={1} flexShrink={0} backgroundColor={isActive() ? (waiting() ? c().warn : c().accent) : c().menu} onMouseDown={() => p.onSelectTab(tab)}>
                <text wrapMode="none" fg={isActive() ? c().panel : waiting() ? c().warn : c().muted} attributes={isActive() ? TextAttributes.BOLD : 0}>
                  {cell.text}
                </text>
              </box>
            )
          }}
        </For>
      </box>

      {/* Sub-header: what is shown, and which of how many */}
      <box height={1} flexShrink={0} flexDirection="row" justifyContent="space-between" paddingLeft={1} paddingRight={1}>
        <box width={leftWidth()} height={1} flexShrink={0}>
          {/* A sentence is cut at its end; a path or a command keeps both ends. */}
          <text wrapMode="none" truncate fg={subHeader().warn ? c().warn : c().title}>
            {activeTab() === "live" ? clipEnd(subHeader().left, leftWidth()) : subHeader().left}
          </text>
        </box>
        <box width={rightWidth()} height={1} flexShrink={0}>
          <text wrapMode="none" fg={c().dim}>
            {subHeader().right}
          </text>
        </box>
      </box>

      {/* Body */}
      <Show
        when={activeTab() !== "images"}
        fallback={
          <box flexGrow={1} flexDirection="column" paddingLeft={1} paddingRight={1}>
            <Show
              when={picture()}
              fallback={
                <text fg={c().muted} wrapMode="word">
                  No pictures in this session yet: what view_image views, and images you attach with @, appear here.
                </text>
              }
            >
              <text height={1} wrapMode="none" truncate fg={c().text}>
                {shownPath(picture()!.entry.path)}
              </text>
              <text height={1} wrapMode="none" fg={"error" in picture()! || drawError() ? c().warn : c().muted}>
                {clipEnd(pictureWords(), inner()) || " "}
              </text>
              <Show
                when={protocol() && "bytes" in picture()! && !drawError()}
                fallback={
                  <text fg={c().muted} wrapMode="char">
                    {picture()!.entry.path}
                    {protocol() ? "" : "\n(pictures are off: images: off)"}
                  </text>
                }
              >
                <box height={1} flexShrink={0} />
                <image
                  source={(picture() as { bytes: Uint8Array }).bytes}
                  width={box().width}
                  height={box().height}
                  flexShrink={0}
                  fit="fit"
                  protocol={protocol()!}
                  onError={(e: unknown) => setDrawError(`not drawn: ${e instanceof Error ? e.message : String(e)}`.split("\n")[0]!)}
                />
              </Show>
            </Show>
          </box>
        }
      >
        <scrollbox
          ref={(r: ScrollBoxRenderable) => p.scrollRef?.(r)}
          flexGrow={1}
          scrollX={false}
          stickyScroll={activeTab() === "bash"}
          stickyStart={activeTab() === "bash" ? "bottom" : "top"}
          viewportOptions={{ paddingLeft: 1, paddingRight: 1 }}
          verticalScrollbarOptions={{ trackOptions: { backgroundColor: c().panel, foregroundColor: c().dim } }}
        >
          <Switch>
            <Match when={activeTab() === "live"}>
              <box flexDirection="column" gap={1}>
                {/* Waiting banner */}
                <Show when={live().waiting}>
                  <box border borderStyle="rounded" borderColor={c().warn} paddingLeft={1} paddingRight={1} flexDirection="column">
                    <text fg={c().warn} attributes={TextAttributes.BOLD} wrapMode="word">
                      {`Waiting: ${live().waiting!.title}`}
                    </text>
                    <text fg={c().text} wrapMode="word">
                      {live().waiting!.detail}
                    </text>
                  </box>
                </Show>

                {/* Currently running tools */}
                <Show when={live().activeTools.length > 0}>
                  <box flexDirection="column">
                    <text fg={c().accent} attributes={TextAttributes.BOLD}>
                      Running now
                    </text>
                    <For each={live().activeTools}>
                      {(t) => (
                        <box flexDirection="column" paddingLeft={1}>
                          <text wrapMode="word">
                            <span style={{ fg: c().accent }}>◐ </span>
                            <span style={{ fg: c().label }}>{t.name}</span>
                            <span style={{ fg: c().text }}>{t.title ? ` ${t.title}` : ""}</span>
                          </text>
                          <For each={t.children ?? []}>
                            {(ch) => (
                              <text wrapMode="none" truncate>
                                <span style={{ fg: c().dim }}>{"  ↳ "}</span>
                                <span style={{ fg: c().label }}>{ch.name}</span>
                                <span style={{ fg: ch.isError ? c().error : c().muted }}>{ch.title ? ` ${ch.title}` : ""}</span>
                              </text>
                            )}
                          </For>
                        </box>
                      )}
                    </For>
                  </box>
                </Show>

                {/* Live thinking preview */}
                <Show when={live().thinkingTail}>
                  <box flexDirection="column">
                    <text fg={c().reasoning} attributes={TextAttributes.BOLD}>
                      {live().thinkingStreaming ? "Thinking live" : "Last thought"}
                    </text>
                    <box paddingLeft={1}>
                      <text fg={c().reasoning} attributes={TextAttributes.ITALIC} wrapMode="word">
                        {live().thinkingTail}
                      </text>
                    </box>
                  </box>
                </Show>

                {/* Active plan */}
                <Show when={live().plan}>
                  <box flexDirection="column">
                    <text fg={c().label} attributes={TextAttributes.BOLD} wrapMode="none" truncate>
                      {live().plan!.head}
                    </text>
                    <For each={live().plan!.lines}>
                      {(line) => (
                        <text wrapMode="word" fg={line.status === "doing" ? c().accent : line.status === "done" ? c().dim : c().text}>
                          {`  ${PLAN_MARK[line.status] ?? "•"} ${line.text}`}
                        </text>
                      )}
                    </For>
                  </box>
                </Show>

                {/* Subagents & background jobs */}
                <Show when={live().jobs.length > 0 || teamMembers().length > 0}>
                  <box flexDirection="column">
                    <text fg={c().info} attributes={TextAttributes.BOLD}>
                      Agents & jobs
                    </text>
                    <For each={teamMembers()}>
                      {(m) => (
                        <text wrapMode="none" truncate>
                          <span style={{ fg: m.state === "working" ? c().accent : c().dim }}>{"  ● "}</span>
                          <span style={{ fg: c().label }}>{m.name}</span>
                          <span style={{ fg: c().muted }}>{` (${m.role}) · ${m.state}`}</span>
                        </text>
                      )}
                    </For>
                    <For each={live().jobs}>
                      {(j) => (
                        <text wrapMode="none" truncate>
                          <span style={{ fg: j.state === "running" ? c().accent : j.state === "error" ? c().error : c().dim }}>
                            {"  "}
                            {j.state === "running" ? "◐" : j.state === "error" ? "✗" : "✓"}{" "}
                          </span>
                          <span style={{ fg: c().label }}>{j.id}</span>
                          <span style={{ fg: c().text }}>{` ${j.label}`}</span>
                          <span style={{ fg: c().dim }}>{` · ${j.detail}`}</span>
                        </text>
                      )}
                    </For>
                  </box>
                </Show>

                {/* Recent tool activity */}
                <Show when={live().recentTools.length > 0}>
                  <box flexDirection="column">
                    <text fg={c().title} attributes={TextAttributes.BOLD}>
                      Recent activity
                    </text>
                    <For each={live().recentTools}>
                      {(t) => (
                        <text wrapMode="none" truncate>
                          <span style={{ fg: t.status === "error" ? c().error : t.status === "denied" ? c().warn : c().statusGood }}>{`  ${toolStatusGlyph(t.status)} `}</span>
                          <span style={{ fg: c().label }}>{t.name}</span>
                          <span style={{ fg: c().text }}>{t.title ? ` ${t.title}` : ""}</span>
                          <span style={{ fg: c().dim }}>{t.detail ? ` · ${t.detail}` : ""}</span>
                        </text>
                      )}
                    </For>
                  </box>
                </Show>

                {/* Latest preview */}
                <Show when={live().latestPreview && live().activeTools.length === 0}>
                  <box flexDirection="column">
                    <text fg={c().muted} attributes={TextAttributes.BOLD} wrapMode="none" truncate>
                      {`Latest ${live().latestPreview!.kind}: ${live().latestPreview!.title}`}
                    </text>
                    <box paddingLeft={1}>
                      <text fg={c().muted} wrapMode="char">
                        {live().latestPreview!.body}
                      </text>
                    </box>
                  </box>
                </Show>

                <Show when={!live().waiting && live().activeTools.length === 0 && !live().thinkingTail && !live().plan && live().jobs.length === 0 && live().recentTools.length === 0}>
                  <text fg={c().muted} wrapMode="word">
                    Live agent activity, thinking, files read, diffs, command output and pictures appear here as the agent works.
                  </text>
                </Show>
              </box>
            </Match>

            <Match when={activeTab() === "files"}>
              <Show when={currentFile()} fallback={<text fg={c().muted}>No files read in this session yet.</text>}>
                <text fg={c().text} wrapMode="char">
                  {currentFile()!.body}
                </text>
              </Show>
            </Match>

            <Match when={activeTab() === "changes"}>
              <Show when={currentChange()} fallback={<text fg={c().muted}>No file changes in this session yet.</text>}>
                <box flexDirection="column">
                  <Show when={currentChange()!.status === "proposed"}>
                    <text fg={c().warn} attributes={TextAttributes.BOLD} wrapMode="word">
                      Proposed change — waiting for your answer
                    </text>
                  </Show>
                  <Show
                    when={currentChange()!.diff.includes("@@") || currentChange()!.diff.includes("--- ")}
                    fallback={
                      <text fg={c().text} wrapMode="char">
                        {currentChange()!.diff}
                      </text>
                    }
                  >
                    <diff
                      width={diffWidth()}
                      diff={currentChange()!.diff}
                      view="unified"
                      filetype={filetypeOf(currentChange()!.diff)}
                      showLineNumbers
                      wrapMode="char"
                      fg={c().text}
                      addedBg={c().diffAddedBg}
                      removedBg={c().diffRemovedBg}
                      contextBg={c().diffContextBg}
                      addedSignColor={c().diffAddedSign}
                      removedSignColor={c().diffRemovedSign}
                      lineNumberFg={c().lineNumber}
                      lineNumberBg={c().diffContextBg}
                    />
                  </Show>
                </box>
              </Show>
            </Match>

            <Match when={activeTab() === "bash"}>
              <Show when={currentBash()} fallback={<text fg={c().muted}>No bash commands run in this session yet.</text>}>
                <box flexDirection="column" gap={1}>
                  <text fg={c().accent} wrapMode="char">
                    {`$ ${currentBash()!.command}`}
                  </text>
                  <text fg={currentBash()!.status === "error" ? c().error : c().text} wrapMode="char">
                    {currentBash()!.output}
                  </text>
                </box>
              </Show>
            </Match>
          </Switch>
        </scrollbox>
      </Show>

      {/* Key line */}
      <box height={1} flexShrink={0} paddingLeft={1} paddingRight={1} backgroundColor={c().menu}>
        <text fg={c().dim} wrapMode="none">
          {paneHints(inner(), p.zoomed) || " "}
        </text>
      </box>
    </>
  )
  // In the transcript's place it has no border: the column is its own. (A border colour alone
  // would draw one, so the two boxes are written out.)
  if (p.zoomed)
    return (
      <box width={p.width} height={p.height} flexShrink={0} flexDirection="column" backgroundColor={c().panel}>
        {rows()}
      </box>
    )
  return (
    <box width={p.width} height={p.height} flexShrink={0} flexDirection="column" border={["left"]} borderColor={hasProposed() ? c().warn : c().border} backgroundColor={c().panel}>
      {rows()}
    </box>
  )
}
