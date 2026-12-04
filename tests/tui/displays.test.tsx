// The display pane in the real Root: where it stands at each width, its tabs, the compact
// transcript beside it, pictures.
import { afterEach, expect, test } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { delta, toolCall, usage } from "../fake-provider.ts"
import { png } from "../png.ts"
import { tui } from "./harness.tsx"

let t: Awaited<ReturnType<typeof tui>> | undefined
afterEach(() => t?.stop())

const lines = () => t!.frame().split("\n")
/** Whether every row of the terminal has the pane's border in column `x`. */
const borderOnEveryRow = (x: number) => lines().slice(0, -1).every((row) => row[x] === "│")

/** A round of five calls: one refused by a rule, one edit that fails, one command that exits 3. */
const ROUND = [
  {
    chunks: [
      delta({ content: "Let me look." }),
      toolCall(0, "c1", "grep", '{"pattern":"hello","path":"."}'),
      toolCall(1, "c2", "read", '{"path":"hello.txt"}'),
      toolCall(2, "c3", "bash", '{"command":"exit 3","description":"Fail on purpose"}'),
      toolCall(3, "c4", "bash", '{"command":"git push origin main","description":"Push"}'),
      toolCall(4, "c5", "edit", '{"path":"hello.txt","old":"hello world","new":"hello there\\nworld"}'),
      usage(9000, 50),
    ],
  },
  { chunks: [delta({ content: "All done." }), usage(12000, 5)] },
]
const AUTO = "displays: true\nmode: auto\npermission:\n  bash:\n    'git push *': deny\n"

test("the pane stands at the right over the terminal's full height — beside the prompt and the status bar", async () => {
  t = await tui([{ chunks: [toolCall(0, "r1", "read", JSON.stringify({ path: "hello.txt" }))] }, { chunks: [delta({ content: "Read hello.txt." }, "stop")] }], { width: 120, height: 35 }, "displays: true\n")
  await t.input.typeText("read hello.txt")
  t.input.pressEnter()
  expect(await t.until("Read hello.txt.")).toBe(true)
  const rows = lines()
  // One border column on every row of the terminal: the pane cuts the prompt and the status bar.
  const at = 68
  expect(rows.length - 1).toBe(35)
  expect(borderOnEveryRow(at)).toBe(true)
  // The session header at the top, the key line on the last row — beside the status bar.
  expect(rows[0]!.slice(at)).toContain("fake/coder · manual · low")
  expect(rows[34]!.slice(0, at)).toContain("manual  fake/coder")
  expect(rows[34]!.slice(at)).toContain("alt+d hide")
  expect(rows[33]!.slice(0, at)).toContain("Ask · / commands")
  expect(t.frame()).toContain("Files (1)")

  // A tab by name: the file's text.
  await t.input.typeText("/display files")
  t.input.pressEnter()
  expect(await t.until("1: hello world")).toBe(true)
  expect(t.frame()).toContain("1/1")

  // Off: the conversation has the whole width again.
  await t.input.typeText("/display off")
  t.input.pressEnter()
  expect(await t.until("display off")).toBe(true)
  expect(borderOnEveryRow(at)).toBe(false)
  expect(lines()[34]).toContain("lembas-tui-")
})

test("at 80 columns the pane is still beside the conversation, and each column holds its rows", async () => {
  t = await tui(ROUND, { width: 80, height: 24 }, AUTO)
  await t.input.typeText("do things")
  t.input.pressEnter()
  expect(await t.until("All done.")).toBe(true)
  await t.settle(200)
  const rows = lines()
  expect(borderOnEveryRow(45)).toBe(true)
  // The tab bar in its narrow form, every tab there; the short status bar keeps mode, model, context.
  expect(rows.some((r) => / L +F1 +C1 +B2 +I /.test(r.slice(45)))).toBe(true)
  expect(rows[23]!.slice(0, 45)).toMatch(/AUTO  fake\/coder · low +ctx 37% +◧ *$/)
  expect(rows[23]!.slice(45)).toContain("d hide")
  // The prompt box is one row: nothing of it wrapped in the narrow column.
  expect(rows[22]!.slice(0, 45)).toContain("❯ Ask")
  expect(rows[21]!.slice(0, 45)).toMatch(/^─+$/)
})

