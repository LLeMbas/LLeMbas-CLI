// A reply that is still streaming, as it is drawn. Markdown read halfway is not the markdown it
// will be: `**bo` is two asterisks until the closing pair arrives, a lone backtick may become a
// fence, `| a | b |` is a paragraph until the line under it makes it a table. Drawn as they come,
// such pieces show their marks, then lose them — the line jumps, a block blanks and comes back.
// So the text drawn while it streams is a steady one: what is open is closed, what may still turn
// into something else waits for the line that decides it. Only the drawing: the reply itself,
// what is copied and what is stored are the text as it came. Pure.

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/
/** A line that may still become a fence: only backticks or tildes so far, three or fewer. */
const FENCE_START = /^ {0,3}(`{1,3}|~{1,3})$/
/** A table's delimiter row: `|---|:--:|`, with or without the outer pipes. */
const DELIMITER = /^ {0,3}\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/
const TABLE_ROW = /^ {0,3}\|/
/** A data row whose first cell is complete: `| 1 |`. */
const FIRST_CELL = /^ {0,3}\|?\s*[^|\s][^|]*\|/
/** A heading being written: `#`, `## Pl`. */
const HEADING = /^ {0,3}#{1,6}(\s|$)/
/** A list or quote mark with nothing after it yet. */
const BARE_MARK = /^ {0,3}([-*+]|\d{1,9}[.)]|>)\s*$/

const isFenceClose = (line: string, fence: string) => new RegExp(`^ {0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`).test(line)

/** The streaming text made steady (see above). `text` as it is when nothing in it is open. */
export function steadyMarkdown(text: string): string {
  const lines = text.split("\n")
  // The line being written: the last one (complete lines end with "\n", so after one it is "").
  const last = lines.pop() ?? ""
  // Where the complete lines leave the reader: inside a fence (which one) or not.
  let fence: string | undefined
  for (const line of lines) {
    if (fence) {
      if (isFenceClose(line, fence)) fence = undefined
      continue
    }
    const open = FENCE_OPEN.exec(line)
    if (open && !(open[1]![0] === "`" && open[2]!.includes("`"))) fence = open[1]!
  }
  if (fence) {
    // In a code block: it is closed for the drawing. A line that may be its closing fence waits.
    const body = isFencePrefix(last, fence) ? lines : [...lines, last]
    return `${body.join("\n")}\n${fence}`
  }
  // A fence being opened (its marks so far, or its info string before the newline): it waits for
  // the newline, and is drawn from then on as a closed block.
  if (FENCE_START.test(last) || FENCE_OPEN.test(last)) return trimEnd(lines).join("\n")
  // A table: its rows wait until the delimiter row under the header is complete.
  const table = pendingTable(lines, last)
  if (table !== undefined) return trimEnd(lines.slice(0, table)).join("\n")
  // A heading is drawn whole, once its line is: its marks would show until it is read as one.
  if (HEADING.test(last) || BARE_MARK.test(last)) return trimEnd(lines).join("\n")
  return [...lines, closeInline(last)].join("\n")
}

/** Square brackets that are not a link, kept as they are written. The markdown renderer reads
 *  `[Pasted text 40 lines]`, `[Image 2]` or `[1]` as a link with nowhere to go and draws it
 *  without its brackets (its grammar conceals them; an escape's backslash it would show). In a
 *  code span they stay. Code — fenced or in backticks — is left alone, and so is a real link or
 *  image (`[words](url)`), a reference and its definition, and a task's `[ ]` / `[x]`. */
export function keepBrackets(text: string): string {
  if (!text.includes("[")) return text
  let fence: string | undefined
  return text
    .split("\n")
    .map((line) => {
      if (fence) {
        if (isFenceClose(line, fence)) fence = undefined
        return line
      }
      const open = FENCE_OPEN.exec(line)
      if (open && !(open[1]![0] === "`" && open[2]!.includes("`"))) {
        fence = open[1]!
        return line
      }
      // Outside code spans only: the odd pieces between backtick runs are code.
      return line
        .split(/(`+[^`]*`+)/)
        .map((part, i, parts) =>
          i % 2
            ? part
            : part.replace(/(?<![\\!\]])\[([^[\]\n`]+)\](?![([:])/g, (m: string, _label: string, at: number) => {
                // A task's box: `- [ ] …` at the start of a list item.
                const before = parts.slice(0, i).join("") + part.slice(0, at)
                if (/^\s*([-*+]|\d{1,9}[.)])\s+$/.test(before) && /^\[[ xX]\]$/.test(m)) return m
                return `\`${m}\``
              }),
        )
        .join("")
    })
    .join("\n")
}

/** A partial line that may become `fence`'s closing line. */
function isFencePrefix(line: string, fence: string): boolean {
  const t = line.trimStart()
  return line.length - t.length <= 3 && t.length > 0 && [...t].every((ch) => ch === fence[0])
}

/** Blank lines at the end go: what follows them is not drawn yet, and a gap would open and close. */
function trimEnd(lines: string[]): string[] {
  let n = lines.length
  while (n > 0 && !lines[n - 1]!.trim()) n--
  return lines.slice(0, n)
}

