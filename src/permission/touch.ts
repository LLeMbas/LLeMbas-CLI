// What a command line touches (harness permission/rules.md §5): the files its words name, read
// the way the shell and the program will read them — and, where a word cannot be read that way,
// the answer "not sure", which is never "safe".
import { homedir } from "node:os"
import { basename, join, resolve } from "node:path"
import { shellWords, splitCommand, type Word } from "./bash.ts"
import { shellInner, substitutions, unwrap } from "./hardline.ts"
import SPEC from "../../harness/permission/hardline.json"

const C = SPEC.commands
const KNOWN = new Set(C.known_variables)
const READERS = new Set(C.readers)
const PATTERN_FIRST = new Set(C.pattern_first)
const CD = new Set(C.cd)
const DEVICES = /^\/dev\/(null|zero|stdin|stdout|stderr|tty|u?random)$/
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/

/** The longest command line that is analysed at all (UTF-8 bytes). */
export const MAX_COMMAND_BYTES = C.max_bytes

export interface Touched {
  /** Every path the line names, absolute (not yet real). */
  paths: string[]
  /** Those it may write: a redirection's target, and every path named by a command that is not
   *  known to only read what it names. */
  writes: string[]
  /** A word could not be resolved to a definite path or a definite non-path. */
  unsure: boolean
}

/** What a glob names, as the shell would expand it — dotfiles included, to be safe. Undefined
 *  when it names too many to judge one by one. */
