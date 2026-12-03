// What the terminal's display takes on its terminal (harness/acp.md, *The terminal's display*):
// the bytes a LLeMbas terminal writes to the display's pane, read as a terminal program reads
// keys — and nothing a person types there by accident ever becomes a message or a command.
//
// Two steps, both pure. `Reader` turns what one read returned into tokens: a bracketed paste, a
// command line that arrived whole, a key that arrived alone, a carriage return. `SurfaceInput`
// turns tokens into what the display does, given what is asked of the person right now.
import { LOOP } from "../harness.ts"

const S = LOOP.terminal.surface
const PASTE_START = "\x1b[200~"
const PASTE_END = "\x1b[201~"

export type Scroll = "up" | "down" | "page_up" | "page_down" | "home" | "end"

export type Token =
  /** A bracketed paste, complete. */
  | { t: "paste"; text: string }
  /** A carriage return (or a line feed). */
  | { t: "enter" }
  /** `/name argument` and its carriage return, whole in one read. */
  | { t: "line"; name: string; arg: string }
  /** One character that was all of a read. */
  | { t: "key"; ch: string }
  /** Escape alone. */
  | { t: "esc" }
  /** Ctrl+C alone. */
  | { t: "etx" }
  | { t: "scroll"; how: Scroll }
  /** Characters that are nothing: typed text, a line that is no command. */
  | { t: "noise" }

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/
const SCROLL: Record<string, Scroll> = { "[A": "up", "[B": "down", OA: "up", OB: "down", "[5~": "page_up", "[6~": "page_down", "[H": "home", "[F": "end", "[1~": "home", "[4~": "end", OH: "home", OF: "end" }

/** Where the escape sequence that starts at `i` ends (the index after it), or -1 when the text
 *  ends inside it. A lone ESC with nothing after it is not decided here. */
function sequenceEnd(s: string, i: number): number {
  const c = s[i + 1]
  if (c === undefined) return -1
  if (c === "[") {
    for (let j = i + 2; j < s.length; j++) {
      const k = s.charCodeAt(j)
      if (k >= 0x40 && k <= 0x7e) return j + 1
      if (k < 0x20 || k > 0x3f) return j
    }
    return -1
  }
  if (c === "O") return i + 3 <= s.length ? i + 3 : -1
  if (c === "]" || c === "P" || c === "_" || c === "^" || c === "X") {
    for (let j = i + 2; j < s.length; j++) {
      if (s[j] === "\x07" && c === "]") return j + 1
      if (s[j] === "\x1b" && s[j + 1] === "\\") return j + 2
    }
    return -1
  }
  // Escape and one more character: a key with alt.
  return i + 2
}

/** Reads what the pane's terminal delivers, one read at a time (`kind: input`). */
export class Reader {
  /** Inside a paste that has not ended yet: its text so far. */
  private paste: string | undefined
  /** The start of an escape sequence the last read ended in. */
  private carry = ""

  /** The tokens of one read. */
  push(chunk: string): Token[] {
    const out: Token[] = []
    let s = this.carry + chunk
    this.carry = ""
    // Whether a command line may start here: the start of the read, or after a CR or a paste in it.
    let start = true
    // The plain characters of this read that are no command and no key.
    let plain = 0
    const alone = [...s].length === 1 && this.paste === undefined
    let i = 0
    const noise = () => {
      if (plain) out.push({ t: "noise" })
      plain = 0
    }
    while (i < s.length) {
      if (this.paste !== undefined) {
        const end = s.indexOf(PASTE_END, i)
        if (end === -1) {
          // The end mark may be cut by the read: keep what could be its beginning.
          let keep = 0
          for (let k = Math.min(PASTE_END.length - 1, s.length - i); k > 0; k--) if (PASTE_END.startsWith(s.slice(s.length - k))) ((keep = k), (k = 0))
          this.paste += s.slice(i, s.length - keep)
          this.carry = s.slice(s.length - keep)
          if (this.paste.length > S.paste_max_bytes * 2) this.paste = this.paste.slice(0, S.paste_max_bytes * 2)
          i = s.length
          break
        }
        out.push({ t: "paste", text: this.paste + s.slice(i, end) })
        this.paste = undefined
        i = end + PASTE_END.length
        start = true
        continue
      }
      const c = s[i]!
      if (c === "\x1b") {
        if (s.startsWith(PASTE_START, i)) {
          noise()
          this.paste = ""
          i += PASTE_START.length
          continue
        }
        if (i === s.length - 1) {
          // Escape as the whole read is the key; at the end of a longer one, the start of a
          // sequence the next read finishes.
          if (s.length === 1) out.push({ t: "esc" })
          else this.carry = "\x1b"
          i++
          break
        }
        const end = sequenceEnd(s, i)
        if (end === -1) {
          this.carry = s.slice(i)
          i = s.length
          break
        }
        const how = SCROLL[s.slice(i + 1, end)]
        if (how) (noise(), out.push({ t: "scroll", how }))
        // Any other sequence — a terminal's reply, a key with a modifier — is nothing at all.
        i = end
        start = false
        continue
      }
      if (c === "\r" || c === "\n") {
        noise()
        out.push({ t: "enter" })
        // CR LF is one.
        i += c === "\r" && s[i + 1] === "\n" ? 2 : 1
        start = true
        continue
      }
      if (c === "/" && start) {
        const cr = s.slice(i).search(/[\r\n]/)
        const line = cr === -1 ? undefined : s.slice(i, i + cr)
        if (line !== undefined && !CONTROL.test(line) && Buffer.byteLength(line, "utf8") <= S.line_max_bytes) {
          const m = /^\/([a-z][a-z0-9-]*)(?:[ \t]+(.*))?$/.exec(line.trimEnd())
          if (m && (S.commands as string[]).includes(m[1]!)) {
            noise()
            out.push({ t: "line", name: m[1]!, arg: (m[2] ?? "").trim() })
            i += cr
            i += s[i] === "\r" && s[i + 1] === "\n" ? 2 : 1
            start = true
            continue
          }
        }
      }
      if (alone) {
        out.push(c === "\x03" ? { t: "etx" } : CONTROL.test(c) ? { t: "noise" } : { t: "key", ch: s })
        i = s.length
        break
      }
      plain++
      start = false
      i++
    }
    noise()
    return out
  }
}

