// `lembas terminal …` (harness/acp.md, *The terminal's display*): the display a LLeMbas terminal
// starts in a pane, and the terminal's two models.
import { parseArgs } from "node:util"
import { currentLogin, editorSettings } from "../acp/editor.ts"
import { loadConfig } from "../config/load.ts"
import { LOOP } from "../harness.ts"
import { fillPrompt } from "../prompt/fill.ts"
import { paneId, terminalEnv } from "./env.ts"
import { surfaceMode } from "./input.ts"
import { isAbsolute } from "node:path"
import { displayModel, saveTerminalModels, terminalModels, terminalModelsFor } from "./models.ts"
import { applyChanges, effective, forgetDir, parsePair, readStore, realDir, SettingsError, settingsTable, updateStore, type Change, type Effective } from "./settings.ts"
import { contextFromFlag } from "./session.ts"
import { holdWindow, windowId } from "./windows.ts"

const S = LOOP.terminal.surface
const M = LOOP.terminal.models
const ST = LOOP.terminal.settings
const err = (line: string) => process.stderr.write(`${line}\n`)

/** What `lembas terminal models --json` prints: the login's chat models, and the terminal's two
 *  settings beside the account's defaults. */
export async function modelsObject(o: { timeoutMs?: number; cwd?: string } = {}) {
  const loaded = loadConfig()
  const own = terminalModels()
  // What the server allows for autocomplete, when it can be asked now.
  let account: Awaited<ReturnType<typeof editorSettings>>
  const login = currentLogin()
  if (login) account = await Promise.race([editorSettings(login).catch(() => undefined), new Promise<undefined>((r) => setTimeout(() => r(undefined), o.timeoutMs ?? 5000))])
  const allowed = account?.autocomplete.allowed
  const models = loaded.refs.map((r) => {
    const spec = loaded.connections[r.connection]?.models[r.id]
    return { id: r.id, ref: r.ref, name: spec?.name ?? r.id, for: account && (!allowed || allowed.includes(r.id)) ? ["main", "autocomplete"] : ["main"] }
  })
  const served = models.map((m) => m.ref)
  // With a directory: the two models as they hold there, and what a display started there uses.
  const there = o.cwd !== undefined ? terminalModelsFor(o.cwd) : undefined
  const start = displayModel({ choice: there ? there.main_model : own.main_model, served }).model ?? loaded.config.model ?? Object.values(loaded.connections)[0]?.webui?.default ?? null
  return {
    models,
    main: { model: own.main_model, start },
    autocomplete: { model: own.autocomplete_model, account: account?.autocomplete.model ?? null, allowed: allowed ?? null },
    ...(there ? { effective: there } : {}),
  }
}

