// A reply as it streams, frame by frame, the way the transcript draws it (steady.ts): nothing
// drawn is taken back. Raw, the same stream showed `**`, `` ` ``, `## ` and table pipes that
// vanished a frame later, and a code block that blanked — nine such frames in sixty.
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import { DEFAULT_THEME, markdownStyle } from "../../src/tui/theme.ts"
import { steadyMarkdown } from "../../src/tui/steady.ts"

const REPLY = `## Plan

I read **three files** and found the bug in \`state.ts\`:

- the flush runs at *30 fps*
- each flush re-parses

\`\`\`ts
const x = 1
function f() { return x }
\`\`\`

| a | b |
|---|---|
| 1 | 2 |

### Next

Done.`

test("a streaming reply is drawn without a frame that takes back what was shown", async () => {
  const [text, setText] = createSignal("")
  const [streaming, setStreaming] = createSignal(true)
  const md = markdownStyle(DEFAULT_THEME)
  const s = await testRender(
    () => (
      <box flexDirection="column">
        <markdown content={streaming() ? steadyMarkdown(text()) : text()} syntaxStyle={md} streaming={streaming()} fg={DEFAULT_THEME.colors.text} conceal />
      </box>
    ),
    { width: 60, height: 24 },
  )
  try {
    // The markdown grammar loads on first use — once per process, not per reply.
    setText("# warm\n\n**x** `y`")
    for (let k = 0; k < 10; k++) (await Bun.sleep(30), await s.renderOnce())
    setText("")
    await s.renderOnce()
    const frames: string[] = []
    // Four characters a flush, at the transcript's own pace (state.ts: 33 ms).
    for (let i = 4; i <= REPLY.length + 4; i += 4) {
      setText(REPLY.slice(0, i))
      await Bun.sleep(33)
      await s.renderOnce()
      frames.push(s.captureCharFrame())
    }
    setStreaming(false)
    for (let k = 0; k < 6; k++) (await Bun.sleep(30), await s.renderOnce(), frames.push(s.captureCharFrame()))
    const flat = (f: string) => f.replace(/\s+/g, " ").trim()
    const takenBack: string[] = []
    for (let i = 1; i < frames.length; i++) {
      const a = flat(frames[i - 1]!)
      const b = flat(frames[i]!)
      // A table fills its cells in place: its box is the one thing that may change as it grows.
      if (!b.startsWith(a) && !/[┌│└]/.test(a.slice(-80))) takenBack.push(`${i}: «${a.slice(-40)}» → «${b.slice(-40)}»`)
    }
    expect(takenBack).toEqual([])
    const last = flat(frames[frames.length - 1]!)
    expect(last).toContain("I read three files and found the bug in state.ts:")
    expect(last).toContain("const x = 1")
    expect(last).toMatch(/│1\s+│2\s+│/)
    expect(last).not.toContain("**")
    expect(last).not.toContain("##")
  } finally {
    s.renderer.destroy()
  }
})
