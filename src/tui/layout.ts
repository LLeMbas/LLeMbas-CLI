// Where the display goes, by the terminal's width alone — decided here, as numbers, so that
// nothing on the screen lines up by coincidence: the left column (transcript, cards, prompt,
// status bar) and the display pane each get a width that is known before anything is drawn.

/** Side by side from this many columns. */
export const SIDE_MIN_WIDTH = 80
/** The pane is this share of the terminal, within its floor and ceiling. */
export const PANE_SHARE = 0.44
export const PANE_MIN_WIDTH = 32
export const PANE_MAX_WIDTH = 84
/** The left column never gets less than this beside a pane. */
export const LEFT_MIN_WIDTH = 44
/** Under this width a status bar shows its short form. */
export const STATUS_FULL_WIDTH = 80

export type Placement =
  /** Switched off: no pane, and nothing says there is one. */
  | { mode: "off"; left: number; pane: 0 }
  /** Side by side: the pane at the right over the terminal's full height. */
  | { mode: "side"; left: number; pane: number }
  /** Too narrow for two columns, the display opened: it stands where the transcript was. */
  | { mode: "zoom"; left: number; pane: number }
  /** Too narrow, the transcript showing: the status bar says a display exists and how to open it. */
  | { mode: "tucked"; left: number; pane: 0 }

/** `enabled`: the display is switched on. `zoomed`: on a narrow terminal, the person opened it. */
export function placeDisplay(o: { width: number; enabled: boolean; zoomed: boolean }): Placement {
  const width = Math.max(1, Math.floor(o.width))
  if (!o.enabled) return { mode: "off", left: width, pane: 0 }
  if (width >= SIDE_MIN_WIDTH) {
    const share = Math.max(PANE_MIN_WIDTH, Math.min(PANE_MAX_WIDTH, Math.floor(width * PANE_SHARE)))
    const pane = Math.min(share, width - LEFT_MIN_WIDTH)
    return { mode: "side", left: width - pane, pane }
  }
  return o.zoomed ? { mode: "zoom", left: width, pane: width } : { mode: "tucked", left: width, pane: 0 }
}

export type TranscriptSetting = "auto" | "full" | "compact"

/** Which transcript is drawn: `auto` is compact while the display stands beside it, full otherwise
 *  (switched off, too narrow, or opened in the transcript's place). */
export function transcriptMode(setting: TranscriptSetting | undefined, placement: Placement["mode"]): "full" | "compact" {
  if (setting === "full" || setting === "compact") return setting
  return placement === "side" ? "compact" : "full"
}

export interface TabSpec {
  id: string
  /** Its full name, a shorter one, and one letter. */
  names: [long: string, short: string, letter: string]
  /** Entries in it; 0 or undefined shows none. */
  count?: number
  /** A mark after the name (something waits, something runs). */
  mark?: string
}

export interface TabCell {
  id: string
  /** The label as drawn, one space each side included. */
  text: string
  /** Its width in columns. */
  width: number
}

const cols = (s: string) => Bun.stringWidth(s)
const countWord = (n: number | undefined) => (!n ? "" : n > 99 ? "99+" : String(n))

/** The tab bar for a row of `width` columns: the longest form of the labels that fits — full
 *  names with counts, short names, letters with counts, letters alone — one column between tabs.
 *  The last form is cut to the row if even that is too wide, so the bar never runs past it. */
export function tabCells(width: number, tabs: readonly TabSpec[]): TabCell[] {
  const forms: ((t: TabSpec) => string)[] = [
    (t) => `${t.names[0]}${countWord(t.count) ? ` (${countWord(t.count)})` : ""}${t.mark ? ` ${t.mark}` : ""}`,
    (t) => `${t.names[1]}${countWord(t.count) ? ` ${countWord(t.count)}` : ""}${t.mark ? ` ${t.mark}` : ""}`,
    (t) => `${t.names[2]}${countWord(t.count)}${t.mark ?? ""}`,
    (t) => t.names[2],
  ]
  let cells: TabCell[] = []
  for (const form of forms) {
    cells = tabs.map((t) => {
      const text = ` ${form(t)} `
      return { id: t.id, text, width: cols(text) }
    })
    if (rowWidth(cells) <= width) return cells
  }
  // Narrower than five letters: as many whole tabs as fit.
  const out: TabCell[] = []
  for (const c of cells) {
    if (rowWidth([...out, c]) > width) break
    out.push(c)
  }
  return out
}

/** A row of cells with one column between them. */
export function rowWidth(cells: readonly { width: number }[]): number {
  return cells.reduce((n, c) => n + c.width, 0) + Math.max(0, cells.length - 1)
}

/** The tab under column `x` of the bar (0 = the first cell's first column), if any. */
export function tabAt(cells: readonly TabCell[], x: number): string | undefined {
  let at = 0
  for (const c of cells) {
    if (x >= at && x < at + c.width) return c.id
    at += c.width + 1
  }
  return undefined
}

/** The pane's key line, in the longest form that fits `width`. `zoomed`: the display stands in the
 *  transcript's place, and alt+d goes back to it. */
export function paneHints(width: number, zoomed = false): string {
  const back = zoomed ? "transcript" : "hide"
  const forms = [
    `alt+↑↓ tabs · alt+←→ entry · alt+pgup/pgdn scroll · alt+d ${back}`,
    `alt+↑↓ tabs · alt+←→ entry · alt+d ${back}`,
    `alt ↑↓ tab · ←→ item · d ${back}`,
    `alt+d ${back}`,
  ]
  return forms.find((f) => cols(f) <= width) ?? ""
}

/** The first of `forms` that fits `width` columns; the last one when none does. */
export function firstFit(width: number, forms: readonly string[]): string {
  return forms.find((f) => cols(f) <= width) ?? forms[forms.length - 1] ?? ""
}

/** Text cut to `width` columns at its end, with an ellipsis — for a sentence, where OpenTUI's own
 *  `truncate` (which elides the middle) is wrong. */
export function clipEnd(text: string, width: number): string {
  if (width <= 0) return ""
  if (cols(text) <= width) return text
  let out = ""
  for (const ch of text) {
    if (cols(out + ch) > width - 1) break
    out += ch
  }
  return `${out.trimEnd()}…`
}