test("too narrow for two columns: the status bar says there is a display, alt+d opens it in the transcript's place and brings the transcript back", async () => {
  t = await tui(ROUND, { width: 70, height: 24 }, AUTO)
  await t.input.typeText("do things")
  t.input.pressEnter()
  expect(await t.until("All done.")).toBe(true)
  // Not beside it — and not silently nothing: the status bar names the key.
  expect(t.frame()).not.toContain("Recent activity")
  expect(lines()[23]).toContain("alt+d display")
  // The full transcript: there is no display beside it.
  expect(t.frame()).toMatch(/bash +exit 3 · exit 3/)

  t.input.pressKey("d", { meta: true })
  expect(await t.until("Recent activity")).toBe(true)
  await t.settle(200)
  let rows = lines()
  // The display where the transcript was; the prompt and the status bar stay.
  expect(t.frame()).not.toContain("Let me look.")
  expect(rows[0]).toContain("fake/coder · auto · low")
  expect(rows.some((r) => r.includes("alt+d transcript"))).toBe(true)
  expect(rows[22]).toContain("❯ Ask")
  expect(rows[23]).toContain("AUTO  fake/coder")

  t.input.pressKey("d", { meta: true })
  expect(await t.until("Let me look.")).toBe(true)
  expect(t.frame()).not.toContain("Recent activity")
  // Once the word that said so has gone, the status bar names the key again.
  expect(await t.until("alt+d display")).toBe(true)

  // /display off: no display, and nothing says there is one.
  await t.input.typeText("/display off")
  t.input.pressEnter()
  expect(await t.until("display off")).toBe(true)
  await t.settle(300)
  expect(lines()[23]).not.toContain("alt+d display")
  expect(lines()[23]).toContain("ctx 37%")
})

test("beside the display the transcript is compact: a round is one line, failures and refusals are never hidden; alt+t and /transcript switch, ctrl+o opens", async () => {
  t = await tui(ROUND, { width: 120, height: 36 }, AUTO)
  await t.input.typeText("do things")
  t.input.pressEnter()
  expect(await t.until("All done.")).toBe(true)
  await t.settle(200)
  const left = () => lines().map((r) => r.slice(0, 68)).join("\n")
  // One line for the round: count, kinds, time — the failures and the refusal counted beside it…
  // (the kinds give way first: the count, the change, the time and the trouble stay)
  expect(left()).toMatch(/✗ 5 tools · bash ×2 · .*\+2 −1 · \d+\.\ds · 1 failed · 1 denied/)
  // …and each said in a line of its own; the change that went through as its stat.
  expect(left()).toMatch(/✗ bash exit 3 · exit 3 · \d+\.\ds/)
  expect(left()).toMatch(/⊘ bash git push origin main · Denied/)
  expect(left()).toMatch(/✗ 5 tools · .*\+2 −1/)
  expect(left()).not.toContain("hello there")
  // No call that went well has a line of its own.
  expect(left()).not.toMatch(/grep +hello · 1 hit/)

  // alt+t: the full transcript — the round still one line, the change's diff under it.
  t.input.pressKey("t", { meta: true })
  expect(await t.until("transcript: full")).toBe(true)
  await t.settle(200)
  expect(left()).toContain("✗ 5 tools")
  expect(left()).toContain("hello there")
  expect(left()).toMatch(/✗ bash exit 3 · exit 3 · \d+\.\ds/)
  expect(left()).not.toMatch(/grep +hello · 1 hit/)

  // /transcript auto: compact again, since the display is beside it.
  await t.input.typeText("/transcript auto")
  t.input.pressEnter()
  expect(await t.until("transcript: auto — compact now")).toBe(true)
  await t.settle(200)
  expect(left()).toContain("✗ 5 tools")

  // ctrl+o opens the round into its calls.
  t.input.pressKey("o", { ctrl: true })
  await t.settle(200)
  expect(left()).toContain("✗ 5 tools")
  expect(left()).toMatch(/grep +hello · 1 hit · \d+\.\ds/)
  t.input.pressKey("o", { ctrl: true })
  await t.settle(200)

  // The display hidden: auto is the full transcript — the change's diff under the round.
  t.input.pressKey("d", { meta: true })
  await t.settle(300)
  expect(t.frame()).toContain("✗ 5 tools")
  expect(t.frame()).toContain("hello there")
  // Nothing ran again for any of it.
  expect(t.fake.requests.length).toBe(2)
})

