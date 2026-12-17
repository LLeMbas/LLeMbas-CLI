// The prompt box at its right edge (src/tui/components/prompt.tsx): a word typed across the edge is
// drawn whole after every key, the cursor stays inside the box, and the prompt symbol keeps its place.
import { afterEach, expect, test } from "bun:test"
import { TextareaRenderable } from "@opentui/core"
import { tui } from "./harness.tsx"

let t: Awaited<ReturnType<typeof tui>> | undefined
afterEach(() => t?.stop())

const box = (n: any): TextareaRenderable => (n instanceof TextareaRenderable ? n : n.getChildren?.().map(box).find(Boolean))
const WORD = "abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz"

for (const displays of [false, true]) {
  test(`a word typed across the right edge stays visible, displays ${displays ? "on" : "off"}`, async () => {
    t = await tui([], { width: 111, height: 30 }, displays ? "displays: true\n" : "")
    const area = box(t.setup.renderer.root)
    const row = area.parent!
    const right = row.x + row.width
    const problems: string[] = []
    // Shifting the text by 0 to 3 characters moves the word's crossing to a different column.
    for (const lead of ["dog and ", "dog and a", "dog aand ", "dog and aab"]) {
      area.setText("")
      await t.settle(20)
      let typed = ""
      for (const ch of lead + WORD.slice(0, row.width)) {
        typed += ch
        await t.input.typeText(ch)
        await t.setup.renderOnce()
        await t.setup.renderOnce()
        const lines = t.frame().split("\n")
        const shown = lines
          .slice(area.y, area.y + area.height)
          .map((l) => [...l].slice(area.x, right).join(""))
          .join("")
          .replace(/\s+/g, "")
        const at = `"${lead}" +${typed.length - lead.length}`
        if (shown !== typed.replace(/\s+/g, "")) problems.push(`${at}: drawn "${shown}"`)
        if (area.x + area.visualCursor.visualCol >= right) problems.push(`${at}: cursor outside the box`)
        if (area.x + area.width > right) problems.push(`${at}: textarea wider than the box`)
        if (area.x !== row.x + 2) problems.push(`${at}: prompt symbol squeezed`)
      }
    }
    expect(problems).toEqual([])
  })
}
