// The terminal's settings (harness/acp.md, *The terminal's settings*): what the person chose for
// the terminal, remembered on this machine at two levels — for everywhere, and for a working
// directory — in one file in the configuration directory. The nearest directory that has an entry
// overrides the global level key by key; the global level overrides the built-in defaults.
//
// The store is the CLI's to write: a terminal changes it through `lembas terminal settings`.
// A key this CLI does not know is kept and handed back, never interpreted.
import { closeSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { globalPaths } from "../config/paths.ts"
import { LOOP } from "../harness.ts"
import { fillPrompt } from "../prompt/fill.ts"

const S = LOOP.terminal.settings
const X = S.texts

type KeySpec = { kind: "model" | "choice" | "boolean" | "number"; default: unknown; values?: string[]; min?: number; max?: number }
const KEYS = S.keys as Record<string, KeySpec>
export const KNOWN_KEYS = Object.keys(KEYS)

export type Value = string | number | boolean
export type Level = Record<string, Value>
export interface Store {
  version: number
  global: Level
  /** By resolved absolute path, in the order of writing: the one written longest ago first. */
  directories: Record<string, Level>
  /** Whatever else the file's top level held: kept. */
  rest: Record<string, unknown>
}

export const emptyStore = (): Store => ({ version: S.version, global: {}, directories: {}, rest: {} })

const KEY = new RegExp(S.key_pattern)
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)

/** One level as it is kept: names of the pattern, values that are one plain line, a number or a
 *  boolean, each within its size, at most `keys_max` of them. A null is "not set". */
function level(v: unknown): Level {
  const out: Level = {}
  if (!isObject(v)) return out
  for (const [k, x] of Object.entries(v)) {
    if (Object.keys(out).length >= S.keys_max) break
    if (!KEY.test(k)) continue
    if (typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x))) out[k] = x
    else if (typeof x === "string" && x.length <= S.value_max_chars && !CONTROL.test(x)) out[k] = x
  }
  return out
}

/** What a settings file's JSON means (`kind: migrate`): the store of version 2 — or contract 2's
 *  file, an object without `version`, which is the global level. Anything else: an empty store. */
export function parseStore(json: unknown): Store {
  if (!isObject(json)) return emptyStore()
  if (json.version === undefined) return { ...emptyStore(), global: level(json) }
  const { version, global, directories, ...rest } = json
  const dirs: Record<string, Level> = {}
  if (isObject(directories))
    for (const [path, v] of Object.entries(directories)) {
      if (!isAbsolute(path) || path.length > S.path_max_chars || CONTROL.test(path)) continue
      const l = level(v)
      if (Object.keys(l).length) dirs[path] = l
    }
  return { version: typeof version === "number" && Number.isInteger(version) ? version : S.version, global: level(global), directories: dirs, rest }
}

/** The store as the file's JSON. */
export function storeJson(s: Store): Record<string, unknown> {
  return { ...s.rest, version: S.version, global: s.global, directories: s.directories }
}

/** A known key's stored value, when it is of the key's kind; undefined: passed over. */
function valid(key: string, v: Value | undefined): Value | undefined {
  const spec = KEYS[key]
  if (v === undefined) return undefined
  if (!spec) return v
  if (spec.kind === "boolean") return typeof v === "boolean" ? v : undefined
  if (spec.kind === "number") return typeof v === "number" && v >= spec.min! && v <= spec.max! ? v : undefined
  if (spec.kind === "choice") return typeof v === "string" && spec.values!.includes(v) ? v : undefined
  return typeof v === "string" && v.trim() ? v : undefined
}

/** A directory as entries are named and compared: absolute, its links resolved as far as it
 *  exists (the part that does not exist is kept as written). */
export function realDir(dir: string, real: (p: string) => string = realpathSync): string {
  let p = resolve(dir)
  const tail: string[] = []
  for (;;) {
    try {
      return tail.length ? join(real(p), ...tail.reverse()) : real(p)
    } catch {
      const up = dirname(p)
      if (up === p) return resolve(dir)
      tail.push(p.slice(up.length).replace(/^[/\\]+/, ""))
      p = up
    }
  }
}

/** The nearest directory that has an entry: the directory itself, else its parent, and so on up. */
export function nearest(directories: Record<string, Level>, cwd: string): string | undefined {
  for (let p = cwd; ; ) {
    if (Object.hasOwn(directories, p)) return p
    const up = dirname(p)
    if (up === p) return undefined
    p = up
  }
}

