// A terminal as the client (harness/acp.md, spec 3.12.0): recognising a LLeMbas terminal by the
// environment it gives every pane, and what this CLI says of itself to one.
//
// Without LLEMBAS_TTY nothing of src/terminal/ applies: no user var is written, the two tools are
// in no list, and a context file is refused in words.
import { isAbsolute } from "node:path"
import { HARNESS_VERSION, LOOP } from "../harness.ts"
import { VERSION } from "../version.ts"

const T = LOOP.terminal

export interface TerminalEnv {
  /** The terminal's version, as it said it. */
  version: string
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

/** The terminal this process runs in, or undefined: not one (`kind: env`). */
export function terminalEnv(env: Record<string, string | undefined> = process.env): TerminalEnv | undefined {
  const version = (env[T.env.version] ?? "").trim()
  if (!version) return undefined
  const pane = paneId(env[T.env.pane] ?? "")
  const exe = env[T.env.executable] ?? ""
  const executable = exe && isAbsolute(exe) && !CONTROL.test(exe) ? exe : undefined
  return {
    version: version.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, 100),
    ...(pane !== undefined ? { pane } : {}),
    ...(executable ? { executable } : {}),
    multiplexed: T.env.multiplexers.some((k) => !!env[k]),
  }
}

/** `lembas --version --json`: one object, one line. */
export function versionJson(): string {
  return JSON.stringify({ name: "lembas", version: VERSION, harness_spec: HARNESS_VERSION, terminal_contract: T.contract, capabilities: T.features })
}