test("a single call is its own line in the compact transcript, a change as its stat — the diff is in the display", async () => {
  t = await tui(
    [
      { chunks: [toolCall(0, "r1", "read", '{"path":"hello.txt"}')] },
      { chunks: [delta({ content: "Now the change." }), toolCall(0, "e1", "edit", '{"path":"hello.txt","old":"hello world","new":"hello there\\nworld"}')] },
      { chunks: [delta({ content: "Changed it." })] },
    ],
    { width: 120, height: 36 },
    "displays: true\nmode: auto\n",
  )
  await t.input.typeText("change it")
  t.input.pressEnter()
  expect(await t.until("Changed it.")).toBe(true)
  await t.settle(200)
  const left = lines().map((r) => r.slice(0, 68)).join("\n")
  expect(left).toMatch(/edit +hello\.txt · \+2 −1 · \d+\.\ds/)
  // Not inline…
  expect(left).not.toContain("hello there")
  // …but in the display: the change, counted, as a diff.
  await t.input.typeText("/display changes")
  t.input.pressEnter()
  expect(await t.until("hello there")).toBe(true)
  const right = lines().map((r) => r.slice(68)).join("\n")
  expect(right).toContain("1/1")
  expect(right).toContain("hello there")
})

test("switching the transcript keeps the place: the bottom stays the bottom, a row scrolled to stays in sight", async () => {
  const script = Array.from({ length: 12 }, (_, i) => [
    { chunks: [delta({ content: `Looking at part ${i}.` }), toolCall(0, `a${i}`, "read", '{"path":"hello.txt"}'), toolCall(1, `b${i}`, "grep", '{"pattern":"hello","path":"."}')] },
    { chunks: [delta({ content: `Part ${i} is fine.` })] },
  ]).flat()
  t = await tui(script, { width: 120, height: 30 }, "displays: true\nmode: auto\n")
  for (let i = 0; i < 12; i++) {
    await t.input.typeText(`part ${i}`)
    t.input.pressEnter()
    expect(await t.until(`Part ${i} is fine.`)).toBe(true)
  }
  const left = () => lines().map((r) => r.slice(0, 68)).join("\n")
  // At the bottom: the newest reply stays in sight both ways.
  t.input.pressKey("t", { meta: true })
  await t.settle(700)
  expect(left()).toContain("Part 11 is fine.")
  t.input.pressKey("t", { meta: true })
  await t.settle(700)
  expect(left()).toContain("Part 11 is fine.")
  // Scrolled up: what is at the top stays in sight when the rows change under it.
  for (let i = 0; i < 6; i++) t.input.pressKey("\x1b[5~")
  await t.settle(300)
  const top = /Looking at part (\d+)\./.exec(left())?.[1]
  expect(top).toBeDefined()
  expect(left()).not.toContain("Part 11 is fine.")
  t.input.pressKey("t", { meta: true })
  await t.settle(700)
  expect(left()).toContain(`Looking at part ${top}.`)
  expect(left()).not.toContain("Part 11 is fine.")
  t.input.pressKey("t", { meta: true })
  await t.settle(700)
  expect(left()).toContain(`Looking at part ${top}.`)
}, 60_000)

