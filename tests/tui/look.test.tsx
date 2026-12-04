// How a turn looks: the prompt a shaded block drawn as markdown, the reply after its mark, a round
// of tool calls one line in both transcripts — live while it runs, a summary once done.
import { afterEach, expect, test } from "bun:test"
import { delta, toolCall, usage } from "../fake-provider.ts"
import { tui } from "./harness.tsx"

let t: Awaited<ReturnType<typeof tui>> | undefined
afterEach(() => t?.stop())

const script = () => [
  { chunks: [delta({ content: "I'll look at **hello.txt** first." }), toolCall(0, "c1", "read", '{"path":"hello.txt"}'), toolCall(1, "c2", "grep", '{"pattern":"world"}')] },
  { chunks: [toolCall(0, "c3", "edit", JSON.stringify({ path: "hello.txt", old: "world", new: "there" })), toolCall(1, "c4", "bash", '{"command":"cat hello.txt","description":"Show the file"}')] },
  { chunks: [delta({ content: "## Done\n\nChanged `hello.txt`: it says **there** now.\n\n- [ ] a task left\n- see [1]\n" }), usage(9000, 120)] },
]

const prompt = "change the **greeting** in `hello.txt` [Pasted text 3 lines]"

test("full transcript: the prompt as markdown, the reply after its mark, the round one line with its diff", async () => {
  t = await tui(script(), { width: 90, height: 40 })
  t.app.engine.mode = "edit"
  await t.input.typeText(prompt)
  t.input.pressEnter()
  expect(await t.until("a task left")).toBe(true)
  await t.settle(200)
  const f = t.frame()
  // The prompt: its marks drawn, not shown; a placeholder keeps its brackets.
  expect(f).toContain("▎ change the greeting in hello.txt [Pasted text 3 lines]")
  expect(f).toContain("◆ I'll look at hello.txt first.")
  expect(f).toContain("◆ Done")
  // Brackets that are not a link stay; a task's box stays a task's box.
  expect(f).toContain("- [ ] a task left")
  expect(f).toContain("see [1]")
  // One line for the four calls; the change's diff under it.
  expect(f).toMatch(/✓ 4 tools · read · grep · edit · bash · \+1 −1 · \d+\.\ds/)
  expect(f).toContain("1 + hello there")
  expect(f).not.toContain("┊")
  // The view chip: at 90 columns its glyph alone (its words would cut the model's name).
  expect(f).toMatch(/ ▤ +$/m)
})

test("compact transcript beside the display: the round one line, the diff left to the display", async () => {
  t = await tui(script(), { width: 130, height: 40 }, "displays: true\n")
  t.app.engine.mode = "edit"
  await t.input.typeText(prompt)
  t.input.pressEnter()
  expect(await t.until("a task left")).toBe(true)
  await t.settle(200)
  const left = t
    .frame()
    .split("\n")
    .map((l) => l.split("│ ")[0] ?? "")
    .join("\n")
  expect(left).toMatch(/✓ 4 tools · read · grep · edit · bash · \+1 −1 · \d+\.\ds/)
  expect(left).not.toContain("1 + hello there")
  expect(left).toContain("◧")
  // ctrl+o opens the round into its calls.
  t.input.pressKey("o", { ctrl: true })
  await t.settle(200)
  expect(t.frame()).toMatch(/read\s+hello\.txt/)
  expect(t.frame()).toMatch(/grep\s+world/)
})

test("a running round is one line that follows the call running", async () => {
  t = await tui(
    [
      { chunks: [toolCall(0, "c1", "read", '{"path":"hello.txt"}'), toolCall(1, "c2", "grep", '{"pattern":"world"}')] },
      { chunks: [toolCall(0, "c3", "bash", '{"command":"sleep 2 && echo ok","description":"Wait"}')] },
      { chunks: [delta({ content: "Waited." })] },
    ],
    { width: 90, height: 24 },
  )
  t.app.engine.mode = "edit"
  await t.input.typeText("wait a bit")
  t.input.pressEnter()
  expect(await t.until("needs approval")).toBe(true)
  t.input.pressKey("y")
  expect(await t.until("bash sleep 2 && echo ok · 3 tools")).toBe(true)
  expect(t.frame()).not.toMatch(/read\s+hello\.txt/)
  expect(await t.until("Waited.", 10_000)).toBe(true)
  expect(t.frame()).toMatch(/✓ 3 tools · read · grep · bash · \d+\.\ds/)
}, 30_000)
