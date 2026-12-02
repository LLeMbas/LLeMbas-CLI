// The terminal's display in OpenTUI's test renderer (harness acp.md, *The terminal's display*),
// at the widths of a third of a terminal: 30, 45 and 60 columns. It is driven with the bytes a
// LLeMbas terminal writes to its pane — never with a prompt box, which it does not have.
import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { testRender } from "@opentui/solid"
import { Bus } from "../../src/bus/index.ts"
import { paths } from "../../src/config/paths.ts"
import { LOOP } from "../../src/harness.ts"
import { terminalEnv } from "../../src/terminal/env.ts"
import { statusFile } from "../../src/terminal/status.ts"
import type { Surface } from "../../src/terminal/surface.ts"
import { StatePublisher } from "../../src/terminal/uservars.ts"
import { createView } from "../../src/tui/state.ts"
import { openSurface, SurfaceRoot } from "../../src/tui/terminal_surface.tsx"
import { DEFAULT_THEME } from "../../src/tui/theme.ts"
import { delta, fakeProvider, toolCall, usage, type Fake, type Scripted } from "../fake-provider.ts"

let stop: (() => void) | undefined
const dirs: string[] = []
afterEach(() => {
  stop?.()
  stop = undefined
  delete process.env.LLEMBAS_TTY_STATUS_DIR
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const tmp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), name)))
  dirs.push(d)
  return d
}

/** A pane played by a script: what is typed is "run" — the status record moves one prompt on. */
function pane(exit: number) {
  const dir = tmp("lembas-tty-pane-")
  const status = join(dir, "status")
  mkdirSync(status)
  process.env.LLEMBAS_TTY_STATUS_DIR = status
  const file = statusFile(status, 7)
  writeFileSync(file, "llembas-tty-status=1\nid=sh.1\nseq=1\nstate=prompt\n", { mode: 0o600 })
  writeFileSync(join(dir, "screen.txt"), "~ $ ")
  const exe = join(dir, "lembas-tty")
  writeFileSync(
    exe,
    `#!/bin/sh
if [ "$2" = get-text ]; then cat "${dir}/screen.txt"; exit 0; fi
cmd=$(cat | tr -d '\\r')
printf '~ $ %s\\nSECRET-OUTPUT-OF-THE-COMMAND\\n~ $ ' "$cmd" > "${dir}/screen.txt"
umask 077
printf 'llembas-tty-status=1\\nid=sh.1\\nseq=2\\nstate=prompt\\nexit=${exit}\\n' > "${file}.tmp" && mv "${file}.tmp" "${file}"
`,
    { mode: 0o755 },
  )
  return exe
}

async function display(script: Scripted[], width: number, height = 30) {
  const fake: Fake = fakeProvider(script)
  mkdirSync(paths.config, { recursive: true })
  writeFileSync(join(paths.config, "connections.yaml"), `connections:\n  fake:\n    type: webui\n    url: ${fake.url}\n    models:\n      fake/a-model-with-a-rather-long-name: { context: 32768 }\n`, { mode: 0o600 })
  writeFileSync(join(paths.config, "config.yaml"), "model: fake/a-model-with-a-rather-long-name\n")
  const cwd = tmp("lembas-display-")
  const bus = new Bus()
  const view = createView(bus)
  const { app } = openSurface({ cwd, window: `w${width}`, pane: 7, terminal: terminalEnv({ LLEMBAS_TTY: "2.0.0", LLEMBAS_TTY_EXECUTABLE: pane(2) })!, store: false }, view, bus)
  let surface!: Surface
  let quits = 0
  const setup = await testRender(() => <SurfaceRoot app={app} view={view} theme={DEFAULT_THEME} window={`w${width}`} onQuit={() => quits++} onSurface={(s) => (surface = s)} />, { width, height })
  const frame = () => setup.captureCharFrame()
  const settle = async (ms = 60) => {
    for (let i = 0; i < 4; i++) {
      await Bun.sleep(ms / 4)
      await setup.renderOnce()
    }
  }
  const until = async (text: string, ms = 8000) => {
    const end = Date.now() + ms
    while (Date.now() < end) {
      await settle(40)
      if (frame().includes(text)) return true
    }
    return false
  }
  await settle()
  stop = () => (fake.stop(), setup.renderer.destroy(), void app.close())
  return { fake, app, view, surface, frame, settle, until, quits: () => quits }
}

const QUESTION = "\x1b[200~why does the build fail, and can you run it again for me?\x1b[201~\r"
const script = (): Scripted[] => [
  { chunks: [toolCall(0, "c1", "terminal_run", JSON.stringify({ command: "make test --keep-going --jobs=4 2>&1 | tail -n 40", why: "to see the failure again" }))] },
  { chunks: [toolCall(0, "c2", "skills_list", JSON.stringify({ purpose: "to see whether a saved procedure covers this build" }))] },
  { chunks: [toolCall(0, "c3", "ask_user", JSON.stringify({ questions: [{ header: "Next step", question: "The oven test fails. What should I do about it?", options: [{ label: "Show the failing lines" }, { label: "Run only that test", recommended: true }, { label: "Nothing" }] }] }))] },
  { chunks: [delta({ content: "The **oven** test fails: it expects 220 and gets 200.\n\n- `src/oven.test.ts` line 14\n- run `make test` again after the fix" }), usage(4000, 20), delta({}, "stop")] },
]

