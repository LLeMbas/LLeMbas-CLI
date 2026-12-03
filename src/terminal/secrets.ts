// Whether a shell line looks as if it holds a secret (harness loop.json `terminal.secrets`, spec
// 3.15.0): the one table for the line typed into `lembas complete --shell`, its history, and the
// command blocks of a terminal context. A match keeps the line from leaving the machine — no
// request, the history line left out, the command replaced before the model sees it.
import { LOOP } from "../harness.ts"

const S = LOOP.terminal.secrets

type Entry = { name: string; pattern: string; ignore_case: boolean; only?: string }
const ENTRIES = (S.patterns as Entry[]).map((e) => ({ ...e, re: new RegExp(e.pattern, e.ignore_case ? "i" : "") }))
const WORD = new RegExp(`[${S.token.chars}]{${S.token.min_length},}`, "g")

/** Shannon entropy of a string, in bits per character. */
function bitsPerChar(s: string): number {
  const counts = new Map<string, number>()
  for (const c of s) counts.set(c, (counts.get(c) ?? 0) + 1)
  let h = 0
  for (const n of counts.values()) {
    const p = n / s.length
    h -= p * Math.log2(p)
  }
  return h
}

/** A word that looks like a generated key: long, of key characters, mixed, and random enough. */
export function secretToken(line: string): string | undefined {
  for (const m of line.matchAll(WORD)) {
    const w = m[0]
    if (/\d/.test(w) && /[a-z]/.test(w) && /[A-Z]/.test(w) && bitsPerChar(w) >= S.token.min_bits_per_char) return w
  }
  return undefined
}

/** The name of the rule a line matches (for a debug line: never the line itself), or undefined.
 *  `history`: a line of the shell's history, where the broader entries apply too. */
export function secretIn(line: string, where: "line" | "history" = "line"): string | undefined {
  for (const e of ENTRIES) if ((!e.only || e.only === where) && e.re.test(line)) return e.name
  return secretToken(line) ? "token" : undefined
}

export const SECRET_PLACEHOLDER: string = S.placeholder
