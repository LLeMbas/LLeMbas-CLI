// Permission evaluation: rules (OpenCode's shape — last match wins), modes (LLeMbas CLI's four),
// and the hardline floor (Hermes) underneath everything.
import { projectRunsCode } from "../runs-code.ts"
import { within } from "../within.ts"
import { lstatSync, readlinkSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, relative, resolve } from "node:path"
import { localRoot } from "../config/paths.ts"
import { renamePermissionKeys, type Action, type Mode, type PermissionConfig } from "../config/schema.ts"
import { prefix } from "./arity.ts"
import { splitCommand, words } from "./bash.ts"
import { hardlineCommand, plainCommands, protectedPath, type HardlineRule } from "./hardline.ts"
import { MAX_COMMAND_BYTES, touched } from "./touch.ts"
import { match } from "./wildcard.ts"
import DEFAULTS from "../../harness/permission/defaults.json"
import ARITY from "../../harness/permission/arity.json"

export interface Rule {
  permission: string
  pattern: string
  action: Action
  /** Added by an "always allow" answer: it never overrides a deny somebody wrote. */
  learned?: boolean
  /** Where it was written. A project's rule never loosens what the user's own global config says. */
  source?: "default" | "global" | "project"
}

/** Every tool belongs to one class; modes are defined over classes. */
export type ToolClass = "read" | "write" | "execute" | "interact"

export interface PermissionRequest {
  /** The permission key: read, edit, bash, glob, grep, list, ask_user, web_fetch… */
  permission: string
  class: ToolClass
  /** What the rules are matched against: project-relative paths, or the command line. */
  patterns: string[]
  /** Absolute paths the call touches (file tools). */
  paths?: string[]
  /** The raw command line (bash). */
  command?: string
  /** Asked every time, whatever the mode or the rules say — with this reason, and no "always"
   *  answer (the settings tool loosening the mode). A deny still denies. */
  alwaysAsk?: string
  /** The "always allow" patterns to offer, when they are not the patterns themselves. */
  always?: string[]
  /** A command typed into the person's own terminal (terminal_run; harness permission/rules.md
   *  §4): judged as a `bash` call of the line first — what bash would refuse is refused — then,
   *  outside auto mode, asked every time with this reason and no "always" answer. */
  typed?: string
  /** With `typed`, in the terminal's display (rules.md §4 step 4): outside auto mode the command
   *  is not asked on a card but placed at the person's prompt without Enter — allowed to be
   *  placed, with this reason. What bash would refuse is still refused. */
  placed?: string
}

export interface Decision {
  action: Action
  reason: string
  /** Suggested "always allow" patterns for this request. */
  always: string[]
  /** The paths outside the project that the call is asked about (`external_directory`): an
   *  "always" answer makes a rule for each of them too (rules.md §3), or it would change nothing. */
  outside?: string[]
}

/** The rules an "always" answer to `d` makes (permission/rules.md §3, spec 3.15.0): one per
 *  offered pattern under the call's permission, and one `external_directory` rule per path outside
 *  the project the call was asked about. `save`: whether it may be written to a project's
 *  configuration — never for a path outside the project (a machine's paths are not the project's). */
export function alwaysRules(req: Pick<PermissionRequest, "permission">, d: Decision): { rule: Rule; save: boolean }[] {
  const made = d.always.map((pattern) => ({ rule: { permission: req.permission, pattern, action: "allow" as const, learned: true }, save: true }))
  // Without a rule of its permission, an outside path stays asked whatever was remembered for the call.
  if (!made.length) return []
  for (const pattern of d.outside ?? []) made.push({ rule: { permission: "external_directory", pattern, action: "allow" as const, learned: true }, save: false })
  return made
}

// The rules every session starts from: the harness spec's (harness/permission/defaults.json).
// A key the spec still writes under a former name (defaults.json says `todo`) is read as the key
// it is now, as a user's config is.
const USER_ONLY = new Set<string>(DEFAULTS.user_only)

export const DEFAULT_RULES = renamePermissionKeys(DEFAULTS.rules) as PermissionConfig

export function toRules(config: PermissionConfig, source?: Rule["source"]): Rule[] {
  const rules: Rule[] = []
  for (const [permission, v] of Object.entries(config)) {
    if (typeof v === "string") rules.push({ permission, pattern: "*", action: v, ...(source ? { source } : {}) })
    else for (const [pattern, action] of Object.entries(v)) rules.push({ permission, pattern, action, ...(source ? { source } : {}) })
  }
  return rules
}

