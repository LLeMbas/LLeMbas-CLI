// One conversation per terminal window (harness/acp.md, *The terminal's display*): which session
// belongs to which window id, kept on this machine, and the mark that says a display for a
// window is running — a second one refuses.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs"
import { join } from "node:path"
import { paths } from "../config/paths.ts"
import { LOOP } from "../harness.ts"

const S = LOOP.terminal.surface
const MAX_WINDOWS = 200

/** The window id as the terminal may say it, or undefined. */
export function windowId(v: unknown): string | undefined {
  return typeof v === "string" && new RegExp(S.window_pattern).test(v) ? v : undefined
}

const dir = () => join(paths.state, "terminal")
const mapFile = () => join(dir(), "windows.json")

type WindowMap = Record<string, { session: string; updated: string }>

function readMap(): WindowMap {
  try {
    const j = JSON.parse(readFileSync(mapFile(), "utf8"))
    return j && typeof j === "object" && !Array.isArray(j) ? (j as WindowMap) : {}
  } catch {
    return {}
  }
}

/** The session a window's display carries on, when it has one. */
export function windowSession(window: string): string | undefined {
  const e = readMap()[window]
  return e && typeof e.session === "string" ? e.session : undefined
}

/** This session is the window's from now on. The windows used longest ago are forgotten. */
export function setWindowSession(window: string, session: string, now = new Date()): void {
  const map = readMap()
  map[window] = { session, updated: now.toISOString() }
  const kept = Object.entries(map)
    .sort((a, b) => String(b[1].updated).localeCompare(String(a[1].updated)))
    .slice(0, MAX_WINDOWS)
  mkdirSync(dir(), { recursive: true, mode: 0o700 })
  const tmp = `${mapFile()}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(Object.fromEntries(kept)), { mode: 0o600 })
  renameSync(tmp, mapFile())
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM"
  }
}

/** Take the window for this process: `release` gives it back; `taken`: the process that has it. */
export function holdWindow(window: string, o: { pid?: number; alive?: (pid: number) => boolean } = {}): { release(): void } | { taken: number } {
  const file = join(dir(), `${window}.pid`)
  const pid = o.pid ?? process.pid
  mkdirSync(dir(), { recursive: true, mode: 0o700 })
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      // Created only when it is not there: two starts at once cannot both have it.
      const fd = openSync(file, "wx", 0o600)
      writeSync(fd, String(pid))
      closeSync(fd)
      let released = false
      return {
        release() {
          if (released) return
          released = true
          try {
            if (readFileSync(file, "utf8").trim() === String(pid)) unlinkSync(file)
          } catch {}
        },
      }
    } catch {
      let holder = NaN
      try {
        holder = Number(readFileSync(file, "utf8").trim())
      } catch {}
      if (Number.isInteger(holder) && holder > 0 && holder !== pid && (o.alive ?? alive)(holder)) return { taken: holder }
      // Left by a process that is gone (or unreadable): taken over.
      try {
        if (existsSync(file)) unlinkSync(file)
      } catch {}
    }
  }
  return { taken: 0 }
}