/** What is asked of the person now, as far as the keys care. */
export interface Expecting {
  /** An approval is open; `always`: its card offers it. */
  approval?: { always: boolean }
  /** A question is open, with this many options to choose from by a digit. */
  question?: { options: number }
}

export type Action =
  /** The person's words: a question, words for the running turn, or the answer to a question. */
  | { a: "say"; text: string }
  | { a: "command"; name: string; arg: string }
  | { a: "allow" }
  | { a: "always" }
  /** `a` where no "always" is offered: said, decides nothing. */
  | { a: "no_always" }
  | { a: "deny" }
  | { a: "option"; n: number }
  | { a: "skip" }
  | { a: "stop" }
  | { a: "scroll"; how: Scroll }

/** The text of a paste as it is sent: plain, its ends trimmed, cut to the most a paste may be. */
export function pastedText(text: string): string {
  let s = text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "")
  if (Buffer.byteLength(s, "utf8") > S.paste_max_bytes) {
    const b = Buffer.from(s, "utf8")
    let at = S.paste_max_bytes
    while (at > 0 && (b[at]! & 0xc0) === 0x80) at--
    s = b.subarray(0, at).toString("utf8")
  }
  return s.trim()
}

/** Tokens into what the display does (`kind: input`). */
export class SurfaceInput {
  private reader = new Reader()
  /** A paste that waits for its carriage return. */
  private pending: string | undefined

  /** What one read means, given what is asked now. */
  feed(chunk: string, expecting: Expecting = {}): Action[] {
    const out: Action[] = []
    for (const tok of this.reader.push(chunk)) {
      if (tok.t === "paste") {
        this.pending = pastedText(tok.text) || undefined
        continue
      }
      if (tok.t === "enter") {
        if (this.pending !== undefined) out.push({ a: "say", text: this.pending })
        this.pending = undefined
        continue
      }
      if (tok.t === "scroll") {
        out.push({ a: "scroll", how: tok.how })
        continue
      }
      // Anything else drops a paste that was not sent.
      this.pending = undefined
      if (tok.t === "line") out.push({ a: "command", name: tok.name, arg: tok.arg })
      else if (tok.t === "etx") out.push({ a: "stop" })
      else if (tok.t === "esc") {
        if (expecting.approval) out.push({ a: "deny" })
        else if (expecting.question) out.push({ a: "skip" })
      } else if (tok.t === "key") {
        const k = tok.ch
        if (expecting.approval) {
          if (k === S.keys.allow) out.push({ a: "allow" })
          else if (k === S.keys.deny) out.push({ a: "deny" })
          else if (k === S.keys.always) out.push(expecting.approval.always ? { a: "always" } : { a: "no_always" })
        } else if (expecting.question) {
          const n = S.option_keys.indexOf(k) + 1
          if (k === S.keys.deny) out.push({ a: "skip" })
          else if (n >= 1 && n <= expecting.question.options) out.push({ a: "option", n })
        }
      }
    }
    return out
  }
}

/** The mode a display is asked for (`kind: mode`): the mode, or the sentence it is refused with. */
export function surfaceMode(asked: string): { mode: "manual" | "auto" } | { refused: string } {
  const m = asked.trim().toLowerCase()
  if ((S.modes as string[]).includes(m)) return { mode: m as "manual" | "auto" }
  if (m === "edit") return { refused: S.texts.no_edit }
  if (m === "plan") return { refused: S.texts.no_plan }
  return { refused: S.texts.bad_mode.replace("{{mode}}", m.replace(/[^\x20-\x7e]/g, "").slice(0, 40) || "(none)") }
}

/** What `lembas_ask` says the keys are: `yn`, `yan`, `1-3n`, `n`. */
export function askKeys(e: Expecting): string {
  if (e.approval) return `${S.keys.allow}${e.approval.always ? S.keys.always : ""}${S.keys.deny}`
  if (e.question) return `${e.question.options > 1 ? `1-${e.question.options}` : e.question.options === 1 ? "1" : ""}${S.keys.deny}`
  return ""
}

const ID = S.ask_id
const ID_WORD = new RegExp(`^${ID.prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[${ID.alphabet}]{${ID.length}}$`)

/** A new id for what is asked (spec 3.15.0, loop.json `terminal.surface.ask_id`): `#k3f9`. */
export function newAskId(random: () => number = Math.random): string {
  let id = ID.prefix
  for (let i = 0; i < ID.length; i++) id += ID.alphabet[Math.floor(random() * ID.alphabet.length)]
  return id
}

/** An answer command's argument (`kind: ask_id`): the id it names first, if any, and the rest. */
export function splitAskId(arg: string): { id?: string; rest: string } {
  const words = arg.trim().split(/\s+/).filter(Boolean)
  if (words[0] && ID_WORD.test(words[0])) return { id: words[0], rest: words.slice(1).join(" ") }
  return { rest: words.join(" ") }
}
