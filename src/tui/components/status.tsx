import { basename } from "node:path"
import { TextAttributes } from "@opentui/core"
import { Show } from "solid-js"
import { isLocal } from "../../config/paths.ts"
import { useTui } from "../context.ts"
import { clipEnd } from "../layout.ts"

const MODE_LABEL = { manual: "manual", edit: "edit", auto: "AUTO", plan: "plan" } as const

export function fmtTokens(n: number): string {
  return n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
}

/** The status bar's word for the session's jobs: the running count, `!` when one ended unseen or
 *  holds output the model has not read; nothing while there is nothing to say. */
export function jobsWord(jobs: { state: string; unread: number; unseen?: boolean }[]): string {
  const running = jobs.filter((j) => j.state === "running").length
  const news = jobs.some((j) => j.unseen || j.unread > 0)
  if (!running && !news) return ""
  return `${running} job${running === 1 ? "" : "s"}${news ? "!" : ""}`
}

/** The context's words and how full it is: `ctx 12.0k/33k 37%` — or, `short`, `ctx 37%` (`ctx
 *  12.0k` where the window is not known). `level` picks the colour. */
export function contextWords(state: { usage?: { input: number; output: number; estimated?: boolean }; used?: number; context?: number }, full = true): { text: string; level: "none" | "plain" | "good" | "warn" | "bad" | "critical" } {
  const u = state.usage
  if (!u) return { text: "ctx —", level: "none" }
  const used = state.used ?? u.input + u.output
  const total = state.context
  if (!total) return { text: `ctx ${fmtTokens(used)}${u.estimated ? "~" : ""}`, level: "plain" }
  const pct = Math.round((used / total) * 100)
  const level = pct >= 90 ? "critical" : pct >= 75 ? "bad" : pct >= 50 ? "warn" : "good"
  return { text: full ? `ctx ${fmtTokens(used)}${u.estimated ? "~" : ""}/${fmtTokens(total)} ${pct}%` : `ctx ${pct}%${u.estimated ? "~" : ""}`, level }
}

/** One line: mode · model · effort on the left; the jobs, context use and where on the right — or,
 *  for a moment, a flash (a copy) in their place. The jobs word sits on the right, which is never
 *  truncated: at 80 columns a long project name cuts the left short, and a running job is the one
 *  thing that must stay visible. */
/** `short`: the bar is narrow (a column beside the display pane, a small terminal) — the right side
 *  keeps what must stay in sight (the jobs, how full the context is, `local`) and leaves the rest
 *  to the pane's header and the welcome box. `hint`: a word of the display's (a narrow terminal:
 *  that there is one, and the key that opens it). */
/** From this many columns inside the bar, the view chip says its view and key in words. */
export const CHIP_WORDS_WIDTH = 118

/** The view chip at the bar's end: which view is drawn — the display beside the transcript, or
 *  the transcript alone, full or compact — and, clicked, the other (alt+d). */
export function viewChip(o: { display: boolean; transcript: "full" | "compact"; short: boolean }): string {
  const what = o.display ? "◧ display" : `▤ ${o.transcript}`
  return o.short ? (o.display ? "◧" : "▤") : `${what} · alt+d`
}