/** Where a table whose delimiter row is not complete yet starts (an index into `lines`, the
 *  complete ones), or undefined when there is no such table at the end. */
function pendingTable(lines: string[], last: string): number | undefined {
  // The rows at the end that look like a table's, the line being written included.
  // (Right after a newline the line being written is empty, and the table ends above it.)
  const rows = last === "" ? lines : [...lines, last]
  let start = rows.length
  while (start > 0 && TABLE_ROW.test(rows[start - 1]!)) start--
  if (start === rows.length) return undefined
  const block = rows.slice(start)
  // The delimiter row is the second; the table is drawn once the first cell of data under it is
  // closed — before that it has no row, and is drawn as text for a moment, then as a table.
  if (block.length >= 3 && DELIMITER.test(block[1]!) && FIRST_CELL.test(block[2]!)) return undefined
  return Math.min(start, lines.length)
}

type Mark = "**" | "__" | "*" | "_" | "~~"

/** The line being written with what is open in it closed: emphasis, strong, strikethrough and a
 *  code span. A mark with nothing after it yet is left out instead; so is a link whose `](…)`
 *  has not arrived (its words come with it). */
export function closeInline(line: string): string {
  let out = ""
  const open: { mark: Mark; at: number }[] = []
  let code: { ticks: number; at: number } | undefined
  let link: number | undefined
  for (let i = 0; i < line.length; ) {
    const ch = line[i]!
    if (ch === "\\" && i + 1 < line.length) {
      out += line.slice(i, i + 2)
      i += 2
      continue
    }
    if (ch === "`") {
      let n = 1
      while (line[i + n] === "`") n++
      if (!code) code = { ticks: n, at: out.length }
      else if (code.ticks === n) code = undefined
      out += "`".repeat(n)
      i += n
      continue
    }
    if (code) {
      out += ch
      i++
      continue
    }
    if (ch === "[" && link === undefined) {
      link = out.length
      out += ch
      i++
      continue
    }
    if (ch === "]" && link !== undefined) {
      // `[words](url)` complete on this line: it is a link; anything else was text all along.
      const m = /^\]\(([^)\s]*)\)/.exec(line.slice(i))
      if (m) {
        out += m[0]
        i += m[0].length
        link = undefined
        continue
      }
      if (/^\]\([^)]*$/.test(line.slice(i)) || i === line.length - 1) {
        // The url still coming: wait for it.
        out += line.slice(i)
        break
      }
      link = undefined
      out += ch
      i++
      continue
    }
    if (ch === "*" || ch === "_" || ch === "~") {
      let n = 1
      while (line[i + n] === ch) n++
      const run = line.slice(i, i + n)
      const before = i > 0 ? line[i - 1]! : " "
      const after = line[i + n] ?? ""
      out += run
      i += n
      if (ch === "~" && n !== 2) continue
      // An underscore inside a word is a letter (snake_case).
      if (ch === "_" && /[\p{L}\p{N}]/u.test(before) && /[\p{L}\p{N}]/u.test(after)) continue
      // A run opens when a word follows it (or nothing yet: the word is coming), closes when one
      // precedes it. A bullet, or a `*` between spaces, does neither.
      const canOpen = after === "" || !/\s/.test(after)
      const canClose = !/\s/.test(before)
      let left = n
      // `***` is strong and emphasis together: read as a pair and one.
      while (left > 0) {
        const want: Mark = ch === "~" ? "~~" : left >= 2 ? (`${ch}${ch}` as Mark) : (ch as Mark)
        const at = open.map((o) => o.mark).lastIndexOf(want)
        if (canClose && at >= 0) open.splice(at)
        else if (canOpen) open.push({ mark: want, at: out.length - left })
        left -= want.length
      }
    } else {
      out += ch
      i++
    }
  }
  // A link still coming is left out from its `[`, and so is every mark opened inside it.
  const cut = link ?? Infinity
  if (code && code.at < cut) {
    // A code span with nothing in it yet: its backticks wait; otherwise it is closed.
    if (!out.slice(code.at).replace(/`/g, "").trim()) return closers(open.filter((o) => o.at < code!.at), out.slice(0, code.at))
    return closers(open.filter((o) => o.at < code!.at), out + "`".repeat(code.ticks))
  }
  return closers(open.filter((o) => o.at < cut), out.slice(0, cut))
}

/** `out` with the open marks closed, innermost first; one with nothing after it is dropped. */
function closers(open: { mark: Mark; at: number }[], out: string): string {
  let text = out
  for (let k = open.length - 1; k >= 0; k--) {
    const o = open[k]!
    if (o.at >= text.length) continue
    const inner = text.slice(o.at + o.mark.length)
    if (!inner.trim()) {
      text = text.slice(0, o.at).trimEnd()
      continue
    }
    // A closing mark must touch a word: trailing spaces stay outside it.
    const body = text.trimEnd()
    text = `${body}${o.mark}`
  }
  return text
}
