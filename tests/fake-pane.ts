// A stand-in for a LLeMbas terminal's command-line program that plays one pane (harness acp.md,
// *Acting in the person's pane*, *A command placed at the prompt*): `cli get-text` prints the
// pane's screen; `cli send-text` with a carriage return "runs" the command — the pane's status
// record moves one prompt on, with `ran=1` — and without one only puts the text at the prompt,
// as a terminal does. What the person then does with a placed line, the test does: `enter`,
// `dismiss`.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { TN } from "./terminal-names.ts"

export const statusText = (r: { id: string; seq: number; state?: string; exit?: number; ran?: boolean; more?: string }) =>
  `${TN.statusMagic}=1\nid=${r.id}\nseq=${r.seq}\nstate=${r.state ?? "prompt"}\n${r.exit !== undefined ? `exit=${r.exit}\n` : ""}${r.ran ? "ran=1\n" : ""}${r.more ?? ""}`

export function fakePane(dir: string, o: { exit?: number; screen?: string; record?: boolean; pane?: number; prompt?: string; output?: string } = {}) {
  const exe = join(dir, "lembas-tty")
  const status = join(dir, "status")
  mkdirSync(status, { recursive: true })
  const file = join(status, `pane-${o.pane ?? 7}.status`)
  const prompt = o.prompt ?? "~ $ "
  const output = o.output ?? "output of the command"
  writeFileSync(join(dir, "screen.txt"), o.screen ?? prompt)
  writeFileSync(join(dir, "seq"), "1")
  if (o.record !== false) writeFileSync(file, statusText({ id: "sh.1", seq: 1 }), { mode: 0o600 })
  writeFileSync(
    exe,
    `#!/bin/sh
printf '%s\\n' "$*" >> "${dir}/calls"
if [ "$2" = get-text ]; then cat "${dir}/screen.txt"; exit 0; fi
raw=$(cat; printf x); raw=\${raw%x}
cr=$(printf '\\r')
case "$raw" in
  *"$cr"*) ;;
  *) printf '%s\\n' "$raw" >> "${dir}/placed"; printf '%s%s' "$(cat "${dir}/screen.txt")" "$raw" > "${dir}/screen.txt"; exit 0 ;;
esac
cmd=$(printf '%s' "$raw" | tr -d '\\r')
printf '%s\\n' "$cmd" >> "${dir}/typed"
${o.record === false ? "exit 0" : ""}
n=$(($(cat "${dir}/seq") + 1)); echo $n > "${dir}/seq"
printf '${prompt}%s\\n${output}\\n${prompt}' "$cmd" > "${dir}/screen.txt"
umask 077
printf '${TN.statusMagic}=1\\nid=sh.1\\nseq=%s\\nstate=prompt\\nexit=${o.exit ?? 0}\\nran=1\\n' "$n" > "${file}.tmp" && mv "${file}.tmp" "${file}"
`,
    { mode: 0o755 },
  )
  const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "")
  const next = () => {
    const n = Number(read("seq")) + 1
    writeFileSync(join(dir, "seq"), String(n))
    return n
  }
  const write = (text: string) => {
    writeFileSync(`${file}.tmp`, text, { mode: 0o600 })
    renameSync(`${file}.tmp`, file)
  }
  /** The command standing at the prompt now: what was placed last. */
  const standing = () => read("placed").trimEnd().split("\n").at(-1) ?? ""
  return {
    exe,
    dir,
    statusDir: status,
    statusFile: file,
    /** What was typed and entered, a line each. */
    typed: () => read("typed"),
    /** What was placed at the prompt without Enter, a line each. */
    placed: () => read("placed"),
    calls: () => read("calls"),
    screen: (s: string) => writeFileSync(join(dir, "screen.txt"), s),
    record: write,
    /** The person presses Enter — on the line as placed, or on `line`, what they made of it. */
    enter(p: { line?: string; exit?: number; running?: boolean } = {}) {
      const line = p.line ?? standing()
      if (p.running) {
        writeFileSync(join(dir, "screen.txt"), `${prompt}${line}\n`)
        return write(statusText({ id: "sh.1", seq: Number(read("seq")), state: "running" }))
      }
      writeFileSync(join(dir, "screen.txt"), `${prompt}${line}\n${output}\n${prompt}`)
      write(statusText({ id: "sh.1", seq: next(), exit: p.exit ?? 0, ran: true }))
    },
    /** The person presses Ctrl+C on the line: a new prompt, and no command ran. */
    dismiss() {
      writeFileSync(join(dir, "screen.txt"), `${prompt}${standing()}^C\n${prompt}`)
      write(statusText({ id: "sh.1", seq: next(), exit: 130 }))
    },
    /** The person clears the line and does not press Enter. */
    clear() {
      writeFileSync(join(dir, "screen.txt"), prompt)
    },
  }
}
