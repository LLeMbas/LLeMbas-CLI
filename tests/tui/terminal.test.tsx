// A LLeMbas terminal hands a running TUI a context and a question in ONE write (harness acp.md,
// *A terminal as the client*): `/terminal-context <file>` and Enter, then the question as a
// bracketed paste and Enter. The real Root reads exactly those bytes in one read.
import { afterEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { testRender } from "@opentui/solid"
import { createApp } from "../../src/app.ts"
import { Bus } from "../../src/bus/index.ts"
import { paths } from "../../src/config/paths.ts"
import { terminalEnv } from "../../src/terminal/env.ts"
import { StatePublisher } from "../../src/terminal/uservars.ts"
import { Root } from "../../src/tui/app.tsx"
import { findCommand } from "../../src/tui/commands.ts"
import { createView } from "../../src/tui/state.ts"
import { DEFAULT_THEME } from "../../src/tui/theme.ts"
import { delta, fakeProvider, usage, type Fake } from "../fake-provider.ts"
import { TN } from "../terminal-names.ts"

let stop: (() => void) | undefined
let fake: Fake | undefined
afterEach(() => {
  stop?.()
  stop = undefined
  delete process.env[TN.version]
})

test("/terminal-context is a command in a LLeMbas terminal only", () => {
  expect(findCommand("terminal-context")).toBeUndefined()
  process.env[TN.version] = "1.0.0"
  expect(findCommand("terminal-context")?.name).toBe("terminal-context")
  expect(findCommand("terminal")?.name).toBe("terminal")
})

test("one write — the command line, Enter, the question as a bracketed paste, Enter — attaches the context and sends the question", async () => {
  process.env[TN.version] = "1.0.0"
  fake = fakeProvider([{ chunks: [delta({ content: "The oven test failed." }), usage(100, 5)] }])
  mkdirSync(paths.config, { recursive: true })
  writeFileSync(join(paths.config, "connections.yaml"), `connections:\n  fake:\n    type: webui\n    url: ${fake.url}\n    models:\n      fake/coder: { context: 32768 }\n`, { mode: 0o600 })
  writeFileSync(join(paths.config, "config.yaml"), "model: fake/coder\ndisplays: false\n")
  const cwd = mkdtempSync(join(tmpdir(), "lembas-tui-"))
  Bun.spawnSync(["git", "init", "-q", cwd])
  const file = join(realpathSync(mkdtempSync(join(tmpdir(), "lembas-tty-"))), "context.json")
  writeFileSync(file, JSON.stringify({ version: 1, pane: 7, blocks: [{ command: "make test", exit: null, output: "FAIL src/oven.test.ts" }] }), { mode: 0o600 })
  const bus = new Bus()
  const view = createView(bus)
  const app = createApp({ cwd, asker: view.asker, bus, store: false, terminal: terminalEnv({ [TN.version]: "1.0.0" }) })
  // Before the screen is up the prompt box takes nothing: no state is published as idle.
  const states: string[] = []
  const pub = new StatePublisher({ session: () => undefined, title: () => undefined, model: () => "m", mode: () => "manual", effort: () => "", atPrompt: () => app.terminal!.atPrompt }, (b) => {
    const m = /lembas_state=([A-Za-z0-9+/=]*)/.exec(b)
    if (m) states.push(Buffer.from(m[1]!, "base64").toString())
  }, { debounceMs: 1 })
  app.terminal!.onPrompt = () => pub.poke()
  pub.start(bus)
  expect(states).toEqual([""])
  const setup = await testRender(() => <Root app={app} view={view} theme={DEFAULT_THEME} onQuit={() => {}} />, { width: 100, height: 30 })
  stop = () => (pub.stop(), fake?.stop(), setup.renderer.destroy(), void app.close())
  const settle = async () => {
    for (let i = 0; i < 4; i++) (await Bun.sleep(20), await setup.renderOnce())
  }
  await settle()
  expect(states).toEqual(["", "idle"])
  // The terminal's one write.
  setup.renderer.stdin.emit("data", Buffer.from(`/terminal-context ${file}\r\x1b[200~why did the test fail?\x1b[201~\r`))
  const end = Date.now() + 8000
  while (Date.now() < end && !setup.captureCharFrame().includes("The oven test failed.")) await settle()
  const frame = setup.captureCharFrame()
  expect(frame).toContain("terminal context: 1 command from pane 7")
  expect(frame).toContain("why did the test fail?")
  expect(frame).toContain("The oven test failed.")
  // The content is the model's to read, not the transcript's to show.
  expect(frame).not.toContain("FAIL src/oven.test.ts")
  const said = JSON.stringify(fake.requests[0].messages.at(-1))
  expect(said).toContain("why did the test fail?")
  expect(said).not.toContain("/terminal-context")
  // A status the terminal does not know reads as a command with none.
  expect(said).toContain("<command>\\n$ make test\\nFAIL src/oven.test.ts\\n</command>")
  expect(existsSync(file)).toBe(false)
})
