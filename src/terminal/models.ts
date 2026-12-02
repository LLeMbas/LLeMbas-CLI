// The terminal's two models (harness/acp.md, *The terminal's two models*): its chat model and
// its autocomplete model — settings of their own, kept on this machine — and how each is
// resolved: a quick switch, the person's choice for the terminal, the account's default.
import { LOOP } from "../harness.ts"
import { applyChanges, effective, readStore, realDir, settingsFile, updateStore, type Change } from "./settings.ts"

const M = LOOP.terminal.models

export interface TerminalModels {
  main_model: string | null
  autocomplete_model: string | null
}

const two = (e: Record<string, unknown>): TerminalModels => ({ main_model: typeof e.main_model === "string" ? e.main_model : null, autocomplete_model: typeof e.autocomplete_model === "string" ? e.autocomplete_model : null })

/** The person's choice for the terminal everywhere — the global level of the settings store
 *  (acp.md, *The terminal's settings*); each null when none was made. */
export function terminalModels(path = settingsFile()): TerminalModels {
  // The global level alone: no directory's entry is asked.
  return two(effective({ ...readStore(path), directories: {} }, "/").effective)
}

/** The two models as they hold in a working directory, and where each comes from. */
export function terminalModelsFor(cwd: string, path = settingsFile()): TerminalModels & { cwd: string; from: Record<string, string> } {
  const e = effective(readStore(path), realDir(cwd))
  return { cwd: e.cwd, ...two(e.effective), from: Object.fromEntries(M.keys.map((k) => [k, e.from[k]!])) }
}

/** Write the global level's two models (`null`: none). */
export function saveTerminalModels(set: Partial<TerminalModels>, path = settingsFile()): TerminalModels {
  const changes: Change[] = Object.entries(set).map(([key, v]) => (v ? { key, value: v } : { key, remove: true as const }))
  updateStore((s) => applyChanges(s, { global: true }, changes), path)
  return terminalModels(path)
}

/** The chat model a display starts on (`kind: model`): the quick switch, else the person's choice
 *  for the terminal while the login serves it, else undefined — what a new session starts on. */
export function displayModel(o: { quick?: string; choice?: string | null; served: readonly string[] }): { model: string | undefined; from: "quick" | "terminal" | "start" } {
  if (o.quick) return { model: o.quick, from: "quick" }
  if (o.choice && o.served.includes(o.choice)) return { model: o.choice, from: "terminal" }
  return { model: undefined, from: "start" }
}

/** The model `lembas complete --shell` asks for: the quick switch, else the terminal's, else
 *  none — the server decides (the person's autocomplete model, else the instance's). */
export function completeModel(o: { quick?: string; choice?: string | null }): { model: string | undefined; from: "quick" | "terminal" | "account" } {
  if (o.quick?.trim()) return { model: o.quick.trim(), from: "quick" }
  if (o.choice) return { model: o.choice, from: "terminal" }
  return { model: undefined, from: "account" }
}
