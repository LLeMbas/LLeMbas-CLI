// A terminal as the client (harness/acp.md, spec 3.12.0): recognising a LLeMbas terminal by the
// environment it gives every pane, and what this CLI says of itself to one.
//
// Without LLEMBAS_TERM (or, from a terminal before the rename, LLEMBAS_TTY) nothing of
// src/terminal/ applies: no user var is written, the two tools are in no list, and a context file
// is refused in words.
//
// The terminal was renamed (contract 4, spec 3.15.0). THIS FILE IS THE ONE PLACE that knows there
// are two spellings: `terminalNames` says which family of names holds in an environment, and
// `isMagic` reads a file's first line in either. Nothing else in the program names a variable, a
// directory or a first line of the terminal's.
import { isAbsolute } from "node:path"
import { HARNESS_VERSION, LOOP } from "../harness.ts"
import { VERSION } from "../version.ts"

const T = LOOP.terminal

export interface TerminalEnv {
  /** The terminal's version, as it said it. */
  version: string
  /** The terminal said it in the names from before the rename (`LLEMBAS_TTY…`). */
  before?: true
  /** The pane this process runs in, where the terminal named one. */
  pane?: number
  /** The absolute path of the terminal's command-line program, where it named one. */
  executable?: string
  /** A multiplexer sits between this process and the terminal: escape sequences do not reach it. */
  multiplexed: boolean
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/

/** The pane id of a context or of the environment: a whole number from 0 to `pane_max`. */
export function paneId(v: unknown): number | undefined {
  if (typeof v === "string" && /^\d{1,10}$/.test(v)) v = Number(v)
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= T.context.pane_max ? v : undefined
}

/** The names that hold in an environment: the variables the terminal set and the directory its
 *  files are in by default. */
export interface TerminalNames {
  version: string
  pane: string
  executable: string
  status_dir: string
  dir_name: string
  /** The family from before the rename. */
  before: boolean
}

const NAMES: TerminalNames = { version: T.env.version, pane: T.env.pane, executable: T.env.executable, status_dir: T.env.status_dir, dir_name: T.status.dir_name, before: false }
const NAMES_BEFORE: TerminalNames = { ...T.env.before, dir_name: T.status.dir_name_before, before: true }

/** Which family of names holds here — a whole family, never a mix: the new one when its version
 *  variable is set, else the one from before the rename when that one's is, else the new one
 *  (not a terminal). A renamed terminal started from inside an old one inherits the old one's
 *  variables: its own must not be completed from them. */
export function terminalNames(env: Record<string, string | undefined> = process.env): TerminalNames {
  if ((env[NAMES.version] ?? "").trim()) return NAMES
  if ((env[NAMES_BEFORE.version] ?? "").trim()) return NAMES_BEFORE
  return NAMES
}

/** The names of the family a recognised terminal spoke in: decided once, when it was recognised. */
export const namesOf = (t: TerminalEnv): TerminalNames => (t.before ? NAMES_BEFORE : NAMES)

/** Every variable either family sets: what a child that must not look like it runs in the
 *  terminal has taken out of its environment. */
export const TERMINAL_VARIABLES: readonly string[] = [NAMES, NAMES_BEFORE].flatMap((n) => [n.version, n.pane, n.executable, n.status_dir])

/** Whether a file's first line is the mark of `what`, in the new spelling or the one before. */
export function isMagic(line: string | undefined, what: "status" | "input"): boolean {
  const m = what === "status" ? T.status : T.place.input
  return line === `${m.magic}=${m.version}` || line === `${m.magic_before}=${m.version}`
}

/** The terminal this process runs in, or undefined: not one (`kind: env`). */
export function terminalEnv(env: Record<string, string | undefined> = process.env): TerminalEnv | undefined {
  const N = terminalNames(env)
  const version = (env[N.version] ?? "").trim()
  if (!version) return undefined
  const pane = paneId(env[N.pane] ?? "")
  const exe = env[N.executable] ?? ""
  const executable = exe && isAbsolute(exe) && !CONTROL.test(exe) ? exe : undefined
  return {
    version: version.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, 100),
    ...(N.before ? { before: true as const } : {}),
    ...(pane !== undefined ? { pane } : {}),
    ...(executable ? { executable } : {}),
    multiplexed: T.env.multiplexers.some((k) => !!env[k]),
  }
}

/** `lembas --version --json`: one object, one line. */
export function versionJson(): string {
  return JSON.stringify({ name: "lembas", version: VERSION, harness_spec: HARNESS_VERSION, terminal_contract: T.contract, capabilities: T.features })
}
