// The terminal's two models (harness/acp.md, *The terminal's two models*): its chat model and
// its autocomplete model — settings of their own, kept on this machine — and how each is
// resolved: a quick switch, the person's choice for the terminal, the account's default.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { paths } from "../config/paths.ts"
import { LOOP } from "../harness.ts"

const M = LOOP.terminal.models

export interface TerminalModels {
  main_model: string | null
  autocomplete_model: string | null
}

const file = () => join(paths.config, M.file)

/** The person's choice for the terminal; each null when none was made. */
export function terminalModels(path = file()): TerminalModels {
  let j: unknown
  try {
    j = JSON.parse(readFileSync(path, "utf8"))
  } catch {}
  const f = j && typeof j === "object" && !Array.isArray(j) ? (j as Record<string, unknown>) : {}
  const str = (v: unknown) => (typeof v === "string" && v.trim() && v.length <= 200 && !/[\u0000-\u001f\u007f]/.test(v) ? v.trim() : null)
  return { main_model: str(f.main_model), autocomplete_model: str(f.autocomplete_model) }
}

export function saveTerminalModels(set: Partial<TerminalModels>, path = file()): TerminalModels {
  const next = { ...terminalModels(path), ...set }
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, path)
  return next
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
