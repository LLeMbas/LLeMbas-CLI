import { stat } from "node:fs/promises"
import { isAbsolute, join, relative } from "node:path"
import { z } from "zod"
import { absPath, defineTool, showPath, ToolError, truncate, type ToolContext } from "./tool.ts"
import { described } from "../harness.ts"

const IGNORED = ["node_modules", ".git", "dist", "build", ".venv", "venv", "__pycache__", "target", ".next", ".cache"]
const hasRg = Bun.which("rg") !== null

async function run(cmd: string[], cwd: string, signal: AbortSignal): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe", signal })
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
  return { code, out, err }
}

/** Files under `dir`, honouring .gitignore when ripgrep is present. */
async function listFiles(dir: string, glob: string | undefined, ctx: ToolContext): Promise<string[]> {
  // Spawning in a directory that does not exist fails as "posix_spawn 'rg' ENOENT", which reads
  // as ripgrep missing.
  const st = await stat(dir).catch(() => undefined)
  if (!st) throw new ToolError(`No such file or directory: ${dir}`)
  if (!st.isDirectory()) throw new ToolError(`Not a directory: ${dir}`)
  if (hasRg) {
    const args = ["rg", "--files", "--hidden", "--glob", "!.git"]
    if (glob) args.push("--glob", glob)
    const r = await run(args, dir, ctx.signal)
    if (r.code > 1) throw new ToolError(r.err.trim())
    return r.out.split("\n").filter(Boolean)
  }
  const out: string[] = []
  for await (const f of new Bun.Glob(glob ?? "**/*").scan({ cwd: dir, dot: true, onlyFiles: true })) {
    if (f.split("/").some((seg) => IGNORED.includes(seg))) continue
    out.push(f)
  }
  return out
}

/** What a search says of the files it did not return lines from (filesystem.md). */
export function leftOut(files: string[]): string {
  const shown = files.slice(0, 5).join(", ") + (files.length > 5 ? ", …" : "")
  return `(${files.length} ${files.length === 1 ? "file with matches was" : "files with matches were"} left out: reading ${files.length === 1 ? "it" : "them"} needs the person's approval — use read on one to ask: ${shown})`
}

export const globTool = defineTool({
  ...described("glob"),
  access: "glob",
  schema: z.object({
    pattern: z.string(),
    path: z.string().optional(),
  }),
  permission: (a, ctx) => {
    const abs = absPath(a.path ?? ".", ctx)
    return { permission: "glob", class: "read", patterns: [a.pattern], paths: [abs] }
  },
  async run(a, ctx) {
    const dir = absPath(a.path ?? ".", ctx)
    const files = await listFiles(dir, a.pattern, ctx)
    const withTime = await Promise.all(files.map(async (f) => ({ f, t: (await stat(join(dir, f)).catch(() => undefined))?.mtimeMs ?? 0 })))
    withTime.sort((x, y) => y.t - x.t)
    // Absolute, as every answer names a path (filesystem.md, *Paths*).
    const shown = withTime.slice(0, 200).map((x) => join(dir, x.f))
    const more = files.length > 200 ? `\n(${files.length - 200} more — narrow the pattern)` : ""
    return { output: (shown.join("\n") || "No files found.") + more, title: `${a.pattern} · ${files.length} files`, meta: { hits: files.length } }
  },
})