test("the mouse: a click on a tab opens it, the wheel over the pane scrolls the pane", async () => {
  t = await tui([{ chunks: [toolCall(0, "r1", "read", JSON.stringify({ path: "long.txt" }))] }, { chunks: [delta({ content: "Read it." }, "stop")] }], { width: 120, height: 30 }, "displays: true\nmode: auto\n")
  writeFileSync(join(t.cwd, "long.txt"), Array.from({ length: 200 }, (_, i) => `line number ${i + 1}`).join("\n") + "\n")
  await t.input.typeText("read long.txt")
  t.input.pressEnter()
  expect(await t.until("Read it.")).toBe(true)
  const rows = lines()
  const y = rows.findIndex((r) => r.includes("Files (1)"))
  const x = rows[y]!.indexOf("Files (1)")
  await t.setup.mockMouse.click(x + 1, y)
  expect(await t.until("1: line number 1")).toBe(true)
  expect(t.frame()).not.toContain("line number 40")
  // The wheel over the pane moves the pane, not the conversation.
  for (let i = 0; i < 12; i++) await t.setup.mockMouse.scroll(90, 15, "down")
  await t.settle(300)
  expect(t.frame()).not.toContain("1: line number 1\n")
  expect(lines().some((r) => /\d+: line number \d+/.test(r.slice(68)) && !/ [1-9]: line/.test(r.slice(68)))).toBe(true)
  expect(lines().map((r) => r.slice(0, 68)).join("\n")).toContain("Read it.")
  // A click on Live goes back.
  const y2 = lines().findIndex((r) => r.slice(68).includes(" Live "))
  await t.setup.mockMouse.click(lines()[y2]!.indexOf(" Live ", 68) + 2, y2)
  expect(await t.until("Recent activity")).toBe(true)
})

test("pictures: what view_image views opens in the images tab by itself and is drawn; one that was attached is listed; images: off draws none", async () => {
  t = await tui(
    [
      { chunks: [toolCall(0, "v1", "view_image", '{"path":"shot.png"}')] },
      { chunks: [delta({ content: "A gradient." })] },
      { chunks: [delta({ content: "Seen both." })] },
    ],
    { width: 120, height: 36 },
    "displays: true\nmode: auto\n",
    { vision: true },
  )
  writeFileSync(join(t.cwd, "shot.png"), png(64, 32))
  writeFileSync(join(t.cwd, "other.png"), png(20, 20, () => [200, 40, 40]))
  await t.input.typeText("look at shot.png")
  t.input.pressEnter()
  expect(await t.until("A gradient.")).toBe(true)
  await t.settle(400)
  const right = () => lines().map((r) => r.slice(68)).join("\n")
  // The pane went to the picture by itself: its name, how it got here, its size — and the picture,
  // which a terminal without a graphics protocol gets as coloured blocks.
  expect(right()).toContain("shot.png · viewed")
  expect(right()).toContain("1/1")
  expect(right()).toContain("64×32")
  expect(right()).toMatch(/[▀▄█▌▐▖▗▘▙▚▛▜▝▞▟]/)

  // A new prompt goes back to Live; a picture attached with @ is the second entry.
  await t.input.typeText("@other.png as well")
  t.input.pressEnter()
  expect(await t.until("Seen both.")).toBe(true)
  expect(right()).toContain("Recent activity")
  await t.input.typeText("/display images")
  t.input.pressEnter()
  expect(await t.until("other.png · attached")).toBe(true)
  expect(right()).toContain("2/2")
  // alt+← is the one before.
  t.input.pressArrow("left", { meta: true })
  expect(await t.until("shot.png · viewed")).toBe(true)
  expect(right()).toContain("1/2")

  // images: off — the words stay, nothing is drawn.
  t.app.settings.set("images", "off")
  await t.settle(300)
  expect(right()).toContain("shot.png · viewed")
  expect(right()).toContain("pictures are off")
  expect(right()).not.toMatch(/[▀▄█▌▐▖▗▘▙▚▛▜▝▞▟]/)
})

test("a file that is no picture by its bytes is never handed to the terminal", async () => {
  t = await tui([{ chunks: [delta({ content: "ok" })] }], { width: 120, height: 30 }, "displays: true\n")
  writeFileSync(join(t.cwd, "fake.png"), "\x1b_Ga=d\x1b\\ not a picture\n")
  await t.input.typeText("@fake.png is one")
  t.input.pressEnter()
  expect(await t.until("ok")).toBe(true)
  await t.input.typeText("/display images")
  t.input.pressEnter()
  expect(await t.until("fake.png · attached")).toBe(true)
  expect(t.frame()).toContain("not a PNG, JPEG, GIF or WebP by its bytes")
})
