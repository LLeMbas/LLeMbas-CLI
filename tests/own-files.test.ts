// The CLI's own data and state directories are the person's alone (S2): made 0700, an existing
// looser one tightened; the session database 0600 even when it was made with a looser mode.
import { afterEach, beforeEach, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ownDir, paths } from "../src/config/paths.ts"
import { Store } from "../src/session/store.ts"

let home: string
let before: string | undefined
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "lembas-own-"))
  before = process.env.LEMBAS_HOME
  process.env.LEMBAS_HOME = home
})
afterEach(() => {
  if (before === undefined) delete process.env.LEMBAS_HOME
  else process.env.LEMBAS_HOME = before
  rmSync(home, { recursive: true, force: true })
})

const mode = (p: string) => statSync(p).mode & 0o777

test("a new directory is 0700, an existing looser one is tightened", () => {
  expect(mode(ownDir(paths.state))).toBe(0o700)
  chmodSync(paths.state, 0o775)
  expect(mode(ownDir(paths.state))).toBe(0o700)
})

test("the session database and its directory are the person's alone, existing ones included", () => {
  mkdirSync(paths.data, { recursive: true, mode: 0o775 })
  chmodSync(paths.data, 0o775)
  const file = join(paths.data, "sessions.db")
  writeFileSync(file, "")
  chmodSync(file, 0o644)
  const s = new Store()
  s.db.close()
  expect(mode(paths.data)).toBe(0o700)
  expect(mode(file)).toBe(0o600)
})
