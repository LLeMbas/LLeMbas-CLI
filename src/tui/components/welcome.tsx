import { TextAttributes } from "@opentui/core"
import { For, Show } from "solid-js"
import { VERSION } from "../../version.ts"
import { useTui } from "../context.ts"

const HINTS = ["enter send", "shift+enter newline", "shift+tab mode", "/help"]

export function Welcome() {
  const { theme, app } = useTui()
  const c = () => theme().colors
  return (
    <box border borderStyle="rounded" borderColor={c().border} flexDirection="column" paddingLeft={1} paddingRight={1} marginTop={1} flexShrink={0}>
      <text fg={c().title} attributes={TextAttributes.BOLD} wrapMode="none" truncate>
        {theme().branding.responseMark} {theme().branding.agentName}
        <span style={{ fg: c().dim, attributes: 0 }}>{`  ${VERSION}`}</span>
      </text>
      {/* The labels in one column: known widths, so the values line up whatever they say. */}
      <text fg={c().text} wrapMode="none" truncate>
        <span style={{ fg: c().dim }}>{"model    "}</span>
        {app.engine.model.ref}
      </text>
      <text fg={c().text} wrapMode="none" truncate>
        <span style={{ fg: c().dim }}>{"project  "}</span>
        {app.project.root}
        <span style={{ fg: c().dim }}>{app.project.gitRoot ? " · git" : " · no git"}</span>
      </text>
      <Show when={!app.trusted}>
        <text fg={c().warn} wrapMode="word">
          This project is not trusted: its .agent config, commands and servers are ignored. /trust to change that.
        </text>
      </Show>
      {/* Each hint is one piece that never breaks: in a narrow column the row wraps between hints,
          not inside one. */}
      <box flexDirection="row" flexWrap="wrap" columnGap={1}>
        <For each={HINTS}>
          {(hint, i) => (
            <text fg={c().dim} wrapMode="none" flexShrink={0}>
              {i() < HINTS.length - 1 ? `${hint} ·` : hint}
            </text>
          )}
        </For>
      </box>
    </box>
  )
}