function expandGlob(abs: string): string[] | undefined {
  const parts = abs.split("/")
  const at = parts.findIndex((x) => /[*?[]/.test(x))
  const base = parts.slice(0, at).join("/") || "/"
  const out: string[] = []
  try {
    for (const f of new Bun.Glob(parts.slice(at).join("/")).scanSync({ cwd: base, dot: true, onlyFiles: false, followSymlinks: false })) {
      out.push(join(base, f))
      if (out.length > C.glob_max) return undefined
    }
  } catch {}
  return out.length ? out : [abs]
}

const sub = (w: Word, from: number, to = w.text.length): Word => ({ text: w.text.slice(from, to), mask: w.mask.slice(from, to) })
const cat = (...ws: Word[]): Word => ({ text: ws.map((w) => w.text).join(""), mask: ws.map((w) => w.mask).join("") })

/** Brace expansion, the shell's first step: `a{b,c}d` is `abd acd`. Undefined for what is not
 *  modelled (a sequence `{1..9}`, or more words than the spec's cap). A brace without an
 *  unquoted comma is text (`HEAD@{1}`). */
function braces(w: Word, budget = { n: C.brace_max }): Word[] | undefined {
  for (let i = 0; i < w.text.length; i++) {
    if (w.text[i] !== "{" || w.mask[i] !== "u") continue
    // `${` is a parameter expansion, not a brace list.
    if (i > 0 && w.text[i - 1] === "$" && w.mask[i - 1] !== "s") continue
    let depth = 0
    const cuts: number[] = []
    let close = -1
    for (let j = i; j < w.text.length; j++) {
      if (w.mask[j] !== "u") continue
      const ch = w.text[j]
      if (ch === "{") depth++
      else if (ch === "}" && --depth === 0) {
        close = j
        break
      } else if (ch === "," && depth === 1) cuts.push(j)
    }
    if (close < 0) return [w]
    if (!cuts.length) {
      if (/^.+\.\..+$/.test(w.text.slice(i + 1, close))) return undefined
      continue
    }
    const out: Word[] = []
    const marks = [i, ...cuts, close]
    for (let k = 0; k + 1 < marks.length; k++) {
      const part = cat(sub(w, 0, i), sub(w, marks[k]! + 1, marks[k + 1]!), sub(w, close + 1))
      const more = braces(part, budget)
      if (!more) return undefined
      out.push(...more)
      if ((budget.n -= more.length) < 0) return undefined
    }
    return out
  }
  return [w]
}

/** Tilde and parameter expansion of one word. Undefined when the word holds an expansion that is
 *  not modelled: `~name`, any variable but the known ones, a command substitution, a special
 *  parameter. What comes out is text (quoted), except that glob characters stay live. */
function expand(w: Word, vars: Record<string, string>): string | undefined {
  let out = ""
  let i = 0
  if (w.text[0] === "~" && w.mask[0] === "u") {
    if (w.text.length > 1 && w.text[1] !== "/") return undefined
    out = vars.HOME!
    i = 1
  }
  for (; i < w.text.length; i++) {
    const ch = w.text[i]!
    const live = w.mask[i] !== "s"
    if (ch === "`" && live) return undefined
    if (ch !== "$" || !live) {
      out += ch
      continue
    }
    const rest = w.text.slice(i + 1)
    const name = /^(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/.exec(rest)
    if (name) {
      const v = name[1] ?? name[2]!
      if (!KNOWN.has(v) || vars[v] === undefined) return undefined
      out += vars[v]
      i += name[0].length
      continue
    }
    // `$(`, `${…}` of another shape, `$?`, `$1`, `$@`…: the shell puts something there.
    if (/^[({?$!@*#\-0-9]/.test(rest)) return undefined
    out += ch
  }
  return out
}

function unparen(w: Word): Word {
  let a = 0
  let b = w.text.length
  while (a < b && w.text[a] === "(" && w.mask[a] === "u" && w.text[a + 1] !== ")") a++
  while (b > a && w.text[b - 1] === ")" && w.mask[b - 1] === "u") b--
  // `<(`, `>(`, `$(` keep their parenthesis: they are judged as what they are.
  return a === 0 && b === w.text.length ? w : sub(w, a, b)
}

export function touched(line: string, cwd: string): Touched {
  const t: Touched = { paths: [], writes: [], unsure: false }
  if (Buffer.byteLength(line, "utf8") > MAX_COMMAND_BYTES) return { ...t, unsure: true }
  read(line, [resolve(cwd)], t, 0)
  t.paths = [...new Set(t.paths)]
  t.writes = [...new Set(t.writes)]
  return t
}

function read(line: string, start: string[], t: Touched, depth: number): void {
  if (depth > 3) return void (t.unsure = true)
  // What a substitution runs names files too: `echo $(cat .env)`.
  for (const inner of substitutions(line)) read(inner, start, t, depth + 1)
  // The directories the line's commands may run in: where it starts, and wherever a `cd` in it
  // goes. A relative path is judged in each (a `cd` in a subshell does not move the next
  // command, and one outside does).
  let dirs = start
  const open = shellWords(line)
    .map((x) => [...x.text].map((ch, i) => (x.mask[i] === "u" ? ch : "x")).join(""))
    .join(" ")
    .replace(/&&|>&|&>/g, " ")
  const sequence = !/[()|&{}]/.test(open)
  for (const c of splitCommand(line).commands) {
    // A subshell's parentheses are the shell's, not part of a name: `(cd x; cat y)`.
    let w = shellWords(c).map(unparen).filter((x) => x.text !== "")
    while (w.length > 1 && ASSIGN.test(w[0]!.text)) w = w.slice(1)
    const texts = w.map((x) => x.text)
    const plain = unwrap(texts, (inner) => read(inner, dirs, t, depth + 1))
    const prog = basename(plain[0] ?? "")
    const inner = shellInner(plain)
    if (inner !== undefined) read(inner, dirs, t, depth + 1)
    const reader = READERS.has(prog)
    const vars = (dir: string): Record<string, string> => ({ HOME: homedir(), PWD: dir })

    /** One candidate path: expanded, resolved in every directory, recorded. */
    const name = (cand: Word, write: boolean): string[] => {
      const found: string[] = []
      if (!cand.text) return found
      const parts = braces(cand)
      if (!parts) return (t.unsure = true), found
      for (const part of parts)
        for (const dir of dirs) {
          const text = expand(part, vars(dir))
          if (text === undefined) {
            t.unsure = true
            continue
          }
          if (DEVICES.test(text)) continue
          const abs = resolve(dir, text)
          const names = /[*?[]/.test(abs) ? expandGlob(abs) : [abs]
          if (!names) {
            t.unsure = true
            continue
          }
          found.push(...names)
          t.paths.push(...names)
          if (write) t.writes.push(...names)
        }
      return found
    }

    let skipPattern = PATTERN_FIRST.has(prog) && !texts.some((x) => C.pattern_options.some((o) => x === o || x.startsWith(o + "=")) || /^-[A-Za-z]*[ef]/.test(x))
    let pending: "read" | "write" | "skip" | undefined
    const moved: string[] = []
    for (const a of w.slice(1)) {
      if (pending) {
        if (pending !== "skip") name(a, pending === "write")
        pending = undefined
        continue
      }
      // A redirection, where the operator is the shell's own (not quoted).
      const op = /^(\d*|&)(<<<|<<-?|<>|<|>>|>\||>)(&?)/.exec(a.text)
      if (op && !a.mask.slice(0, op[0].length).includes("s") && !a.mask.slice(0, op[0].length).includes("d") && !a.text.startsWith("<(") && !a.text.startsWith(">(")) {
        const target = sub(a, op[0].length)
        const kind = op[2]!.startsWith("<<") ? "skip" : op[2] === "<" ? "read" : "write"
        // `2>&1`, `>&-`: a descriptor, not a file.
        if (op[3] && /^(\d+|-)$/.test(target.text)) continue
        if (!target.text) pending = kind
        else if (kind !== "skip") name(target, kind === "write")
        continue
      }
      if (a.text === "-" || a.text === "--") continue
      if (a.text.startsWith("-")) {
        // A path may ride on an option: `--file=PATH`, `-fPATH`. Every value an option could
        // carry is judged as a path; one that is not a path resolves harmlessly.
        const eq = a.text.indexOf("=")
        if (eq > 0) name(sub(a, eq + 1), !reader)
        if (!a.text.startsWith("--")) {
          if (a.text.length > 256) t.unsure = true
          else for (let i = 2; i < a.text.length && /^[A-Za-z0-9]$/.test(a.text[i - 1]!); i++) name(sub(a, i), !reader)
        }
        continue
      }
      if (skipPattern) {
        skipPattern = false
        // The pattern is the shell's word first: an expansion in it is still not known.
        if (braces(a) === undefined || expand(a, vars(dirs[0]!)) === undefined) t.unsure = true
        continue
      }
      const found = name(a, !reader)
      // `if=PATH`, `VAR=PATH` as an operand.
      const eq = a.text.indexOf("=")
      if (eq > 0) name(sub(a, eq + 1), !reader)
      if (CD.has(prog) && !moved.length) moved.push(...found)
    }
    if (CD.has(prog)) {
      const to = moved.length ? moved : w.length === 1 ? [homedir()] : []
      // `cd -`, `cd "$d"`: somewhere this reader does not know.
      if (!to.length) t.unsure = true
      // In a plain sequence the next command runs where `cd` went; inside a subshell, a pipe or
      // a background job it may not, so both places are judged.
      dirs = to.length && sequence ? [...new Set(to)] : [...new Set([...dirs, ...to])]
      if (dirs.length > 16) {
        dirs = dirs.slice(0, 16)
        t.unsure = true
      }
    }
  }
}
