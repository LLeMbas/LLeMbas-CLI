import { TextAttributes } from "@opentui/core"
import { createEffect, createMemo, createSignal, For, Index, Match, onCleanup, Show, Switch } from "solid-js"
import { duration } from "../../duration.ts"
import { estimateTokens } from "../../provider/tokens.ts"
import { useTui } from "../context.ts"
import type { Item } from "../state.ts"
import { clipDiff } from "../diffclip.ts"
import { callTitle, diffCounts } from "../../session/display.ts"
import { num } from "../locale.ts"
import { NOTICES } from "../notices.ts"
import { pageNote, splitPages } from "../../pages/fence.ts"
import { callAfter, groupRounds, liveCall, patchStats, roundLine, roundTrouble, summarize, undrawn, type Round } from "../transcript.ts"
import { clipEnd } from "../layout.ts"
import { keepBrackets, steadyMarkdown } from "../steady.ts"

/** A row's id in the scrollbox, so the same place can be found again when the view changes. */
export const rowId = (id: string) => `row-${id}`

const FILETYPES: Record<string, string> = { ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", mjs: "javascript", md: "markdown", zig: "zig" }
export const filetypeOf = (diff: string) => FILETYPES[/^\+\+\+ \S*\.(\w+)/m.exec(diff)?.[1] ?? ""]

const BAR = { vertical: "▎", topLeft: "", topRight: "", bottomLeft: "", bottomRight: "", horizontal: "", topT: "", bottomT: "", leftT: "", rightT: "", cross: "" }

/** What the person sent: a shaded block with a bar in the prompt's colour, drawn as markdown as a
 *  reply is — the prompt and the reply are told apart by the block, never by one showing its marks. */
function UserMessage(p: { item: Extract<Item, { kind: "user" }> }) {
  const { theme, md } = useTui()
  const c = () => theme().colors
  return (
    <box marginTop={1} flexShrink={0} border={["left"]} borderColor={c().userBar} customBorderChars={BAR as never} backgroundColor={c().panel} paddingLeft={1} paddingRight={1} flexDirection="column">
      <Show when={p.item.mid}>
        <text fg={c().dim} wrapMode="none" truncate>
          ↳ sent while it worked
        </text>
      </Show>
      <markdown content={keepBrackets(p.item.text.trim())} syntaxStyle={md()} fg={c().text} bg={c().panel} conceal />
    </box>
  )
}

/** A reply as markdown, after the reply's mark — except a finished page fence (harness pages.md):
 *  a terminal cannot show a page, so the note stands in its place, with where the page was saved
 *  (state.ts); while it still streams it is the code block it is so far. While it streams it is
 *  drawn steady (steady.ts): nothing half-read shows marks that would vanish a moment later. */
function AssistantMessage(p: { item: Extract<Item, { kind: "assistant" }> }) {
  const { theme, md } = useTui()
  const c = () => theme().colors
  const drawn = (text: string, streaming: boolean) => keepBrackets(streaming ? steadyMarkdown(text) : text).trim()
  const segments = () => (p.item.text.includes("```") || p.item.text.includes("~~~") ? splitPages(p.item.text) : [])
  const whole = () => !segments().some((s) => s.kind === "page")
  return (
    <box marginTop={1} flexDirection="row" flexShrink={0}>
      <text fg={c().title} width={2} flexShrink={0} wrapMode="none">
        {theme().branding.responseMark}
      </text>
      <box flexDirection="column" flexGrow={1} flexShrink={1}>
        <Show when={!whole()} fallback={<markdown content={drawn(p.item.text, p.item.streaming)} syntaxStyle={md()} streaming={p.item.streaming} fg={c().text} conceal />}>
          {/* By place, not by object: the segments are made anew on every flush, and a keyed list
              would build every block again thirty times a second. */}
          <Index each={segments()}>
            {(seg, i) => {
              const saved = () => {
                const s = seg()
                return s.kind === "page" && s.closed ? (p.item.pages?.[s.start] ?? { title: s.title }) : undefined
              }
              const streaming = () => p.item.streaming && i === segments().length - 1
              return (
                <Show
                  when={saved()}
                  fallback={<markdown content={drawn(seg().kind === "text" ? (seg() as { text: string }).text : (seg() as { raw: string }).raw, streaming())} syntaxStyle={md()} streaming={streaming()} fg={c().text} conceal />}
                >
                  <text fg={c().muted} wrapMode="word">
                    {`${pageNote(saved()!.title)}${saved()!.path ? ` — saved to ${saved()!.path}` : ""}`}
                  </text>
                </Show>
              )
            }}
          </Index>
        </Show>
      </box>
    </box>
  )
}

/** Thinking is one line, never the text as it streams (a growing block jumped about as it
 *  re-laid itself out; what matters is the tools and the answer): "Thinking." "Thinking.."
 *  "Thinking..." while it thinks, then "Thought for 12.3s · 1,234 tokens" — this thought's time
 *  and tokens, nothing else (the task's are on the line at the bottom). The tokens are the
 *  provider's count when the step had this one thought, else an estimate (~). Ctrl+R opens a
 *  finished thought. */
function Reasoning(p: { item: Extract<Item, { kind: "reasoning" }>; tight?: boolean }) {
  const { theme, thought, view } = useTui()
  const [now, setNow] = createSignal(Date.now())
  createEffect(() => {
    if (!p.item.streaming) return
    const t = setInterval(() => setNow(Date.now()), 200)
    onCleanup(() => clearInterval(t))
  })
  const tokens = () => {
    const n = p.item.tokens ?? estimateTokens(p.item.text)
    return `${p.item.tokens === undefined ? "~" : ""}${num(n)} token${n === 1 ? "" : "s"}`
  }
  const dots = () => ".".repeat(1 + (Math.floor((now() - p.item.started) / 400) % 3))
  const line = () => (p.item.streaming ? `Thinking${dots()}` : p.item.ms !== undefined ? `Thought for ${duration(p.item.ms)} · ${tokens()}` : `Thought · ${tokens()}`)
  return (
    <box paddingLeft={2} marginTop={1} flexDirection="column">
      <text fg={theme().colors.reasoning} attributes={TextAttributes.ITALIC} wrapMode="none" truncate>
        {line()}
      </text>
      <Show when={view.state.showReasoning && !p.item.streaming}>
        <box paddingLeft={2}>
          <code filetype="markdown" content={keepBrackets(p.item.text.trim())} syntaxStyle={thought()} drawUnstyledText conceal />
        </box>
      </Show>
    </box>
  )
}

/** How a job is doing, in a word or two: `running…`, `done · 1m 12s`, `stopped · 4s`. */
export function jobWords(j: { state: string; started: number; ended?: number; exit?: number | null }): string {
  if (j.state === "running") return "running…"
  const took = duration((j.ended ?? Date.now()) - j.started, true)
  return `${j.state}${j.state !== "lost" && j.exit !== undefined && j.exit !== null && j.exit !== 0 ? ` (exit ${j.exit})` : ""} · ${took}`
}

/** One call in full (a round opened with ctrl+o). `brief`: the call's line alone — no diff and no output under it
 *  unless ctrl+o opened them, and of a subagent's lines only the newest. */
function ToolLine(p: { item: Extract<Item, { kind: "tool" }>; brief?: boolean }) {
  const { theme, view } = useTui()
  const c = () => theme().colors
  const emoji = () => (p.item.status === "denied" ? theme().icons.denied : (theme().toolEmoji[p.item.name] ?? (p.item.name.startsWith("mcp__") ? theme().icons.mcp : theme().icons.other)))
  // One title for a call, in every state (display.md §1); what its result adds comes after it.
  const title = () => p.item.title ?? callTitle(p.item.args) ?? ""
  /** After the title: the facts, a failure's or a refusal's first line, and how long it took —
   *  never for a call that is running (a mark) or was denied (it did not run). */
  const after = () => callAfter(p.item)
  const open = () => !p.brief || view.state.expandTools
  const children = () => (p.brief && !view.state.expandTools ? (p.item.children ?? []).slice(-2) : (p.item.children ?? []))
  const tail = () => (p.item.output ?? "").trimEnd().split("\n").slice(-12).join("\n")
  // Short in the transcript, whole with ctrl+o; always a diff the renderer can parse.
  const shown = () => (view.state.expandTools ? { diff: p.item.diff ?? "", hidden: 0 } : clipDiff(p.item.diff ?? "", 24))
  return (
    <box flexDirection="column" paddingLeft={2}>
      <text wrapMode="none" truncate>
        <span style={{ fg: c().dim }}>{theme().branding.toolPrefix} </span>
        {emoji()}{" "}
        <span style={{ fg: p.item.status === "denied" ? c().warn : c().label, attributes: p.item.status === "denied" ? TextAttributes.STRIKETHROUGH : 0 }}>{p.item.name.padEnd(6)}</span>{" "}
        <span style={{ fg: p.item.status === "error" ? c().error : p.item.status === "denied" ? c().warn : c().text }}>{title()}</span>
        <span style={{ fg: c().dim }}>{after() ? `${title() && after() !== "…" ? " · " : " "}${after()}` : ""}</span>
        <Show when={p.item.status === "error"}>
          <span style={{ fg: c().error }}> ✗</span>
        </Show>
      </text>
      <Show when={p.item.job}>
        <text wrapMode="none" truncate>
          <span style={{ fg: c().dim }}>{"    → "}</span>
          <span style={{ fg: c().label }}>{p.item.job!.id}</span>
          <span style={{ fg: c().muted }}>{` (${p.item.job!.agent ? `${p.item.job!.agent}: ` : ""}${p.item.job!.description})`}</span>
          <span style={{ fg: p.item.job!.state === "running" ? c().accent : p.item.job!.state === "error" || p.item.job!.state === "lost" ? c().error : c().dim }}>{` ${jobWords(p.item.job!)}`}</span>
        </text>
      </Show>
      <For each={children()}>
        {(ch) => (
          <text wrapMode="none" truncate>
            <span style={{ fg: c().dim }}>{"    "}{theme().branding.toolPrefix} </span>
            {theme().toolEmoji[ch.name] ?? (ch.name.startsWith("mcp__") ? theme().icons.mcp : theme().icons.other)}{" "}
            <span style={{ fg: c().label }}>{ch.name.padEnd(6)}</span>{" "}
            <span style={{ fg: ch.isError ? c().error : c().muted }}>{ch.title}</span>
          </text>
        )}
      </For>
      <Show when={p.item.diff && open()}>
        <box paddingLeft={4} paddingRight={1} flexDirection="column">
          <WrappedDiff patch={shown().diff} filetype={filetypeOf(p.item.diff!)} />
          <Show when={shown().hidden > 0}>
            <text fg={c().muted}>{`… ${shown().hidden} more line${shown().hidden === 1 ? "" : "s"} (ctrl+o)`}</text>
          </Show>
        </box>
      </Show>
      <Show when={view.state.expandTools && !p.item.diff && tail()}>
        <box paddingLeft={4}>
          <text fg={c().muted} wrapMode="char">
            {tail()}
          </text>
        </box>
      </Show>
    </box>
  )
}

/** A unified diff in the transcript, given its width outright. Left to fill its box, OpenTUI's
 *  diff wrapped long lines at a width measured before the transcript's scrollbar took its column:
 *  with the scrollbar showing, a long line ran one column past its own background. The box's laid-out width is right, so the diff gets that number. */
function WrappedDiff(p: { patch: string; filetype?: string }) {
  const { theme } = useTui()
  const c = () => theme().colors
  const [width, setWidth] = createSignal<number>()
  return (
    <box
      flexDirection="column"
      onSizeChange={function (this: { width: number }) {
        const w = this.width
        // After this layout pass, not inside it.
        if (w > 0 && w !== width()) setTimeout(() => setWidth(w), 0)
      }}
    >
      <diff
        width={width()}
        diff={p.patch}
        view="unified"
        filetype={p.filetype}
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
    </box>
  )
}

/** A multi-file diff (/diff), one block per file. */
function DiffBlock(p: { item: Extract<Item, { kind: "diff" }> }) {
  const { theme } = useTui()
  const c = () => theme().colors
  const files = () =>
    p.item.patch
      .split(/^(?=diff --git )/m)
      .filter((f) => f.startsWith("diff --git"))
      .map((f) => ({ name: /^diff --git a\/(.+?) b\//.exec(f)?.[1] ?? "?", patch: f }))
  return (
    <box flexDirection="column" paddingLeft={1} marginTop={1}>
      <text fg={c().title}>{p.item.title}</text>
      <For each={files()}>
        {(f) => (
          <box flexDirection="column" paddingLeft={2}>
            <text fg={c().label}>{f.name}</text>
            <WrappedDiff patch={f.patch} filetype={filetypeOf(f.patch)} />
          </box>
        )}
      </For>
    </box>
  )
}

function Notice(p: { item: Extract<Item, { kind: "notice" }> }) {
  const { theme } = useTui()
  // One table says what each kind of line looks like (tui/notices.ts).
  const kind = () => NOTICES[p.item.level]
  return (
    <box paddingLeft={2}>
      <text fg={theme().colors[kind().color]} wrapMode="word">
        {kind().glyph} {p.item.text}
      </text>
    </box>
  )
}

function ErrorLine(p: { item: Extract<Item, { kind: "error" }> }) {
  const { theme } = useTui()
  return (
    <box paddingLeft={2} marginTop={1}>
      <text fg={theme().colors[NOTICES.error.color]} wrapMode="word">
        {NOTICES.error.glyph} {p.item.text}
      </text>
    </box>
  )
}

/** How a reply that did not finish ended: the spec's line, kept on the reply (display.md §4). */
function EndLine(p: { item: Extract<Item, { kind: "end" }> }) {
  const { theme } = useTui()
  const fg = () => (p.item.failed ? theme().colors.error : theme().colors.muted)
  return (
    <box paddingLeft={2} marginTop={p.item.failed ? 1 : 0} flexDirection="column">
      <text fg={fg()} wrapMode="word">
        {p.item.failed ? `${NOTICES.error.glyph} ` : "■ "}
        {p.item.line}
      </text>
      <Show when={p.item.more}>
        <box paddingLeft={2}>
          <text fg={fg()} wrapMode="word">
            {p.item.more}
          </text>
        </box>
      </Show>
    </box>
  )
}

/** One item as the full transcript draws it. */
export function ItemRow(p: { item: Item; compact?: boolean }) {
  const { view } = useTui()
  const item = p.item
  return (
    <Switch>
      <Match when={item.kind === "user"}>
        <UserMessage item={item as Extract<Item, { kind: "user" }>} />
      </Match>
      <Match when={item.kind === "assistant"}>
        <AssistantMessage item={item as Extract<Item, { kind: "assistant" }>} />
      </Match>
      <Match when={item.kind === "reasoning"}>
        <Reasoning item={item as Extract<Item, { kind: "reasoning" }>} tight={p.compact} />
      </Match>
      <Match when={item.kind === "tool" && !undrawn((item as Extract<Item, { kind: "tool" }>).name)}>
        <ToolLine item={item as Extract<Item, { kind: "tool" }>} />
      </Match>
      <Match when={item.kind === "notice"}>
        <Notice item={item as Extract<Item, { kind: "notice" }>} />
      </Match>
      <Match when={item.kind === "diff" && p.compact && !view.state.expandTools}>
        <DiffStats item={item as Extract<Item, { kind: "diff" }>} />
      </Match>
      <Match when={item.kind === "diff"}>
        <DiffBlock item={item as Extract<Item, { kind: "diff" }>} />
      </Match>
      <Match when={item.kind === "end"}>
        <EndLine item={item as Extract<Item, { kind: "end" }>} />
      </Match>
      <Match when={item.kind === "error"}>
        <ErrorLine item={item as Extract<Item, { kind: "error" }>} />
      </Match>
    </Switch>
  )
}

/** A multi-file diff (/diff) in the compact transcript: its title and a stat line per file. */
function DiffStats(p: { item: Extract<Item, { kind: "diff" }> }) {
  const { theme } = useTui()
  const c = () => theme().colors
  return (
    <box flexDirection="column" paddingLeft={1} marginTop={1}>
      <text fg={c().title} wrapMode="none" truncate>
        {p.item.title}
      </text>
      <For each={patchStats(p.item.patch)}>{(f) => <StatLine path={f.path} added={f.added} removed={f.removed} />}</For>
    </box>
  )
}

/** `path +12 −3`: a change without its diff (display.md §2's facts; the minus is U+2212). */
function StatLine(p: { path: string; added: number; removed: number; indent?: string }) {
  const { theme } = useTui()
  const c = () => theme().colors
  return (
    <text wrapMode="none" truncate>
      <span style={{ fg: c().dim }}>{p.indent ?? "    "}</span>
      <span style={{ fg: c().text }}>{p.path}</span>
      <span style={{ fg: c().diffAddedSign }}>{` +${num(p.added)}`}</span>
      <span style={{ fg: c().diffRemovedSign }}>{` −${num(p.removed)}`}</span>
    </text>
  )
}

/** A tool round: one line, in both transcripts. While it runs the line follows it — a spinner,
 *  the call running now and what it is doing, how many calls the round has made — and once it is
 *  done it says what the round did: `✓ 7 tools · read ×3 · bash ×2 · edit ×2 · +12 −3 in 2 files ·
 *  14.0s`; a round of one call is that call's own line (`✓ read src/app.ts · 1–40 of 120 · 0.1s`).
 *  Under it only what must not be missed: each failure and refusal with its first line, and a
 *  background job still running. `full` (the full transcript, where nothing stands beside it) adds
 *  each change's diff, clipped. Ctrl+O opens the round into its calls, every one in full. */
function RoundRow(p: { round: () => Round | undefined; full?: boolean }) {
  const { theme, view, dims } = useTui()
  const c = () => theme().colors
  const tools = () => p.round()?.tools ?? []
  const sum = createMemo(() => summarize({ tools: tools() }))
  const running = () => sum().running.length > 0
  const [tick, setTick] = createSignal(0)
  createEffect(() => {
    if (!running()) return
    const t = setInterval(() => setTick((n) => n + 1), 100)
    onCleanup(() => clearInterval(t))
  })
  /** The columns the line has: the column it stands in, less the transcript's padding and
   *  scrollbar, the row's indent and its mark — known, so nothing is cut in the middle. */
  const width = () => Math.max(8, dims().width - 6)
  const trouble = () => roundTrouble(sum())
  const troubleText = () => `${trouble().failed ? ` · ${trouble().failed}` : ""}${trouble().denied ? ` · ${trouble().denied}` : ""}`
  const title = (t: Extract<Item, { kind: "tool" }>) => t.title ?? callTitle(t.args) ?? ""
  const one = () => (tools().length === 1 ? tools()[0] : undefined)
  const mark = () => {
    const s = sum()
    if (s.running.length) return { glyph: theme().spinner.frames[tick() % theme().spinner.frames.length] ?? "…", fg: c().accent }
    if (s.failed.length) return { glyph: NOTICES.error.glyph, fg: c().error }
    if (s.denied.length === s.count) return { glyph: "⊘", fg: c().warn }
    return { glyph: NOTICES.success.glyph, fg: c().ok }
  }
  /** The line in three parts — a tool's name, what it works on, the facts — fitted to the width:
   *  the words give way first, from their end. */
  const line = createMemo(() => {
    const s = sum()
    const w = width()
    if (s.running.length) {
      const live = liveCall({ tools: tools() })
      const facts = s.count > 1 ? `${s.count} tools` : ""
      const words = [live?.title, live?.child].filter(Boolean).join(" · ")
      const name = live?.name ?? ""
      return { name, words: clipEnd(words, w - Bun.stringWidth(name) - 1 - (facts ? facts.length + 3 : 0)), facts, trouble: "" }
    }
    const t = one()
    if (t) {
      // A failure's or refusal's first line is in the facts already: nothing under the line.
      const facts = callAfter(t)
      const room = w - Bun.stringWidth(t.name) - 1 - (facts ? Bun.stringWidth(facts) + 3 : 0)
      return { name: t.name, words: clipEnd(title(t), Math.max(8, room)), facts, trouble: "" }
    }
    return { name: "", words: roundLine(s, w - troubleText().length), facts: "", trouble: troubleText() }
  })
  const open = () => view.state.expandTools
  const jobs = () => tools().filter((t) => t.job && t.job.state === "running")
  /** Under a round of several calls: each that failed or was refused, with its first line. */
  const troubled = () => (one() ? [] : [...sum().failed, ...sum().denied])
  const changed = () => tools().filter((t) => t.diff && t.status === "done")
  return (
    <box flexDirection="column" paddingLeft={2} marginTop={1} flexShrink={0}>
      <text wrapMode="none" truncate>
        <span style={{ fg: mark().fg }}>{`${mark().glyph} `}</span>
        <span style={{ fg: running() ? c().label : one()?.status === "denied" ? c().warn : c().muted, attributes: one()?.status === "denied" ? TextAttributes.STRIKETHROUGH : 0 }}>{line().name}</span>
        <span style={{ fg: running() ? c().text : one()?.status === "error" ? c().error : c().dim }}>{`${line().name && line().words ? " " : ""}${line().words}`}</span>
        <span style={{ fg: one()?.status === "error" ? c().error : one()?.status === "denied" ? c().warn : c().dim }}>{line().facts ? ` · ${line().facts}` : ""}</span>
        <span style={{ fg: trouble().failed ? c().error : c().warn }}>{line().trouble}</span>
      </text>
      <Show
        when={!open()}
        fallback={
          <box flexDirection="column">
            <For each={tools()}>{(t) => <ToolLine item={t} />}</For>
          </box>
        }
      >
        <For each={troubled()}>
          {(t) => (
            <text wrapMode="none">
              <span style={{ fg: t.status === "denied" ? c().warn : c().error }}>{t.status === "denied" ? "  ⊘ " : `  ${NOTICES.error.glyph} `}</span>
              <span style={{ fg: c().muted }}>{t.name}</span>
              <span style={{ fg: t.status === "denied" ? c().warn : c().error }}>{clipEnd(`${title(t) ? ` ${title(t)}` : ""}${callAfter(t) ? ` · ${callAfter(t)}` : ""}`, width() - 4 - t.name.length)}</span>
            </text>
          )}
        </For>
        <For each={jobs()}>
          {(t) => (
            <text wrapMode="none" truncate>
              <span style={{ fg: c().dim }}>{"  → "}</span>
              <span style={{ fg: c().label }}>{t.job!.id}</span>
              <span style={{ fg: c().muted }}>{` (${t.job!.agent ? `${t.job!.agent}: ` : ""}${t.job!.description})`}</span>
              <span style={{ fg: c().accent }}>{` ${jobWords(t.job!)}`}</span>
            </text>
          )}
        </For>
        <Show when={p.full}>
          <For each={changed()}>
            {(t) => {
              const shown = () => clipDiff(t.diff ?? "", 24)
              return (
                <box flexDirection="column" paddingLeft={2} paddingRight={1}>
                  <Show when={!one()}>
                    <StatLine path={title(t) || t.name} added={diffCounts(t.diff!).added} removed={diffCounts(t.diff!).removed} indent="" />
                  </Show>
                  <WrappedDiff patch={shown().diff} filetype={filetypeOf(t.diff!)} />
                  <Show when={shown().hidden > 0}>
                    <text fg={c().muted}>{`… ${shown().hidden} more line${shown().hidden === 1 ? "" : "s"} (ctrl+o)`}</text>
                  </Show>
                </box>
              )
            }}
          </For>
        </Show>
      </Show>
    </box>
  )
}

/** The conversation (`compact` of the context: the `transcript` setting, and whether the display
 *  pane stands beside it). Both transcripts draw the same rows — a tool round is one line in
 *  each; the full one adds each change's diff under its round, which the compact one leaves to
 *  the display. */
export function Messages() {
  const { view, compact } = useTui()
  const rows = createMemo(() => groupRounds(view.state.items, { showReasoning: view.state.showReasoning }))
  const rounds = createMemo(() => new Map(rows().flatMap((r) => (r.kind === "round" ? [[r.id, r] as const] : []))))
  // One object per round for as long as it exists, so a round that grows is updated, not redrawn.
  type Ref = { round: string }
  const refs = new Map<string, Ref>()
  const list = createMemo(() => {
    for (const id of refs.keys()) if (!rounds().has(id)) refs.delete(id)
    return rows().map((r): Item | Ref => {
      if (r.kind === "item") return r.item
      let ref = refs.get(r.id)
      if (!ref) refs.set(r.id, (ref = { round: r.id }))
      return ref
    })
  })
  const full = () => !compact?.()
  return (
    <For each={list()}>
      {(row) =>
        "round" in row ? (
          <box id={rowId(row.round)} flexDirection="column" flexShrink={0}>
            <RoundRow round={() => rounds().get(row.round)} full={full()} />
          </box>
        ) : (
          <box id={rowId(row.id)} flexDirection="column" flexShrink={0}>
            <ItemRow item={row} compact={!full()} />
          </box>
        )
      }
    </For>
  )
}
