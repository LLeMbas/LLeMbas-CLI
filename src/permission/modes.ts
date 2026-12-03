// The permission modes' order (harness permission/modes.json `order`, loosest first) and the three
// questions asked of it — which is stricter, the stricter of two, a mode lowered to a ceiling. Five
// files had a table of their own; this is the one.
import type { Mode } from "../config/schema.ts"
import MODES_JSON from "../../harness/permission/modes.json"

/** Loosest first: auto, edit, manual, plan. */
export const MODE_ORDER = MODES_JSON.order as Mode[]

/** A mode's place in the order: higher is stricter. */
export const MODE_RANK = Object.fromEntries(MODE_ORDER.map((m, i) => [m, i])) as Record<Mode, number>

/** a is looser than b. */
export const looser = (a: Mode, b: Mode) => MODE_RANK[a] < MODE_RANK[b]
/** a is stricter than b. */
export const stricter = (a: Mode, b: Mode) => MODE_RANK[a] > MODE_RANK[b]

/** The stricter of the two; `a` may be absent. */
export function stricterMode(a: Mode | undefined, b: Mode): Mode {
  return a !== undefined && stricter(a, b) ? a : b
}

/** A mode lowered to `max`: never looser than it. */
export const clampMode = (wanted: Mode, max: Mode): Mode => (looser(wanted, max) ? max : wanted)
