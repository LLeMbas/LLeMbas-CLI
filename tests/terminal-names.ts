// The terminal's names as the terminal tests spell them (harness/acp.md, *Recognising the
// terminal*): LLeMbas TERM's, or — with LEMBAS_TEST_TERMINAL_NAMES=before, which
// scripts/test-terminal-names.sh sets to run the same files again — the ones a terminal released
// before the rename uses. The CLI reads both; the tests therefore pass in both.
import { LOOP } from "../src/harness.ts"

const T = LOOP.terminal
const before = process.env.LEMBAS_TEST_TERMINAL_NAMES === "before"

export const TN = before
  ? { ...T.env.before, statusMagic: T.status.magic_before, inputMagic: T.place.input.magic_before, dir: T.status.dir_name_before, before: true }
  : { version: T.env.version, pane: T.env.pane, executable: T.env.executable, status_dir: T.env.status_dir, statusMagic: T.status.magic, inputMagic: T.place.input.magic, dir: T.status.dir_name, before: false }

/** What `terminalEnv` adds for the family in use: `{ before: true }`, or nothing. */
export const BEFORE: { before?: true } = before ? { before: true } : {}