for (const width of [30, 45, 60]) {
  test(`the display at ${width} columns: a header, rows of a known width, cards, and no box to type in`, async () => {
    const t = await display(script(), width)
    const lines = () => t.frame().split("\n")
    // Empty: the header and one sentence. No prompt box, no status bar.
    expect(lines()[0]!.length).toBe(width)
    expect(lines()[0]).toContain("idle")
    expect(t.frame()).toContain("Ask from your")
    expect(t.frame()).not.toContain("ctrl+")
    // Keys typed into the pane are nothing.
    for (const ch of "hello\r/new\r") t.surface.feed(ch)
    await t.settle()
    expect(t.fake.requests).toHaveLength(0)
    expect(t.view.state.items).toHaveLength(0)
    // The question, as the terminal sends it: one write.
    t.surface.feed(QUESTION)
    // Manual mode: the command is asked about, whole, with its reason and the keys.
    expect(await t.until("allow terminal_run?")).toBe(true)
    expect(t.surface.ask()).toBe("approval yn terminal_run: make test --keep-going --jobs=4 2>&1 | tail -n 40")
    const card = t.frame()
    expect(card).toContain("y allow · n deny")
    expect(card).toContain("to see the failure")
    expect(card.replace(/\s+/g, " ").replace(/┃ /g, "")).toContain("$ make test --keep-going --jobs=4 2>&1 | tail -n 40".slice(0, width - 4))
    expect(lines()[0]).toContain("asking")
    // "Always" is not offered for a command typed into the pane.
    t.surface.feed("a")
    await t.settle()
    expect(t.view.state.pending).toBeDefined()
    // A question meanwhile is not sent.
    t.surface.feed("\x1b[200~another thing\x1b[201~\r")
    await t.settle()
    expect(t.view.state.items.filter((i) => i.kind === "user")).toHaveLength(1)
    t.surface.feed("y")
    // The question card: the options numbered, one line each.
    expect(await t.until("3 Nothing")).toBe(true)
    // (The recommended option is the first, as everywhere.)
    expect(t.frame()).toContain("1 Run only that test")
    expect(t.surface.ask()).toBe("question 1-3n The oven test fails. What should I do about it?")
    // The command's row: the command and how it ended — never its output.
    const row = lines().find((l) => l.startsWith("$ make test"))!
    expect(row).toBeDefined()
    expect(row.trimEnd()).toMatch(/ exit 2 · \d+\.\ds$/)
    expect(row.trimEnd().length).toBeLessThanOrEqual(width - 2)
    expect(t.frame()).not.toContain("SECRET-OUTPUT")
    // Another tool is a row too: a mark, its name.
    expect(lines().some((l) => l.startsWith("· skills_list"))).toBe(true)
    t.surface.feed("1")
    expect(await t.until("220")).toBe(true)
    await t.settle(200)
    // The answer is markdown; the header says the model (cut), the state and the window's use.
    const done = lines()
    expect(done[0]!.length).toBe(width)
    expect(done[0]).toMatch(/^fake\/a-mo/)
    expect(done[0]).toMatch(/idle · 12%$/)
    expect(t.frame()).not.toContain("**oven**")
    // Nothing is wider than the pane: no line was drawn past its width.
    for (const l of done) expect(l.length).toBeLessThanOrEqual(width)
    // The tool's answer went back to the model with the chosen option.
    const answered = t.fake.requests.at(-1).messages.find((m: any) => m.role === "tool" && m.tool_call_id === "c3").content
    expect(answered).toContain("Run only that test")
    // Ctrl+C with nothing running is nothing; /quit ends the display.
    t.surface.feed("\x03")
    t.surface.feed("/quit\r")
    expect(t.quits()).toBe(1)
  })
}

test("the display publishes its state, what it asks, and that it is the display", async () => {
  const t = await display([{ chunks: [toolCall(0, "c1", "terminal_run", JSON.stringify({ command: "uptime", why: "to see" }))] }, { chunks: [delta({ content: "up." }, "stop")] }], 45)
  const written: string[] = []
  const decode = () => Object.fromEntries(written.join("").split("\x1b\\").filter(Boolean).map((s) => s.replace("\x1b]1337;SetUserVar=", "").split("=")).map(([k, ...v]) => [k, Buffer.from(v.join("="), "base64").toString()]))
  const pub = new StatePublisher({ session: () => t.app.engine.sessionId, title: () => undefined, model: () => t.app.engine.model.ref, mode: () => t.app.engine.mode, effort: () => "", atPrompt: () => true, ask: () => t.surface.ask() }, (b) => void written.push(b), { debounceMs: 5, pollMs: 20 })
  pub.start(t.app.bus)
  expect(decode()).toMatchObject({ lembas_state: "idle", lembas_surface: "display", lembas_ask: "", lembas_mode: "manual" })
  t.surface.feed("\x1b[200~how long is it up?\x1b[201~\r")
  expect(await t.until("allow terminal_run?")).toBe(true)
  await Bun.sleep(80)
  expect(decode()).toMatchObject({ lembas_state: "asking", lembas_ask: "approval yn terminal_run: uptime" })
  t.surface.feed("/deny\r")
  expect(await t.until("up.")).toBe(true)
  await Bun.sleep(80)
  expect(decode()).toMatchObject({ lembas_state: "idle", lembas_ask: "" })
  pub.stop()
  expect(decode()).toMatchObject({ lembas_state: "", lembas_surface: "", lembas_ask: "" })
  expect(Object.keys(decode())).toEqual(LOOP.terminal.state.vars)
})
