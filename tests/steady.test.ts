import { describe, expect, test } from "bun:test"
import { closeInline, keepBrackets, steadyMarkdown } from "../src/tui/steady.ts"

describe("closeInline: the line being written, what is open in it closed", () => {
  test.each([
    ["I read **three fi", "I read **three fi**"],
    ["I read **three ", "I read **three**"],
    ["I read **", "I read"],
    ["the bug in `st", "the bug in `st`"],
    ["the bug in `", "the bug in "],
    ["at *30 fp", "at *30 fp*"],
    ["**bold *both", "**bold *both***"],
    ["**see `sta", "**see `sta`**"],
    ["~~gone", "~~gone~~"],
    ["see [the docs](https://exa", "see "],
    ["see [the do", "see "],
    ["see [the docs](https://example.org) and **mo", "see [the docs](https://example.org) and **mo**"],
    ["- [ ] a task", "- [ ] a task"],
  ])("%p → %p", (line, want) => expect(closeInline(line)).toBe(want))

  test("what is not a mark stays text", () => {
    expect(closeInline("a * b and snake_case_name")).toBe("a * b and snake_case_name")
    expect(closeInline("* a bullet")).toBe("* a bullet")
    expect(closeInline("2 * 3 = 6")).toBe("2 * 3 = 6")
    expect(closeInline("**done** and `x` and _y_")).toBe("**done** and `x` and _y_")
    expect(closeInline("an escaped \\*star")).toBe("an escaped \\*star")
    expect(closeInline("`a ** b")).toBe("`a ** b`")
  })
})

describe("keepBrackets: brackets that are not a link stay", () => {
  test.each([
    ["fix it [Pasted text 40 lines]", "fix it `[Pasted text 40 lines]`"],
    ["see [Image 2] and [t1]", "see `[Image 2]` and `[t1]`"],
    ["- [ ] open\n- [x] done\n1. [ ] numbered", "- [ ] open\n- [x] done\n1. [ ] numbered"],
    ["a [link](https://example.org) here", "a [link](https://example.org) here"],
    ["an ![image](a.png)", "an ![image](a.png)"],
    ["[ref][1] and\n[1]: https://example.org", "[ref][1] and\n[1]: https://example.org"],
    ["code `a[0]` stays", "code `a[0]` stays"],
    ["```ts\nconst a = b[0]\n```\nafter [x]", "```ts\nconst a = b[0]\n```\nafter `[x]`"],
    ["already \\[kept\\]", "already \\[kept\\]"],
  ])("%p", (text, want) => expect(keepBrackets(text)).toBe(want))
})

describe("steadyMarkdown: a streaming reply as it is drawn", () => {
  test("text with nothing open is itself", () => {
    const t = "## Plan\n\nI read **three files**.\n\n- one\n- two\n"
    expect(steadyMarkdown(t)).toBe(t)
  })

  test("a fence being opened waits for its newline; then it is drawn closed", () => {
    expect(steadyMarkdown("text\n\n`")).toBe("text")
    expect(steadyMarkdown("text\n\n``")).toBe("text")
    expect(steadyMarkdown("text\n\n```t")).toBe("text")
    expect(steadyMarkdown("text\n\n```ts\nconst x")).toBe("text\n\n```ts\nconst x\n```")
    expect(steadyMarkdown("text\n\n```ts\nconst x = 1\n")).toBe("text\n\n```ts\nconst x = 1\n\n```")
  })

  test("a line that may be the closing fence waits", () => {
    expect(steadyMarkdown("```ts\nconst x = 1\n`")).toBe("```ts\nconst x = 1\n```")
    expect(steadyMarkdown("```ts\nconst x = 1\n```\n\nDone")).toBe("```ts\nconst x = 1\n```\n\nDone")
  })

  test("a longer or tilde fence holds shorter backtick lines as content", () => {
    expect(steadyMarkdown("~~~md\n```\ninside")).toBe("~~~md\n```\ninside\n~~~")
    expect(steadyMarkdown("````\n```\nx")).toBe("````\n```\nx\n````")
  })

  test("a table waits for its delimiter row", () => {
    expect(steadyMarkdown("Here:\n\n| a | b")).toBe("Here:")
    expect(steadyMarkdown("Here:\n\n| a | b |\n|--")).toBe("Here:")
    expect(steadyMarkdown("Here:\n\n| a | b |\n|---|---|")).toBe("Here:")
    expect(steadyMarkdown("Here:\n\n| a | b |\n|---|---|\n")).toBe("Here:")
    expect(steadyMarkdown("Here:\n\n| a | b |\n|---|---|\n|")).toBe("Here:")
    expect(steadyMarkdown("Here:\n\n| a | b |\n|---|---|\n| 1")).toBe("Here:")
    expect(steadyMarkdown("Here:\n\n| a | b |\n|---|---|\n| 1 |")).toBe("Here:\n\n| a | b |\n|---|---|\n| 1 |")
  })

  test("a heading waits for its line; a bare list mark for its words", () => {
    expect(steadyMarkdown("Intro\n\n## Pla")).toBe("Intro")
    expect(steadyMarkdown("Intro\n\n## Plan\n")).toBe("Intro\n\n## Plan\n")
    expect(steadyMarkdown("#hashtag")).toBe("#hashtag")
    expect(steadyMarkdown("Intro\n\n##")).toBe("Intro")
    expect(steadyMarkdown("Intro\n\n## ")).toBe("Intro")
    expect(steadyMarkdown("Intro\n\n- one\n-")).toBe("Intro\n\n- one")
    expect(steadyMarkdown("Intro\n\n1.")).toBe("Intro")
  })

  test("every prefix of a reply draws without a mark showing that will vanish", () => {
    const reply = "## Plan\n\nI read **three files** and found it in `state.ts`:\n\n- at *30 fps*\n- [docs](https://example.org)\n\n```ts\nconst x = 1\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nDone."
    for (let i = 1; i <= reply.length; i++) {
      const s = steadyMarkdown(reply.slice(0, i))
      // Marks only ever come in pairs, a fence only ever closed.
      expect((s.match(/\*\*/g) ?? []).length % 2).toBe(0)
      expect((s.match(/^```/gm) ?? []).length % 2).toBe(0)
      expect(s).not.toMatch(/\[docs\]\([^)]*$/)
    }
    expect(steadyMarkdown(reply)).toBe(reply)
  })
})