export interface Effective {
  cwd: string
  effective: Record<string, Value | null>
  from: Record<string, string>
  global: Level
  directory: ({ path: string } & Level) | null
}

/** What holds in a directory (`kind: settings`): key by key the nearest entry, else the global
 *  level, else the built-in default — and where each came from. `cwd` is already resolved. */
export function effective(store: Store, cwd: string): Effective {
  const path = nearest(store.directories, cwd)
  const entry = path !== undefined ? store.directories[path]! : undefined
  const eff: Record<string, Value | null> = {}
  const from: Record<string, string> = {}
  const keys = [...KNOWN_KEYS, ...[...Object.keys(entry ?? {}), ...Object.keys(store.global)].filter((k) => !KEYS[k])]
  for (const k of keys) {
    if (k in eff) continue
    const d = valid(k, entry?.[k])
    const g = valid(k, store.global[k])
    if (d !== undefined) (eff[k] = d), (from[k] = path!)
    else if (g !== undefined) (eff[k] = g), (from[k] = S.from.global)
    else if (KEYS[k]) (eff[k] = KEYS[k]!.default as Value | null), (from[k] = S.from.default)
  }
  return { cwd, effective: eff, from, global: store.global, directory: entry && path !== undefined ? { path, ...entry } : null }
}

/** Whether `lembas complete` is turned off there (`kind: gate`): `ai` or `autocomplete` *set* to
 *  false at some level. A default is not a refusal. */
export function gate(e: Effective): { key: string; from: string } | undefined {
  for (const key of S.gates) if (e.effective[key] === false && e.from[key] !== S.from.default) return { key, from: e.from[key]! }
  return undefined
}

export class SettingsError extends Error {
  constructor(
    message: string,
    readonly status: 1 | 2 = 2,
  ) {
    super(message)
  }
}

const said = (v: string) => v.replace(/[^\x20-\x7e]/g, "?").slice(0, 80)

/** `<key>=<value>` as a change (`kind: set`): the key and its value of the key's kind, or
 *  `remove` for the value `default`. Throws SettingsError in words. A model is checked by the
 *  caller, which knows the login. */
export function parsePair(pair: string): { key: string; value: Value } | { key: string; remove: true } {
  const at = pair.indexOf("=")
  if (at <= 0) throw new SettingsError(fillPrompt(X.bad_pair, { pair: said(pair) }))
  const key = pair.slice(0, at)
  const raw = pair.slice(at + 1).trim()
  if (!KEY.test(key)) throw new SettingsError(fillPrompt(X.bad_key, { key: said(key) }))
  if (raw === S.remove) return { key, remove: true }
  const spec = KEYS[key]
  const bad = (takes: string) => new SettingsError(fillPrompt(X.bad_value, { key, takes, value: said(raw) || "nothing" }))
  const text = () => {
    if (!raw || raw.length > S.value_max_chars || CONTROL.test(raw)) throw bad(fillPrompt(X.takes_text, { max: String(S.value_max_chars) }))
    return raw
  }
  if (!spec || spec.kind === "model") return { key, value: text() }
  if (spec.kind === "boolean") {
    const v = raw.toLowerCase()
    if (S.true.includes(v)) return { key, value: true }
    if (S.false.includes(v)) return { key, value: false }
    throw bad(X.takes_boolean)
  }
  if (spec.kind === "choice") {
    if (!spec.values!.includes(raw.toLowerCase())) throw bad(fillPrompt(X.takes_choice, { values: spec.values!.join(", ") }))
    return { key, value: raw.toLowerCase() }
  }
  const n = Number(raw)
  if (!/^\d*\.?\d+$/.test(raw) || !(n >= spec.min! && n <= spec.max!)) throw bad(fillPrompt(X.takes_number, { min: String(spec.min), max: String(spec.max) }))
  return { key, value: n }
}

export type Change = ReturnType<typeof parsePair>

/** The store with those changes at one level: the global one, or the entry of `dir` (resolved) —
 *  made when it is not there, removed when no key is left, and moved to the end of the list: the
 *  directory written longest ago is the first to go when there are too many. */
export function applyChanges(store: Store, where: { global: true } | { dir: string }, changes: Change[]): Store {
  const next: Store = { ...store, global: { ...store.global }, directories: { ...store.directories } }
  const target: Level = "global" in where ? next.global : { ...(next.directories[where.dir] ?? {}) }
  for (const c of changes) {
    if ("remove" in c) delete target[c.key]
    else target[c.key] = c.value
  }
  if (Object.keys(target).length > S.keys_max) throw new SettingsError(fillPrompt(X.too_many, { max: String(S.keys_max) }))
  if ("dir" in where) {
    delete next.directories[where.dir]
    if (Object.keys(target).length) next.directories[where.dir] = target
    const paths = Object.keys(next.directories)
    for (const p of paths.slice(0, Math.max(0, paths.length - S.directories_max))) delete next.directories[p]
  }
  return next
}