/** Whether rule `a` speaks of less than rule `b`: everything `a`'s permission and pattern take in
 *  is taken in by `b`'s, and they are not the same rule (`read *.env` under `read *`, and `read *`
 *  under `* *`). */
export function narrowerThan(a: Pick<Rule, "permission" | "pattern">, b: Pick<Rule, "permission" | "pattern">): boolean {
  if (a.permission === b.permission && a.pattern === b.pattern) return false
  return match(a.permission, b.permission) && match(a.pattern, b.pattern)
}

/** What stands in a new rule's way, so that making it would change nothing or loosen what was
 *  written on purpose: the person's own (global) rule, or any written deny, that takes in all the
 *  new rule would — and is stricter. Such a rule is changed where it was written. */
export function standsInTheWay(rule: Pick<Rule, "permission" | "pattern" | "action">, rules: Rule[]): Rule | undefined {
  return rules.findLast((r) => !r.learned && RANK[r.action] > RANK[rule.action] && (r.source === "global" || r.action === "deny") && match(rule.permission, r.permission) && match(rule.pattern, r.pattern))
}

/** The written rules a new rule does not change, because they are stricter and speak of less
 *  than it (or are the person's own): what "still applies" after it is made. */
export function stillStricter(rule: Pick<Rule, "permission" | "pattern" | "action">, rules: Rule[]): Rule[] {
  return rules.filter((r) => !r.learned && RANK[r.action] > RANK[rule.action] && match(r.permission, rule.permission) && match(r.pattern, rule.pattern) && narrowerThan(r, rule))
}

/** What the rules say of a permission and pattern, before any mode: undefined where none speaks
 *  (the call is then asked or allowed by its class and the mode). */
export function ruleAction(permission: string, pattern: string, rules: Rule[]): Action | undefined {
  return lookupRule(permission, pattern, rules)?.action
}

/** The rule that decides (harness permission/rules.md §2). The last matching rule is the
 *  candidate. One made after the written ones — a project's, an "always" answer, one set in a
 *  menu — gives way to whichever of these is stricter than it, the strictest deciding:
 *  a narrower written rule (`read: allow` leaves `read *.env: ask` asking) — unless a later
 *  written rule narrows that one again, which then speaks for the case; the person's own
 *  answer (their config's last matching rule, of any breadth); and, for an "always" answer, a
 *  written deny. A candidate from the defaults or the person's own config decides as it is. */
function lookupRule(permission: string, pattern: string, rules: Rule[]): Rule | undefined {
  // A user-only permission (defaults.json `user_only`: the settings tool) is decided by the
  // defaults and the person's own config alone: no project's rule and none made in a session is
  // read for it, by whatever key it matches (`sett*`, `*`).
  const own = USER_ONLY.has(permission)
  const matches = (r: Rule) => !(own && (r.source === "project" || r.learned || r.source === undefined)) && match(permission, r.permission) && match(pattern, r.pattern)
  const hit = rules.findLast(matches)
  if (!hit || !(hit.source === "project" || hit.learned)) return hit
  // A narrower rule that a later one narrows again is set aside (spec 3.9.0): `read *.env.*: ask`
  // gives way to `read *.env.example: allow` written after it, as it does without the candidate.
  const narrower = rules.filter((r) => r !== hit && !r.learned && matches(r) && narrowerThan(r, hit))
  // …or writes again: the same permission and pattern, later, is the rule as it stands now.
  const floors: Rule[] = narrower.filter((r, i) => !narrower.slice(i + 1).some((later) => narrowerThan(later, r) || (later.permission === r.permission && later.pattern === r.pattern)))
  const mine = rules.findLast((r) => r.source === "global" && !r.learned && matches(r))
  if (mine) floors.push(mine)
  if (hit.learned) {
    const written = rules.findLast((r) => !r.learned && matches(r))
    if (written?.action === "deny") floors.push(written)
  }
  return floors.reduce((best, r) => (RANK[r.action] > RANK[best.action] ? r : best), hit)
}

/** What making a rule would do (permission/rules.md §3), before anything is changed: nothing —
 *  the action is already in force; refused, by the rule in its way; or made, leaving `still`, the
 *  stricter narrower rules that go on applying. `written`: the rules of the defaults, the
 *  person's config and the project; `all`: those and the session's own. */