export function StatusBar(p: { mode: () => string; model: () => string; effort: () => string; branch?: string; voice?: () => string; flash?: () => string | undefined; remote?: () => string; spend?: () => string; team?: () => string; mcp?: () => { text: string; warn: boolean }; short?: () => boolean; hint?: () => string; view?: () => { display: boolean; transcript: "full" | "compact" }; onView?: () => void }) {
  const { theme, view, app, dims } = useTui()
  const c = () => theme().colors
  /** The bar's columns inside its padding. A flash never runs past them, and takes the whole bar
   *  when the two sides would not both fit. */
  const room = () => Math.max(1, dims().width - 2)
  const flashOnly = () => !!p.flash?.() && Bun.stringWidth(p.flash()!) + 22 > room()
  // Its words only where the bar has room to spare: at 80 columns they would cut the model's name.
  const chip = () => (p.view ? viewChip({ ...p.view(), short: short() || room() < CHIP_WORDS_WIDTH }) : "")
  const modeColor = () => ({ manual: c().statusText, edit: c().statusGood, auto: c().statusCritical, plan: c().info })[p.mode() as keyof typeof MODE_LABEL] ?? c().statusText
  const short = () => p.short?.() === true
  const ctx = () => {
    const w = contextWords(view.state, !short())
    const color = { none: c().statusDim, plain: c().statusText, good: c().statusGood, warn: c().statusWarn, bad: c().statusBad, critical: c().statusCritical }[w.level]
    return { text: w.text, color }
  }
  return (
    <box height={1} flexDirection="row" justifyContent="space-between" backgroundColor={c().panel} paddingLeft={1} paddingRight={1}>
      <text wrapMode="none" truncate visible={!flashOnly()}>
        {/* The mode as a chip: the one word on the bar that changes what the agent may do. */}
        <span style={{ fg: c().panel, bg: modeColor(), attributes: TextAttributes.BOLD }}>{` ${MODE_LABEL[p.mode() as keyof typeof MODE_LABEL] ?? p.mode()} `}</span>
        <span style={{ fg: c().statusDim }}> </span>
        <span style={{ fg: c().statusStrong }}>{p.model()}</span>
        <span style={{ fg: c().statusDim }}>{p.effort() ? ` · ${p.effort()}` : ""}</span>
        <span style={{ fg: p.voice?.().startsWith("●") ? c().statusCritical : c().statusText }}>{p.voice?.() ? ` · ${p.voice()}` : ""}</span>
        <span style={{ fg: c().info }}>{p.remote?.() ? ` · ${p.remote()}` : ""}</span>
      </text>
      <box flexDirection="row" flexShrink={0}>
      <Show
        when={p.flash?.()}
        fallback={
          <text wrapMode="none">
            <span style={{ fg: c().info }}>{p.hint?.() ? `${p.hint()} · ` : ""}</span>
            <span style={{ fg: c().info }}>{!short() && p.team?.() ? `${p.team()} · ` : ""}</span>
            <span style={{ fg: p.mcp?.().warn ? c().statusWarn : c().statusDim }}>{!short() && p.mcp?.().text ? `${p.mcp!().text} · ` : ""}</span>
            <span style={{ fg: jobsWord(view.state.jobs).endsWith("!") ? c().statusWarn : c().statusText }}>{jobsWord(view.state.jobs) ? `${jobsWord(view.state.jobs)} · ` : ""}</span>
            <span style={{ fg: c().statusDim }}>{!short() && view.state.rate ? `${Math.round(view.state.rate)} tok/s · ` : ""}</span>
            <span style={{ fg: c().statusText }}>{!short() && p.spend?.() ? `${p.spend()} · ` : ""}</span>
            <span style={{ fg: ctx().color }}>{ctx().text}</span>
            <span style={{ fg: c().info }}>{isLocal() ? " · local" : ""}</span>
            <span style={{ fg: c().statusDim }}>{short() ? "" : `${isLocal() ? " " : " · "}${basename(app.project.root)}${p.branch ? `@${p.branch}` : ""}`}</span>
          </text>
        }
      >
        <text wrapMode="none" fg={c().statusGood}>
          {clipEnd(p.flash?.() ?? "", room())}
        </text>
      </Show>
      <Show when={chip() && !flashOnly()}>
        {/* Clicked: the other view, as alt+d. */}
        <box flexShrink={0} marginLeft={1} onMouseDown={() => p.onView?.()}>
          <text wrapMode="none">
            <span style={{ fg: p.view?.().display ? c().panel : c().statusText, bg: p.view?.().display ? c().accent : c().selection }}>{` ${chip()} `}</span>
          </text>
        </box>
      </Show>
      </box>
    </box>
  )
}

/** The status bar's quiet word for the MCP servers: how many are connected — `MCP 2` — and, when
 *  some that are switched on are not, of how many (`MCP 1/2`, in the warning colour: /mcp says
 *  which). "" with no server configured, or none switched on. */
export function mcpWord(servers: Iterable<{ status: string }>): { text: string; warn: boolean } {
  let on = 0
  let connected = 0
  let trouble = 0
  for (const s of servers) {
    if (s.status === "disabled") continue
    on++
    if (s.status === "connected") connected++
    else if (s.status === "failed" || s.status === "needs_auth") trouble++
  }
  if (!on) return { text: "", warn: false }
  return { text: connected === on ? `MCP ${connected}` : `MCP ${connected}/${on}`, warn: trouble > 0 }
}