export const grepTool = defineTool({
  ...described("grep"),
  access: "grep",
  schema: z.object({
    pattern: z.string(),
    path: z.string().optional(),
    include: z.string().optional(),
    ignore_case: z.boolean().optional(),
    literal: z.boolean().optional(),
  }),
  permission: (a, ctx) => {
    const abs = absPath(a.path ?? ".", ctx)
    return { permission: "grep", class: "read", patterns: [a.pattern], paths: [abs] }
  },
  async run(a, ctx) {
    const target = absPath(a.path ?? ".", ctx)
    const lines: string[] = []
    // A search over a directory reads every file in it. Nothing of a file `read` would ask about
    // or refuse comes back (the permission above judged the directory, not each file): it is
    // left out, and said — the model can `read` one, which asks.
    const left = new Set<string>()
    const judged = new Map<string, boolean>()
    const keep = (abs: string): boolean => {
      // Outside the project the person answered for the directory itself (external_directory),
      // and the read rules are the project's.
      if (abs === target || !ctx.mayRead || !(abs === ctx.root || abs.startsWith(ctx.root.endsWith("/") ? ctx.root : ctx.root + "/"))) return true
      let ok = judged.get(abs)
      if (ok === undefined) judged.set(abs, (ok = ctx.mayRead(abs)))
      if (!ok) left.add(abs)
      return ok
    }
    if (!(await stat(target).catch(() => undefined))) throw new ToolError(`No such file or directory: ${target}`)
    if (hasRg) {
      // --null: the file's name ends at a NUL, so it is read exactly, whatever it holds.
      const args = ["rg", "--line-number", "--no-heading", "--with-filename", "--null", "--color", "never", "--hidden", "--glob", "!.git", "--max-columns", "400", "--max-columns-preview"]
      if (a.ignore_case) args.push("-i")
      if (a.literal) args.push("-F")
      if (a.include) args.push("--glob", a.include)
      args.push("-e", a.pattern, target)
      const r = await run(args, ctx.root, ctx.signal)
      if (r.code > 1) throw new ToolError(r.err.trim() || `rg exited ${r.code}`)
      for (const l of r.out.split("\n")) {
        if (!l) continue
        const nul = l.indexOf("\0")
        if (nul < 0) lines.push(l)
        else if (keep(isAbsolute(l.slice(0, nul)) ? l.slice(0, nul) : join(ctx.root, l.slice(0, nul)))) lines.push(`${l.slice(0, nul)}:${l.slice(nul + 1)}`)
      }
    } else {
      let re: RegExp
      try {
        re = new RegExp(a.literal ? a.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : a.pattern, a.ignore_case ? "i" : "")
      } catch (e) {
        throw new ToolError(`invalid regex: ${(e as Error).message}`)
      }
      const st = await stat(target)
      const files = st.isDirectory() ? (await listFiles(target, a.include, ctx)).map((f) => join(target, f)) : [target]
      for (const f of files) {
        if (!keep(f)) continue
        const text = await Bun.file(f).text().catch(() => "")
        if (text.includes("\0")) continue
        text.split("\n").forEach((l, i) => {
          if (re.test(l)) lines.push(`${f}:${i + 1}:${l.slice(0, 400)}`)
        })
        if (lines.length > 1000) break
      }
    }
    const more = lines.length > 200 ? `\n(${lines.length - 200} more matches — narrow the search)` : ""
    // The commonest miss: searching for code text like `len(x)` as a regex, where ( ) are a group.
    const hint = !lines.length && !a.literal && /[()[\]{}.*+?|\\^$]/.test(a.pattern) ? " The pattern is a regular expression; to search for the text as written, set literal: true." : ""
    const out = left.size ? `\n${leftOut([...left])}` : ""
    return { output: truncate(lines.slice(0, 200).join("\n") || "No matches." + hint) + more + out, title: `/${a.pattern}/ · ${lines.length} matches`, meta: { hits: lines.length } }
  },
})

/** A listing's order (filesystem.md, *A listing*): directories first, then by name in code-point
 *  order. */
export function byListing(x: string, y: string): number {
  const dirs = Number(y.endsWith("/")) - Number(x.endsWith("/"))
  if (dirs) return dirs
  const a = [...x].map((c) => c.codePointAt(0)!)
  const b = [...y].map((c) => c.codePointAt(0)!)
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!
  return a.length - b.length
}

export const listTool = defineTool({
  ...described("list"),
  access: "list",
  schema: z.object({
    path: z.string().optional(),
    depth: z.number().int().min(1).max(6).optional(),
  }),
  permission: (a, ctx) => {
    const abs = absPath(a.path ?? ".", ctx)
    return { permission: "list", class: "read", patterns: [showPath(abs, ctx)], paths: [abs] }
  },
  async run(a, ctx) {
    const dir = absPath(a.path ?? ".", ctx)
    const depth = a.depth ?? 2
    const files = await listFiles(dir, undefined, ctx)
    const tree = new Map<string, Set<string>>()
    for (const f of files) {
      const segs = f.split("/")
      for (let i = 0; i < Math.min(segs.length, depth); i++) {
        const parent = segs.slice(0, i).join("/")
        const name = segs[i]! + (i < segs.length - 1 ? "/" : "")
        if (!tree.has(parent)) tree.set(parent, new Set())
        tree.get(parent)!.add(name)
      }
    }
    const out: string[] = []
    const walk = (parent: string, indent: string) => {
      const kids = [...(tree.get(parent) ?? [])].sort(byListing)
      for (const k of kids) {
        if (out.length >= 400) return
        out.push(indent + k)
        if (k.endsWith("/")) walk(parent ? `${parent}/${k.slice(0, -1)}` : k.slice(0, -1), indent + "  ")
      }
    }
    walk("", "")
    // Cut at 400 lines, saying so (filesystem.md, *A listing*).
    const more = out.length >= 400 ? "\n(more entries — list a directory further down)" : ""
    return { output: (out.join("\n") || "(empty)") + more, title: `${relative(ctx.root, dir) || "."}/ · ${files.length} files`, meta: { hits: files.length } }
  },
})
