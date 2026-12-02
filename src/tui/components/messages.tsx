import { TextAttributes } from "@opentui/core"
import { createEffect, createMemo, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js"
import { duration } from "../../duration.ts"
import { estimateTokens } from "../../provider/tokens.ts"
import { useTui } from "../context.ts"
import type { Item } from "../state.ts"
import { clipDiff } from "../diffclip.ts"
import { callTitle } from "../../session/display.ts"
import { num } from "../locale.ts"
import { NOTICES } from "../notices.ts"
import { pageNote, splitPages } from "../../pages/fence.ts"
import { callAfter, groupRounds, patchStats, roundLine, roundTrouble, summarize, undrawn, type Round } from "../transcript.ts"
import { clipEnd } from "../layout.ts"

/** A row's id in the scrollbox, so the same place can be found again when the view changes. */
export const rowId = (id: string) => `row-${id}`

const FILETYPES: Record<string, string> = { ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", mjs: "javascript", md: "markdown", zig: "zig" }
export const filetypeOf = (diff: string) => FILETYPES[/^\+\+\+ \S*\.(\w+)/m.exec(diff)?.[1] ?? ""]

function UserMessage(p: { item: Extract<Item, { kind: "user" }> }) {
  const { theme } = useTui()
  return (
    <box border={["left"]} borderColor={theme().colors.userBar} customBorderChars={{ vertical: "┃", topLeft: "", topRight: "", bottomLeft: "", bottomRight: "", horizontal: "", topT: "", bottomT: "", leftT: "", rightT: "", cross: "" } as never} paddingLeft={1} marginTop={1}>
      <box flexDirection="column">
        <Show when={p.item.mid}>
          <text fg={theme().colors.dim} wrapMode="none" truncate>
            ↳ sent while it worked
          </text>
        </Show>
        <text fg={theme().colors.text} wrapMode="word">
          {p.item.text}
        </text>
      </box>
    </box>
  )
}

/** A reply as markdown — except a finished page fence (harness pages.md): a terminal cannot show
 *  a page, so the note stands in its place, with where the page was saved (state.ts); while it
 *  still streams it is the code block it is so far. */
function AssistantMessage(p: { item: Extract<Item, { kind: "assistant" }> }) {
  const { theme, md } = useTui()
  const segments = () => (p.item.text.includes("```") || p.item.text.includes("~~~") ? splitPages(p.item.text) : [])
  const whole = () => !segments().some((s) => s.kind === "page")
  return (
    <box paddingLeft={2} marginTop={1} flexDirection="column">
      <Show when={!whole()} fallback={<markdown content={p.item.text.trim()} syntaxStyle={md()} streaming={p.item.streaming} fg={theme().colors.text} conceal />}>
        <For each={segments()}>
          {(seg, i) => {
            const saved = () => (seg.kind === "page" && seg.closed ? (p.item.pages?.[seg.start] ?? { title: seg.title }) : undefined)
            const last = () => i() === segments().length - 1
            return (
              <Show
                when={saved()}
                fallback={<markdown content={(seg.kind === "text" ? seg.text : seg.raw).trim()} syntaxStyle={md()} streaming={p.item.streaming && last()} fg={theme().colors.text} conceal />}
              >
                <text fg={theme().colors.muted} wrapMode="word">
                  {`${pageNote(saved()!.title)}${saved()!.path ? ` — saved to ${saved()!.path}` : ""}`}
                </text>
              </Show>
            )
          }}
        </For>
      </Show>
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
    <box paddingLeft={2} marginTop={p.tight ? 0 : 1} flexDirection="column">
      <text fg={theme().colors.reasoning} attributes={TextAttributes.ITALIC} wrapMode="none" truncate>
        {line()}
      </text>
      <Show when={view.state.showReasoning && !p.item.streaming}>
        <box paddingLeft={2}>
          <code filetype="markdown" content={p.item.text.trim()} syntaxStyle={thought()} drawUnstyledText conceal />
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

/** `brief` (the compact transcript): the call's line alone — no diff and no output under it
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
    <box flexDirection="column" paddingLeft={1}>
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
    <box paddingLeft={1}>
      <text fg={theme().colors[kind().color]} wrapMode="word">
        {kind().glyph} {p.item.text}
      </text>
    </box>
  )
}

function ErrorLine(p: { item: Extract<Item, { kind: "error" }> }) {
  const { theme } = useTui()
  return (
    <box paddingLeft={1} marginTop={1}>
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
    <box paddingLeft={1} marginTop={p.item.failed ? 1 : 0} flexDirection="column">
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

/** A multi-file diff in the compact transcript: its title and a stat line per file. */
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
function StatLine(p: { path: string; added: number; removed: number }) {
  const { theme } = useTui()
  const c = () => theme().colors
  return (
    <text wrapMode="none" truncate>
      <span style={{ fg: c().dim }}>{"    "}</span>
      <span style={{ fg: c().text }}>{p.path}</span>
      <span style={{ fg: c().diffAddedSign }}>{` +${num(p.added)}`}</span>
      <span style={{ fg: c().diffRemovedSign }}>{` −${num(p.removed)}`}</span>
    </text>
  )
}

/** The most stat lines a round shows before it says how many more there are. */
const ROUND_CHANGES = 4

/** A tool round in the compact transcript. One call is its own line. Several are one line —
 *  `▸ 7 tools · read ×3 · bash ×2 · edit ×2 · 14.0s` — and under it only what must not be missed:
 *  every failure and every refusal with its first line, every call still running, each change as
 *  a stat line. Ctrl+O opens the round into its calls as the full transcript draws them. */
function RoundRow(p: { round: () => Round | undefined }) {
  const { theme, view, dims } = useTui()
  const c = () => theme().colors
  /** The columns a line of the row has: the column it stands in, less the transcript's own
   *  padding and scrollbar and the row's indent — known, so nothing is cut in the middle. */
  const width = () => Math.max(8, dims().width - 3)
  const trouble = () => roundTrouble(sum())
  const troubleWidth = () => (trouble().failed ? trouble().failed.length + 3 : 0) + (trouble().denied ? trouble().denied.length + 3 : 0)
  const tools = () => p.round()?.tools ?? []
  const sum = createMemo(() => summarize({ tools: tools() }))
  const title = (t: Extract<Item, { kind: "tool" }>) => t.title ?? callTitle(t.args) ?? ""
  const jobs = () => tools().filter((t) => t.job && t.job.state === "running")
  return (
    <Show when={tools().length > 1} fallback={<For each={tools()}>{(t) => <ToolLine item={t} brief />}</For>}>
      <box flexDirection="column" paddingLeft={1}>
        <text wrapMode="none" truncate>
          <span style={{ fg: sum().running.length ? c().accent : c().dim }}>{sum().running.length ? "◐ " : "▸ "}</span>
          <span style={{ fg: c().label }}>{roundLine(sum(), width() - 2 - troubleWidth())}</span>
          <span style={{ fg: c().error }}>{trouble().failed ? ` · ${trouble().failed}` : ""}</span>
          <span style={{ fg: c().warn }}>{trouble().denied ? ` · ${trouble().denied}` : ""}</span>
        </text>
        <Show
          when={!view.state.expandTools}
          fallback={
            <box flexDirection="column" paddingLeft={1}>
              <For each={tools()}>{(t) => <ToolLine item={t} />}</For>
            </box>
          }
        >
          <For each={sum().changes.slice(0, ROUND_CHANGES)}>{(ch) => <StatLine path={ch.path} added={ch.added} removed={ch.removed} />}</For>
          <Show when={sum().changes.length > ROUND_CHANGES}>
            <text fg={c().muted} wrapMode="none" truncate>
              {`    … ${sum().changes.length - ROUND_CHANGES} more change${sum().changes.length - ROUND_CHANGES === 1 ? "" : "s"} (ctrl+o)`}
            </text>
          </Show>
          <For each={[...sum().failed, ...sum().denied]}>
            {(t) => (
              <text wrapMode="none">
                <span style={{ fg: t.status === "denied" ? c().warn : c().error }}>{t.status === "denied" ? "    ⊘ " : "    ✗ "}</span>
                <span style={{ fg: c().label }}>{t.name}</span>
                <span style={{ fg: t.status === "denied" ? c().warn : c().error }}>{clipEnd(`${title(t) ? ` ${title(t)}` : ""}${callAfter(t) ? ` · ${callAfter(t)}` : ""}`, width() - 6 - t.name.length)}</span>
              </text>
            )}
          </For>
          <For each={sum().running}>
            {(t) => (
              <text wrapMode="none" truncate>
                <span style={{ fg: c().accent }}>{"    ◐ "}</span>
                <span style={{ fg: c().label }}>{t.name}</span>
                <span style={{ fg: c().text }}>{title(t) ? ` ${title(t)}` : ""}</span>
                <span style={{ fg: c().dim }}>{t.children?.length ? ` · ${t.children[t.children.length - 1]!.name} ${t.children[t.children.length - 1]!.title}` : " …"}</span>
              </text>
            )}
          </For>
          <For each={jobs()}>
            {(t) => (
              <text wrapMode="none" truncate>
                <span style={{ fg: c().dim }}>{"    → "}</span>
                <span style={{ fg: c().label }}>{t.job!.id}</span>
                <span style={{ fg: c().muted }}>{` (${t.job!.agent ? `${t.job!.agent}: ` : ""}${t.job!.description})`}</span>
                <span style={{ fg: c().accent }}>{` ${jobWords(t.job!)}`}</span>
              </text>
            )}
          </For>
        </Show>
      </box>
    </Show>
  )
}

/** The compact transcript: the same items, tool rounds grouped (transcript.ts). */
function CompactMessages() {
  const { view } = useTui()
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
  return (
    <For each={list()}>
      {(row) =>
        "round" in row ? (
          <box id={rowId(row.round)} flexDirection="column" flexShrink={0}>
            <RoundRow round={() => rounds().get(row.round)} />
          </box>
        ) : (
          <box id={rowId(row.id)} flexDirection="column" flexShrink={0}>
            <ItemRow item={row} compact />
          </box>
        )
      }
    </For>
  )
}

function FullMessages() {
  const { view } = useTui()
  return (
    <For each={view.state.items}>
      {(item) => (
        <box id={rowId(item.id)} flexDirection="column" flexShrink={0}>
          <ItemRow item={item} />
        </box>
      )}
    </For>
  )
}

/** The conversation, full or compact (`compact` of the context: the `transcript` setting, and
 *  whether the display pane stands beside it). Both are views over the same items. */
export function Messages() {
  const { compact } = useTui()
  return (
    <Show when={compact?.()} fallback={<FullMessages />}>
      <CompactMessages />
    </Show>
  )
}