/** The store without the entry of exactly that directory; `had`: whether there was one. */
export function forgetDir(store: Store, dir: string): { store: Store; had: boolean } {
  if (!Object.hasOwn(store.directories, dir)) return { store, had: false }
  const directories = { ...store.directories }
  delete directories[dir]
  return { store: { ...store, directories }, had: true }
}

// ── the file ────────────────────────────────────────────────────────────────────────────────

/** The store's file: in the person's configuration directory — their choices, never a project's. */
export const settingsFile = () => join(globalPaths.config, S.file)

/** The store as the file holds it now; an empty one when there is no file or it cannot be read. */
export function readStore(path = settingsFile()): Store {
  try {
    return parseStore(JSON.parse(readFileSync(path, "utf8")))
  } catch {
    return emptyStore()
  }
}

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM"
  }
}

/** Hold the store's lock for `fn`: created exclusively, taken over when its holder is gone or it
 *  is too old, tried for `lock_wait_ms`. */
function locked<T>(path: string, fn: () => T, o: { waitMs?: number } = {}): T {
  const lock = join(dirname(path), S.lock)
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const until = Date.now() + (o.waitMs ?? S.lock_wait_ms)
  for (;;) {
    try {
      const fd = openSync(lock, "wx", 0o600)
      writeSync(fd, String(process.pid))
      closeSync(fd)
      break
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw new SettingsError(fillPrompt(X.unwritable, { error: (e as Error).message.split("\n")[0]! }), 1)
      let stale = false
      try {
        const holder = Number(readFileSync(lock, "utf8").trim())
        stale = Date.now() - statSync(lock).mtimeMs > S.lock_stale_ms || (Number.isInteger(holder) && holder > 0 && holder !== process.pid && !alive(holder))
      } catch {
        // Gone between the two looks: the next try takes it.
        continue
      }
      if (stale) {
        try {
          unlinkSync(lock)
        } catch {}
        continue
      }
      if (Date.now() >= until) throw new SettingsError(X.locked, 1)
      sleepSync(15 + Math.floor(Math.random() * 25))
    }
  }
  try {
    return fn()
  } finally {
    try {
      if (readFileSync(lock, "utf8").trim() === String(process.pid)) unlinkSync(lock)
    } catch {}
  }
}

/** Read, change and write the store under its lock: the file is written whole, mode 0600 — a
 *  temporary file beside it, then renamed over it. A file of a newer version is not written to. */
export function updateStore(change: (s: Store) => Store, path = settingsFile(), o: { waitMs?: number } = {}): Store {
  return locked(
    path,
    () => {
      const now = readStore(path)
      if (now.version > S.version) throw new SettingsError(fillPrompt(X.newer, { version: String(now.version), known: String(S.version) }), 1)
      const next = change(now)
      if (next === now) return now
      const tmp = `${path}.${process.pid}.tmp`
      try {
        writeFileSync(tmp, `${JSON.stringify(storeJson(next), null, 2)}\n`, { mode: 0o600 })
        renameSync(tmp, path)
      } catch (e) {
        try {
          unlinkSync(tmp)
        } catch {}
        throw new SettingsError(fillPrompt(X.unwritable, { error: (e as Error).message.split("\n")[0]! }), 1)
      }
      return next
    },
    o,
  )
}

/** What holds in a directory, from the file. */
export function settingsFor(cwd: string, path = settingsFile()): Effective {
  return effective(readStore(path), realDir(cwd))
}

/** The same as a small table: the key, its value, where it comes from — three columns of known width. */
export function settingsTable(e: Effective): string[] {
  const rows = Object.keys(e.effective).map((k) => [k, e.effective[k] === null ? X.none : String(e.effective[k]), e.from[k]!])
  const all = [[X.head_key, X.head_value, X.head_from], ...rows]
  const w = [0, 1].map((i) => Math.max(...all.map((r) => r[i]!.length)))
  const line = (r: string[]) => `${r[0]!.padEnd(w[0]!)}  ${r[1]!.padEnd(w[1]!)}  ${r[2]}`
  return [fillPrompt(e.directory ? X.said_directory : X.said_no_directory, { path: e.directory?.path ?? "", cwd: e.cwd }), ...all.map(line)]
}
