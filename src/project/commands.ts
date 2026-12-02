// Custom slash commands: markdown files in ~/.config/lembas/commands/ and (in a trusted
// project) .agent/commands/. The file name is the command; YAML frontmatter may give a
// description, a model and a mode; the body is the prompt. In the body:
//   $ARGUMENTS   everything after the command     $1 … $9   the arguments one by one
//   !`command`   replaced by that command's output — run in the project only when the session
//                would run it as a bash call without asking; the arguments are its $1 … $9
//   @path        attached like any @reference
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { basename, join } from "node:path"
import { parse } from "yaml"
import { paths } from "../config/paths.ts"
import { hardlineCommand, type HardlineRule } from "../permission/hardline.ts"
import { words } from "../permission/bash.ts"
import { ENV } from "../tool/bash.ts"

export interface CustomCommand {
  name: string
  description: string
  model?: string
  mode?: string
  body: string
  source: "global" | "project"
  file: string
}

function load(dir: string, source: CustomCommand["source"]): CustomCommand[] {
  if (!existsSync(dir)) return []
  const out: CustomCommand[] = []
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".md")) continue
    const file = join(dir, f)
    const raw = readFileSync(file, "utf8")
    const fm = /^---\n([\s\S]*?)\n---\n?/.exec(raw)
    let meta: Record<string, unknown> = {}
    try {
      meta = fm ? ((parse(fm[1]!) as Record<string, unknown>) ?? {}) : {}
    } catch {}
    const body = fm ? raw.slice(fm[0].length) : raw
    out.push({
      name: basename(f, ".md").toLowerCase().replace(/[^a-z0-9_-]/g, "-"),
      description: String(meta.description ?? body.trim().split("\n")[0]!.slice(0, 60)),
      model: typeof meta.model === "string" ? meta.model : undefined,
      mode: typeof meta.mode === "string" ? meta.mode : undefined,
      body,
      source,
      file,
    })
  }
  return out
}

/** Global commands, then the project's (a project command overrides a global one of that name). */
export function customCommands(projectDir: string | undefined): CustomCommand[] {
  const byName = new Map<string, CustomCommand>()
  for (const c of load(join(paths.config, "commands"), "global")) byName.set(c.name, c)
  if (projectDir) for (const c of load(join(projectDir, "commands"), "project")) byName.set(c.name, c)
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** What is decided for one `` !`…` `` before it runs: the session's own answer for a `bash` call
 *  of that line (harness permission/rules.md §6). */
export type SubstitutionJudge = (command: string) => { action: "allow" | "ask" | "deny"; reason: string }

/** How long a substitution may take: it is a quick look, read before the prompt is sent. */
export const SUBSTITUTION_TIMEOUT_MS = 10_000

/** The prompt a command sends (rules.md §6). `$ARGUMENTS` and `$1…$9` are filled in the text —
 *  in one pass, so nothing in the arguments is read as a placeholder again. Inside a
 *  `` !`…` `` nothing is filled in: the line is run as written, with the arguments as the
 *  shell's own positional parameters and `$ARGUMENTS` in its environment — data, never part of
 *  the command line — and only when `judge` allows a `bash` call of it without asking. */
export function expandCommand(cmd: CustomCommand, args: string, root: string, hardline: HardlineRule[], judge: SubstitutionJudge): string {
  const list = words(args)
  const fill = (text: string) => text.replace(/\$(ARGUMENTS|\d)/g, (_, n: string) => (n === "ARGUMENTS" ? args : (list[Number(n) - 1] ?? "")))
  const run = (command: string): string => {
    // The floor, on the line as written and as it reads with the arguments in place.
    const hit = hardlineCommand(command, hardline) ?? hardlineCommand(fill(command), hardline)
    if (hit) return `[not run — ${hit.description}]`
    const d = judge(command)
    if (d.action === "deny") return `[not run — ${d.reason}]`
    if (d.action === "ask") return `[not run — \`${command}\` needs the person's approval here; run it with bash if its output is needed]`
    const r = Bun.spawnSync(["bash", "-c", command, "lembas", ...list], { cwd: root, stdout: "pipe", stderr: "pipe", stdin: "ignore", timeout: SUBSTITUTION_TIMEOUT_MS, env: { ...ENV, ARGUMENTS: args } })
    const out = (r.stdout.toString() + r.stderr.toString()).trim()
    return r.exitedDueToTimeout ? `${out}\n[stopped after ${SUBSTITUTION_TIMEOUT_MS / 1000} s]`.trim() : out
  }
  let out = ""
  let at = 0
  for (const m of cmd.body.matchAll(/!`([^`]+)`/g)) {
    out += fill(cmd.body.slice(at, m.index)) + run(m[1]!)
    at = m.index + m[0].length
  }
  return (out + fill(cmd.body.slice(at))).trim()
}