export function judgeNewRule(rule: Pick<Rule, "permission" | "pattern" | "action">, written: Rule[], all: Rule[] = written): { result: "unchanged" } | { result: "refused"; by: Rule } | { result: "made"; still: Rule[] } {
  if (ruleAction(rule.permission, rule.pattern, all) === rule.action) return { result: "unchanged" }
  const by = standsInTheWay(rule, written)
  if (by) return { result: "refused", by }
  return { result: "made", still: stillStricter(rule, written) }
}

/** Whether an allow would cover something a written rule denies (its pattern, read as text,
 *  matches the allow): `git push *` covers `git push --force *`. */
export function shadowsDeny(allow: Rule, rules: Rule[]): boolean {
  return rules.some((r) => !r.learned && r.action === "deny" && match(allow.permission, r.permission) && match(r.pattern, allow.pattern))
}

function lookup(permission: string, pattern: string, rules: Rule[]): Action {
  return lookupRule(permission, pattern, rules)?.action ?? "ask"
}

const RANK: Record<Action, number> = { allow: 0, ask: 1, deny: 2 }
const strictest = (a: Action, b: Action): Action => (RANK[a] >= RANK[b] ? a : b)

export interface Context {
  mode: Mode
  rules: Rule[]
  hardline: HardlineRule[]
  /** Absolute project root; paths outside it are "external". */
  root: string
  /** Absolute plan directory: the one place plan mode may write. */
  planDir?: string
  /** The project directory (.agent): its config, agents, commands and skills are not edits. */
  projectDir?: string
  /** The branch checked out in a directory, for the floor's reading of a bare forced push
   *  (default: asked of git). */
  branch?: (cwd: string) => string | undefined
}

/** The branch checked out in `cwd`; undefined when there is none or git does not say. */
export function currentBranch(cwd: string): string | undefined {
  try {
    const r = Bun.spawnSync(["git", "-C", cwd, "symbolic-ref", "--short", "-q", "HEAD"], { stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout: 2000 })
    const out = r.exitCode === 0 ? r.stdout.toString().trim() : ""
    return out || undefined
  } catch {
    return undefined
  }
}

const inside = within

/** A path as the filesystem will see it: symlinks in its longest existing part resolved. So a
 *  link inside the project that points out of it is outside, and one to ~/.ssh is ~/.ssh. */
export function realPath(p: string, depth = 0): string {
  const rest: string[] = []
  let head = p
  for (;;) {
    try {
      return join(realpathSync(head), ...rest)
    } catch {
      // A link whose target does not exist yet is still a link: writing through it creates the
      // target, wherever that is. Followed by hand, as the filesystem would.
      try {
        if (depth < 40 && lstatSync(head).isSymbolicLink()) return realPath(join(resolve(dirname(head), readlinkSync(head)), ...rest), depth + 1)
      } catch {}
      const up = dirname(head)
      if (up === head) return p
      rest.unshift(basename(head))
      head = up
    }
  }
}

/** Files edit mode does not change unasked: git's own (config and hooks run programs) and the
 *  project's config, agents, commands and skills (they change what LLeMbas CLI itself does). */
function guardedEdit(p: string, projectDir?: string): boolean {
  return projectRunsCode(p, projectDir)
}

export function evaluate(req: PermissionRequest, ctx: Context): Decision {
  if (req.typed !== undefined && req.command !== undefined) return evaluateTyped(req, ctx)
  const d = evaluateRules(req, ctx)
  if (req.alwaysAsk && d.action !== "deny") return { action: "ask", reason: req.alwaysAsk, always: [] }
  return d
}

/** rules.md §4: a command typed into the person's terminal. */
function evaluateTyped(req: PermissionRequest, ctx: Context): Decision {
  const line = req.command!
  // A line too long to read is never typed unasked, and never placed (rules.md §5).
  if (tooLong(line)) return { action: ctx.mode === "plan" ? "deny" : "ask", reason: TOO_LONG, always: [] }
  // 1. As bash would judge it: the hardline, bash's rules, the files it names, plan mode.
  const { typed: _typed, placed: _placed, ...rest } = req
  const asBash = evaluateRules({ ...rest, permission: "bash" }, ctx)
  if (asBash.action === "deny") return { ...asBash, always: [] }
  // 2. A deny written for this permission itself, by each command and its plain spellings.
  const split = splitCommand(line)
  for (const p of [...(split.commands.length ? split.commands : [line]), ...plainCommands(line)])
    if (lookupRule(req.permission, p, ctx.rules)?.action === "deny") return { action: "deny", reason: "denied by permission rules", always: [] }
  // 3. Auto mode: bash's answer.
  if (ctx.mode === "auto") return { action: "allow", reason: asBash.reason, always: [] }
  // 4. The terminal's display: placed at the person's prompt, not entered — their Enter approves.
  if (req.placed !== undefined) return { action: "allow", reason: req.placed, always: [] }
  // 5. Asked every time, once: no rule allows it and nothing is remembered.
  return { action: "ask", reason: req.typed!, always: [] }
}

