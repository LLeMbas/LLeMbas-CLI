// A search returns nothing of a file `read` would ask about (harness filesystem.md, spec 3.15.0).
import { afterAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import type { Mode } from "../src/config/schema.ts"
import { DEFAULT_RULES, evaluate, toRules } from "../src/permission/evaluate.ts"
import { BUILTIN_HARDLINE } from "../src/permission/hardline.ts"
import { grepTool, globTool } from "../src/tool/search.ts"
import type { ToolContext } from "../src/tool/tool.ts"

const root = realpathSync(mkdtempSync(join(tmpdir(), "lembas-search-")))
afterAll(() => rmSync(root, { recursive: true, force: true }))
mkdirSync(join(root, "src"))
writeFileSync(join(root, ".env"), "API_KEY=made-up-value\n")
writeFileSync(join(root, "src", ".env.local"), "API_KEY=another\n")
writeFileSync(join(root, ".env.example"), "API_KEY=\n")
writeFileSync(join(root, "src", "a.ts"), "const API_KEY = process.env.API_KEY\n")
symlinkSync(join(root, ".env"), join(root, "notes.txt"))

const ctxFor = (mode: Mode): ToolContext =>
  ({
    root,
    cwd: root,
    signal: new AbortController().signal,
    readFiles: new Set(),
    fileStamps: new Map(),
    bashTimeoutMs: 1000,
    // What the engine composes (Engine.mayRead): the read tool's own answer, now.
    mayRead: (abs: string) => evaluate({ permission: "read", class: "read", patterns: [relative(root, abs) || "."], paths: [abs] }, { mode, rules: toRules(DEFAULT_RULES, "default"), hardline: BUILTIN_HARDLINE, root }).action === "allow",
  }) as ToolContext

for (const mode of ["manual", "edit", "plan"] as const)
  test(`grep in ${mode} mode returns no line of .env, and says what it left out`, async () => {
    const r = await grepTool.run({ pattern: "API_KEY" }, ctxFor(mode))
    expect(r.output).not.toContain("made-up-value")
    expect(r.output).not.toContain("another")
    expect(r.output).toContain("src/a.ts:1:")
    expect(r.output).toContain(".env.example:1:")
    expect(r.output).toContain("2 files with matches were left out")
    expect(r.output).toContain(join(root, ".env"))
  })

test("grep with include naming the file is filtered the same", async () => {
  const r = await grepTool.run({ pattern: ".", include: ".env" }, ctxFor("manual"))
  expect(r.output).not.toContain("made-up-value")
  expect(r.output).toContain("1 file with matches was left out")
})

test("grep through a link to .env is filtered when ripgrep is told to follow it by name", async () => {
  const r = await grepTool.run({ pattern: "API_KEY", path: "." , include: "notes.txt" }, ctxFor("manual"))
  expect(r.output).not.toContain("made-up-value")
})

test("auto mode asks nothing, so nothing is left out", async () => {
  const r = await grepTool.run({ pattern: "API_KEY" }, ctxFor("auto"))
  expect(r.output).toContain("made-up-value")
  expect(r.output).not.toContain("left out")
})

test("names are not content: glob lists .env", async () => {
  const r = await globTool.run({ pattern: "**/.env*" }, ctxFor("manual"))
  expect(r.output).toContain(join(root, ".env"))
})