async function modelsCommand(args: string[]): Promise<number> {
  const set = args[0] === "set"
  let values: { json?: boolean; main?: string; autocomplete?: string; cwd?: string }
  try {
    values = parseArgs({ args: set ? args.slice(1) : args, options: { json: { type: "boolean" }, main: { type: "string" }, autocomplete: { type: "string" }, cwd: { type: "string" } } }).values
  } catch (e) {
    return err(`lembas terminal models: ${(e as Error).message.split("\n")[0]}`), err(M.texts.usage), S.exit.usage
  }
  if (values.cwd !== undefined && !isAbsolute(values.cwd)) return err(ST.texts.no_cwd), S.exit.usage
  if (set) {
    if (values.main === undefined && values.autocomplete === undefined) return err(M.texts.usage), S.exit.usage
    const now = await modelsObject()
    const next: { main_model?: string | null; autocomplete_model?: string | null } = {}
    if (values.main !== undefined) {
      const m = now.models.find((x) => x.ref === values.main || x.id === values.main)
      if (values.main !== "default" && !m) return err(fillPrompt(M.texts.unknown, { model: values.main.slice(0, 80) })), S.exit.usage
      next.main_model = m ? m.ref : null
    }
    if (values.autocomplete !== undefined) {
      const m = now.models.find((x) => x.ref === values.autocomplete || x.id === values.autocomplete)
      if (values.autocomplete !== "default" && !m) return err(fillPrompt(M.texts.unknown, { model: values.autocomplete.slice(0, 80) })), S.exit.usage
      if (m && now.autocomplete.allowed && !now.autocomplete.allowed.includes(m.id)) return err(fillPrompt(M.texts.not_allowed, { model: m.id })), S.exit.usage
      next.autocomplete_model = m ? m.id : null
    }
    try {
      saveTerminalModels(next)
    } catch (e) {
      if (e instanceof SettingsError) return err(e.message), e.status
      throw e
    }
  } else if (values.main !== undefined || values.autocomplete !== undefined) return err(M.texts.usage), S.exit.usage
  const o = await modelsObject(values.cwd !== undefined ? { cwd: values.cwd } : {})
  if (values.json) return console.log(JSON.stringify(o)), 0
  const said = (what: string, model: string | null, fallback: string) => (model ? fillPrompt(M.texts.set, { what, model }) : fillPrompt(M.texts.unset, { what, fallback }))
  console.log(said("chat", o.main.model, `${M.texts.fallback_main}${o.main.start ? `: ${o.main.start}` : ""}`))
  console.log(said("autocomplete", o.autocomplete.model, `${M.texts.fallback_autocomplete}${o.autocomplete.account ? `: ${o.autocomplete.account}` : ""}`))
  for (const m of o.models) console.log(`  ${m.ref}${m.name !== m.ref && m.name !== m.id ? `  (${m.name})` : ""}${m.for.includes("autocomplete") ? "  — chat, autocomplete" : "  — chat"}`)
  return 0
}

/** A model named in `settings set`, as it is stored: the chat model's ref, the autocomplete
 *  model's id — or the sentence it is refused with. */
function checkedModel(key: string, value: string, now: Awaited<ReturnType<typeof modelsObject>>): string {
  const m = now.models.find((x) => x.ref === value || x.id === value)
  if (!m) throw new SettingsError(fillPrompt(ST.texts.no_model, { model: value.slice(0, 80), key }))
  if (key !== "autocomplete_model") return m.ref
  if (now.autocomplete.allowed && !now.autocomplete.allowed.includes(m.id)) throw new SettingsError(fillPrompt(ST.texts.not_allowed, { model: m.id }))
  return m.id
}

/** `lembas terminal settings …` (acp.md, *The terminal's settings*): read, set, forget. */
export async function settingsCommand(args: string[], io: { out(line: string): void; err(line: string): void } = { out: (l) => console.log(l), err }): Promise<number> {
  const verb = args[0] === "set" || args[0] === "forget" ? args[0] : "read"
  let parsed: { values: { json?: boolean; cwd?: string; global?: boolean; force?: boolean }; positionals: string[] }
  try {
    parsed = parseArgs({ args: verb === "read" ? args : args.slice(1), allowPositionals: true, options: { json: { type: "boolean" }, cwd: { type: "string" }, global: { type: "boolean" }, force: { type: "boolean" } } })
  } catch (e) {
    return io.err(`lembas terminal settings: ${(e as Error).message.split("\n")[0]}`), io.err(ST.texts.usage), S.exit.usage
  }
  const { values, positionals } = parsed
  const usage = (line: string) => (io.err(line), io.err(ST.texts.usage), S.exit.usage)
  if (values.cwd !== undefined && (!isAbsolute(values.cwd) || /[\u0000-\u001f\u007f]/.test(values.cwd) || values.cwd.length > ST.path_max_chars)) return usage(ST.texts.no_cwd)
  const dir = realDir(values.cwd ?? process.cwd())
  const answer = (e: Effective) => {
    if (values.json) io.out(JSON.stringify(e))
    else for (const l of settingsTable(e)) io.out(l)
    return 0
  }
  try {
    if (verb === "read") {
      if (positionals.length || values.global || values.force) return usage(`lembas terminal settings: ${positionals[0] ? `no such command: ${positionals[0].replace(/[^\x20-\x7e]/g, "?").slice(0, 40)}` : "--global and --force go with set"}`)
      return answer(effective(readStore(), dir))
    }
    if (verb === "forget") {
      if (values.cwd === undefined || values.global || positionals.length) return usage(ST.texts.no_cwd)
      let had = true
      const store = updateStore((s) => {
        const r = forgetDir(s, dir)
        had = r.had
        return r.store
      })
      if (!had) io.err(fillPrompt(ST.texts.no_entry, { path: dir }))
      return answer(effective(store, dir))
    }
    if (!values.global && values.cwd === undefined) return usage(ST.texts.no_level)
    if (!positionals.length) return usage(ST.texts.nothing)
    const changes: Change[] = positionals.map(parsePair)
    // A model is one the login serves, as this machine last read it — unless forced.
    if (!values.force && changes.some((c) => "value" in c && (ST.keys as Record<string, { kind: string }>)[c.key]?.kind === "model")) {
      const now = await modelsObject()
      for (const c of changes) if ("value" in c && (ST.keys as Record<string, { kind: string }>)[c.key]?.kind === "model") c.value = checkedModel(c.key, String(c.value), now)
    }
    const store = updateStore((s) => applyChanges(s, values.global ? { global: true } : { dir }, changes))
    return answer(effective(store, dir))
  } catch (e) {
    if (e instanceof SettingsError) return io.err(e.message), e.status
    throw e
  }
}