const TOO_LONG = `the command is longer than ${MAX_COMMAND_BYTES / 1024} KiB: too long to check, so it is asked about in every mode`
const tooLong = (line: string) => Buffer.byteLength(line, "utf8") > MAX_COMMAND_BYTES

function evaluateRules(req: PermissionRequest, ctx: Context): Decision {
  // 0. A line too long to read is not read (rules.md §5): neither the floor nor the rules could
  // be trusted on it in bounded time, so it is asked about — in auto mode too — and refused
  // where a mode refuses what it cannot allow.
  if (req.command !== undefined && tooLong(req.command)) return { action: ctx.mode === "plan" ? "deny" : "ask", reason: TOO_LONG, always: [] }
  // 1. The floor.
  if (req.command) {
    const hit = hardlineCommand(req.command, ctx.hardline, () => ({ branch: ctx.branch ? ctx.branch(req.paths?.[0] ?? ctx.root) : currentBranch(req.paths?.[0] ?? ctx.root) }))
    if (hit) return { action: "deny", reason: `refused: ${hit.description} (hardline rule ${hit.id})`, always: [] }
  }
  // Where each path really is: a symlink is judged by what it points to.
  const root = realPath(ctx.root)
  // Local mode's own files are inside the project but not of it: judged as ~/.config is
  // otherwise, as outside — save its worktrees, where a session works.
  const own = localRoot()
  const local = own === undefined ? undefined : realPath(own)
  const inRoot = (p: string) => inside(p, root) && !(local && inside(p, local) && !inside(p, join(local, "data", "worktrees")))
  const real = (req.paths ?? []).map(realPath)
  if (req.class === "write") {
    for (const [i, p] of real.entries()) {
      const guarded = protectedPath(req.paths![i]!) ?? protectedPath(p)
      if (guarded) return { action: "deny", reason: `refused: ${guarded} is never written by a tool`, always: [] }
    }
  }

  // 2. Rules. Every pattern is looked up; the strictest answer wins.
  let patterns = req.patterns
  let unsafe: string[] = []
  if (req.command !== undefined) {
    const split = splitCommand(req.command)
    patterns = split.commands.length ? split.commands : [req.command]
    unsafe = split.unsafe
  }
  let ruled: Action = "allow"
  for (const p of patterns.length ? patterns : ["*"]) ruled = strictest(ruled, lookup(req.permission, p, ctx.rules))
  // An allow cannot be trusted when the line does something the split cannot see.
  if (ruled === "allow" && unsafe.length) ruled = "ask"
  // A written deny is not walked past by another spelling: `sudo -u x git push`, `env A=1 git
  // push`, `timeout 5 git push` or `sh -c "git push"` is also judged as plain `git push`. Only a
  // deny is taken from the plain spelling; an allow there would loosen what the line asks.
  if (req.command !== undefined && ruled !== "deny")
    for (const p of plainCommands(req.command)) if (lookup(req.permission, p, ctx.rules) === "deny") ruled = "deny"

  // A command is also judged by the files it names: `cat .env` reads .env, `cat ~/.ssh/id` is
  // outside the project, whatever the allow rule for `cat *` says.
  let named: string[] = []
  if (req.command !== undefined) {
    const c = touched(req.command, real[0] ?? root)
    // The protected paths hold for a command as for a tool (modes.json `floor`): what a line
    // may write there is refused in every mode. Reading is not: that is asked, as outside.
    for (const p of c.writes) {
      const guarded = protectedPath(p) ?? protectedPath(realPath(p))
      if (guarded) return { action: "deny", reason: `refused: ${guarded} is never written by a tool, and this command names it without being one that only reads`, always: [] }
    }
    named = c.paths.map(realPath)
    // A word that could not be read as a definite path or a definite non-path: not known safe.
    if (c.unsure && ruled === "allow") ruled = "ask"
  }
  // Reading a file by another tool (grep, glob, list) or a command follows the read rules too.
  if (req.permission !== "read" && (req.class === "read" || req.command !== undefined))
    for (const p of [...(req.command === undefined ? real : []), ...named])
      if (inRoot(p)) ruled = strictest(ruled, lookup("read", relative(root, p) || ".", ctx.rules))
  // And read by where it really is: a link named notes.txt that points at .env reads .env.
  if (req.permission === "read")
    for (const p of real) if (inRoot(p)) ruled = strictest(ruled, lookup("read", relative(root, p) || ".", ctx.rules))

  const external = [...real, ...named].filter((p) => !inRoot(p))
  let externalAction: Action = "allow"
  for (const p of external) externalAction = strictest(externalAction, lookup("external_directory", p, ctx.rules))

  const always = alwaysPatterns(req, patterns)

  if (ruled === "deny") return { action: "deny", reason: "denied by permission rules", always }
  if (externalAction === "deny") return { action: "deny", reason: `outside the project: ${external.join(", ")}`, always }

  // 3. The mode.
  switch (ctx.mode) {
    case "auto":
      return { action: "allow", reason: "auto mode", always }

    case "plan": {
      const planDir = ctx.planDir === undefined ? undefined : realPath(ctx.planDir)
      const planWrite =
        req.class === "write" && planDir !== undefined && inside(planDir, root) && real.length > 0 && real.every((p) => inside(p, planDir))
      if (planWrite) return { action: "allow", reason: "plan file", always }
      if (req.class === "read" || req.class === "interact") return withExternal(ruled, externalAction, external, always)
      if (ruled === "allow") return withExternal("allow", externalAction, external, always)
      return {
        action: "deny",
        reason: "plan mode: only reading and already-approved actions; write the plan under .agent/plans and call plan_submit",
        always,
      }
    }

    case "edit": {
      // Files, named: a tool that touches no path (skill_manage, an MCP tool) is not file work,
      // whatever its class, and keeps asking.
      const projectDir = ctx.projectDir === undefined ? undefined : realPath(ctx.projectDir)
      const fileWork =
        (req.class === "read" || req.class === "write") &&
        req.command === undefined &&
        real.length > 0 &&
        !(req.class === "write" && real.some((p) => guardedEdit(p, projectDir)))
      // Edit mode lifts the catch-all `"*": ask`, not a rule somebody wrote for this tool
      // (reading `.env` still asks).
      const specificAsk = patterns.some((p) => {
        const r = lookupRule(req.permission, p, ctx.rules)
        return r?.action === "ask" && r.permission !== "*"
      })
      if (fileWork && external.length === 0 && !specificAsk) return { action: "allow", reason: "edit mode", always }
      return withExternal(ruled, externalAction, external, always)
    }

    case "manual":
      return withExternal(ruled, externalAction, external, always)
  }
}

