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
import { fakePane } from "../fake-pane.ts"
import { delta, fakeProvider, toolCall, usage, type Fake, type Scripted } from "../fake-provider.ts"
import { TN } from "../terminal-names.ts"

let stop: (() => void) | undefined
const dirs: string[] = []
afterEach(() => {
  stop?.()
  stop = undefined
  delete process.env[TN.status_dir]
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const tmp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), name)))
  dirs.push(d)
  return d
}

/** A pane played by a script (tests/fake-pane.ts): what is typed with its Enter is "run"; what
 *  is placed without one waits for the person, whom the test plays. */
let shown: ReturnType<typeof fakePane>
function pane(exit: number) {
  shown = fakePane(tmp("lembas-tty-pane-"), { exit, output: "SECRET-OUTPUT-OF-THE-COMMAND" })
  process.env[TN.status_dir] = shown.statusDir
  return shown.exe
}

async function display(script: Scripted[], width: number, height = 30) {
  const fake: Fake = fakeProvider(script)
  mkdirSync(paths.config, { recursive: true })
  writeFileSync(join(paths.config, "connections.yaml"), `connections:\n  fake:\n    type: webui\n    url: ${fake.url}\n    models:\n      fake/a-model-with-a-rather-long-name: { context: 32768 }\n`, { mode: 0o600 })
  writeFileSync(join(paths.config, "config.yaml"), "model: fake/a-model-with-a-rather-long-name\n")
  const cwd = tmp("lembas-display-")
  const bus = new Bus()
  const view = createView(bus)
  const { app } = openSurface({ cwd, window: `w${width}`, pane: 7, terminal: terminalEnv({ [TN.version]: "2.0.0", [TN.executable]: pane(2) })!, store: false }, view, bus)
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
    console.error(`never drawn: ${text}\n${frame()}`)
    return false
  }
  await settle()
  stop = () => (fake.stop(), setup.renderer.destroy(), void app.close())
  return { fake, app, view, surface, frame, settle, until, quits: () => quits }
}

const QUESTION = "\x1b[200~why does the build fail, and can you run it again for me?\x1b[201~\r"
const script = (): Scripted[] => [
  { chunks: [toolCall(0, "c1", "terminal_run", JSON.stringify({ command: "make test --keep-going --jobs=4 2>&1 | tail -n 40", why: "to see the failure again" }))] },
  { chunks: [toolCall(0, "c4", "web_fetch", JSON.stringify({ url: "http://localhost:9/oven", purpose: "to read what the oven test expects" }))] },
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
    // Manual mode: no card for a command — it is placed at the person's prompt, not entered,
    // and the display says where it is and what they can do with it.
    expect(await t.until("at your prompt:")).toBe(true)
    await Bun.sleep(350)
    expect(shown.placed()).toBe("make test --keep-going --jobs=4 2>&1 | tail -n 40\n")
    expect(shown.typed()).toBe("")
    expect(t.view.state.pending).toBeUndefined()
    expect(t.surface.ask()).toBe("placed make test --keep-going --jobs=4 2>&1 | tail -n 40")
    await t.settle()
    const waiting = t.frame()
    expect(waiting.replace(/[│┃]/g, "").replace(/\s+/g, " ")).toContain("Enter runs it · Ctrl+C dismisses")
    expect(lines()[0]).toContain("asking")
    const placedRow = lines().find((l) => l.startsWith("$ make test"))!
    expect(placedRow.trimEnd()).toMatch(/ at your prompt$| at your prom…$/)
    for (const l of lines()) expect(l.length).toBeLessThanOrEqual(width)
    // A terminal that knows the card, not the placing, sends /approve: it decides nothing.
    t.surface.feed("/approve\r")
    await t.settle()
    expect(t.view.state.items.filter((i) => i.kind === "notice").map((i) => (i as { text: string }).text)).toContain(LOOP.terminal.place.texts.no_card)
    expect(shown.typed()).toBe("")
    // The person presses Enter in their own pane.
    shown.enter({ exit: 2 })
    // Anything else that needs a yes is still a card, with its keys.
    expect(await t.until("allow web_fetch?")).toBe(true)
    expect(t.surface.ask()).toMatch(/^approval#\d{1,9} y/)
    expect(t.surface.ask()).toContain("web_fetch: ")
    expect(t.frame()).toContain("y allow")
    expect(t.frame()).toContain("n deny")
    expect(lines()[0]).toContain("asking")
    // A question meanwhile is not sent.
    t.surface.feed("\x1b[200~another thing\x1b[201~\r")
    await t.settle()
    expect(t.view.state.items.filter((i) => i.kind === "user")).toHaveLength(1)
    t.surface.feed("n")
    // The question card: the options numbered, one line each.
    expect(await t.until("3 Nothing")).toBe(true)
    // (The recommended option is the first, as everywhere.)
    expect(t.frame()).toContain("1 Run only that test")
    expect(t.surface.ask()).toMatch(/^question#\d{1,9} 1-3n The oven test fails\. What should I do about it\?$/)
    // The command's row: the command and how it ended — never its output.
    const row = lines().find((l) => l.startsWith("$ make test"))!
    expect(row).toBeDefined()
    expect(row.trimEnd()).toMatch(width >= 45 ? / ran, exit 2$/ : / ran, e…$|ran, exit 2$/)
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
  const pub = new StatePublisher({ session: () => t.app.engine.sessionId, title: () => undefined, model: () => t.app.engine.model.ref, mode: () => t.app.engine.mode, effort: () => "", atPrompt: () => true, ask: () => t.surface.ask(), asking: () => t.surface.placedWaiting() !== undefined }, (b) => void written.push(b), { debounceMs: 5, pollMs: 20 })
  pub.start(t.app.bus)
  expect(decode()).toMatchObject({ lembas_state: "idle", lembas_surface: "display", lembas_ask: "", lembas_mode: "manual" })
  t.surface.feed("\x1b[200~how long is it up?\x1b[201~\r")
  // Placed at the prompt: a kind of its own, with no keys — and the agent waits for the person.
  expect(await t.until("at your prompt:")).toBe(true)
  await Bun.sleep(120)
  expect(decode()).toMatchObject({ lembas_state: "asking", lembas_ask: "placed uptime" })
  await Bun.sleep(300)
  shown.dismiss()
  expect(await t.until("up.")).toBe(true)
  await Bun.sleep(80)
  expect(decode()).toMatchObject({ lembas_state: "idle", lembas_ask: "" })
  expect(t.frame()).toContain("dismissed")
  pub.stop()
  expect(decode()).toMatchObject({ lembas_state: "", lembas_surface: "", lembas_ask: "" })
  expect(Object.keys(decode())).toEqual(LOOP.terminal.state.vars)
})