/** `lembas terminal …`: the exit status. */
export async function terminalCommand(args: string[]): Promise<number> {
  if (args[0] === "models") return modelsCommand(args.slice(1))
  if (args[0] === "settings") return settingsCommand(args.slice(1))
  let values: { window?: string; pane?: string; model?: string; mode?: string; new?: boolean; "terminal-context"?: string }
  try {
    values = parseArgs({
      args,
      options: { window: { type: "string" }, pane: { type: "string" }, model: { type: "string", short: "m" }, mode: { type: "string" }, new: { type: "boolean" }, "terminal-context": { type: "string" } },
    }).values
  } catch (e) {
    return err(`lembas terminal: ${(e as Error).message.split("\n")[0]}`), S.exit.usage
  }
  const env = terminalEnv()
  if (!env) return err(S.texts.not_terminal), S.exit.usage
  if (!process.stdin.isTTY || !process.stdout.isTTY) return err(S.texts.no_tty), S.exit.usage
  const window = windowId(values.window)
  if (!window) return err(S.texts.no_window), S.exit.usage
  let mode: "manual" | "auto" | undefined
  if (values.mode !== undefined) {
    const m = surfaceMode(values.mode)
    if ("refused" in m) return err(`lembas terminal: ${m.refused}`), S.exit.usage
    mode = m.mode
  }
  // What the person chose for the terminal in this directory, unless this start says otherwise.
  if (!mode) {
    const kept = effective(readStore(), realDir(process.cwd())).effective.mode
    if (kept === "manual" || kept === "auto") mode = kept
  }
  const pane = values.pane !== undefined ? paneId(values.pane) : undefined
  if (values.pane !== undefined && pane === undefined) return err("lembas terminal: --pane is the pane's number"), S.exit.usage
  // One display per window: the second refuses in words and changes nothing — before a context
  // file is read, which would remove it.
  const hold = holdWindow(window)
  if ("taken" in hold) return err(fillPrompt(S.texts.taken, { window, pid: String(hold.taken) })), S.exit.taken
  process.once("exit", () => hold.release())
  // A context that is refused does not keep the display from starting (spec 3.15.0): it starts and
  // says so, as /terminal-context in a running one does.
  const shown = values["terminal-context"] !== undefined ? contextFromFlag(values["terminal-context"], env) : undefined
  await (await import("../lembas/webui.ts")).refreshWebui({ timeoutMs: 3000 })
  const { runSurface } = await import("../tui/terminal_surface.tsx")
  return runSurface({ cwd: process.cwd(), window, terminal: env, ...(pane !== undefined ? { pane } : {}), ...(values.model ? { model: values.model } : {}), ...(mode ? { mode } : {}), ...(values.new ? { fresh: true } : {}), ...(shown && "context" in shown ? { terminalContext: shown.context } : {}), ...(shown && "refused" in shown ? { contextRefused: shown.refused } : {}) }, hold)
}