function withExternal(ruled: Action, ext: Action, external: string[], always: string[]): Decision {
  const action = strictest(ruled, ext)
  const reason = action === "allow" ? "allowed by rules" : ext !== "allow" ? `outside the project: ${external.join(", ")}` : "needs approval"
  return { action, reason, always, ...(action === "ask" && ext === "ask" && always.length ? { outside: external } : {}) }
}

/** Commands that run another command, or can: approving one with `*` would approve anything. */
const EXACT_ONLY = new Set(ARITY.exact_only)

/** "Always allow" patterns: the arity prefix of each command (`git commit *`), or the exact paths.
 *  None for a line of several commands where one runs others (`curl x | sh`, `find . | xargs rm`):
 *  "always" would store `curl *` and `sh`, and from then on any `curl … | sh` ran unasked. */
export function alwaysPatterns(req: PermissionRequest, patterns: string[]): string[] {
  if (req.always) return req.always
  if (req.command === undefined) return patterns
  if (patterns.length > 1 && patterns.some((c) => EXACT_ONLY.has(basename(words(c)[0] ?? "")))) return []
  const out = new Set<string>()
  for (const c of patterns) {
    const w = words(c)
    if (EXACT_ONLY.has(basename(w[0] ?? ""))) {
      out.add(c)
      continue
    }
    const head = prefix(w)
    if (!head.length) continue
    out.add(head.length < w.length ? `${head.join(" ")} *` : head.join(" "))
  }
  return [...out]
}
