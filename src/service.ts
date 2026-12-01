// `lembas service`: the link as a background service, after Hermes's gateway — a
// systemd *user* unit, restarted when it fails, its output in the journal, one copy at a time.
//
//   lembas service install    write ~/.config/systemd/user/lembas.service and start it
//   lembas service uninstall  stop it and remove the unit
//   lembas service status     what the running link says (and systemd's view)
//   lembas service logs       its journal
//   lembas service run        what the unit runs: the link, in the foreground
//
// It runs as the user, never as root, and listens on nothing. To keep it running while nobody is
// logged in, the user needs lingering (`loginctl enable-linger`), which `install` says rather than
// does: on most systems that is a decision for whoever administers the machine.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { paths } from "./config/paths.ts"
import { LinkError, limitsFromConfig, runLink, type LinkStatus } from "./acp/link.ts"
import { Hub } from "./acp/hub.ts"

export const UNIT = "lembas.service"
const unitDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "systemd", "user")
export const unitFile = () => join(unitDir(), UNIT)
const statusFile = () => join(paths.state, "service.json")
const lockFile = () => join(paths.state, "service.lock")

/** The command the unit starts: this binary, or `bun <cli>` when run from source. */
export function execStart(): string {
  const exe = process.execPath
  const script = process.argv[1] ?? ""
  const fromSource = /(^|\/)bun$/.test(exe) && script.endsWith(".ts")
  const q = (s: string) => (/[\s"'\\]/.test(s) ? `"${s.replace(/(["\\])/g, "\\$1")}"` : s)
  return fromSource ? `${q(exe)} ${q(script)} service run` : `${q(exe)} service run`
}

export function unitText(command = execStart()): string {
  return `[Unit]
Description=LLeMbas CLI: work from a LLeMbas instance (lembas service)
Documentation=https://llembas.eu
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${command}
Restart=on-failure
RestartSec=10
# Stopping: the service ends its own work in seconds; a shell left behind (a terminal
# opened from the web UI is an interactive bash, which ignores SIGTERM) is hung up on, and nothing
# holds a stop for the default 90 s.
KillMode=mixed
SendSIGHUP=yes
TimeoutStopSec=15
# Nothing here needs more than the user already has.
NoNewPrivileges=yes

[Install]
WantedBy=default.target
`
}

export type Systemctl = (...args: string[]) => { ok: boolean; out: string }

function systemctl(...args: string[]): { ok: boolean; out: string } {
  const r = Bun.spawnSync(["systemctl", "--user", ...args], { stdout: "pipe", stderr: "pipe" })
  return { ok: r.exitCode === 0, out: (r.stdout.toString() + r.stderr.toString()).trim() }
}

/** The installed unit, if any: what `service uninstall` and `lembas uninstall` stop. */
export const installedUnits = () => [unitFile()].filter((f) => existsSync(f))

/** Stop, disable and remove the unit, where installed. Before the binary goes too: a unit left
 *  running sees its binary vanish and restart-loops on 203/EXEC every 10 s. A systemctl
 *  that fails (no user manager — a container, an SSH session without lingering) does not stop the
 *  files going: nothing is left to start it again. */
export function removeUnits(run: Systemctl = systemctl): string[] {
  const lines: string[] = []
  for (const file of installedUnits()) {
    run("disable", "--now", UNIT)
    rmSync(file, { force: true })
    lines.push(`stopped, and removed ${file}`)
  }
  if (lines.length) run("daemon-reload")
  return lines
}

export function install(): string[] {
  mkdirSync(unitDir(), { recursive: true })
  const lines: string[] = []
  writeFileSync(unitFile(), unitText())
  lines.push(`wrote ${unitFile()}`)
  const reload = systemctl("daemon-reload")
  if (!reload.ok) return [...lines, `systemctl --user daemon-reload failed: ${reload.out}`, "Start it by hand: lembas service run"]
  const start = systemctl("enable", "--now", UNIT)
  lines.push(start.ok ? "enabled and started" : `could not start it: ${start.out}`)
  const user = process.env.USER ?? ""
  const linger = Bun.spawnSync(["loginctl", "show-user", user, "--property=Linger"], { stdout: "pipe", stderr: "pipe" }).stdout.toString()
  if (!/Linger=yes/.test(linger)) lines.push(`It stops when you log out. To keep it running: loginctl enable-linger ${user}`)
  return lines
}

export function uninstall(): string[] {
  const lines = removeUnits()
  if (!lines.some((l) => l.includes(unitFile()))) lines.unshift("no service installed")
  rmSync(statusFile(), { force: true })
  return lines
}

export function status(): string[] {
  const lines: string[] = []
  try {
    const s = JSON.parse(readFileSync(statusFile(), "utf8")) as LinkStatus & { pid: number }
    let alive = false
    try {
      process.kill(s.pid, 0)
      alive = true
    } catch {}
    lines.push(alive ? `${s.state}${s.instance ? ` — ${s.instance}` : ""} since ${s.since}${s.detail ? ` (${s.detail})` : ""}` : `not running (last: ${s.state}${s.detail ? `, ${s.detail}` : ""})`)
  } catch {
    lines.push("not running")
  }
  if (existsSync(unitFile())) lines.push(`systemd: ${systemctl("is-active", UNIT).out || "unknown"}`)
  else lines.push("no systemd unit installed (lembas service install)")
  return lines
}

export function logs(follow: boolean): number {
  const r = Bun.spawnSync(["journalctl", "--user", "-u", UNIT, "-n", "200", ...(follow ? ["-f"] : [])], { stdout: "inherit", stderr: "inherit" })
  return r.exitCode ?? 1
}

/** Whether `pid` is a `lembas service run` that is running. A pid alone is not proof: after a
 *  crash or a reboot the number in a stale lock may be anybody's. Where the system says what a
 *  process is (Linux's /proc), one that is not running `service` does not hold the lock. */
export function holdsLock(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false
  try {
    process.kill(pid, 0)
  } catch (e) {
    // EPERM: it is there, and somebody else's — not ours to judge, so it is taken to hold it.
    if ((e as { code?: string }).code !== "EPERM") return false
  }
  try {
    const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0")
    return args.includes("service")
  } catch {
    return true
  }
}

/** One copy at a time: a second `service run` refuses while the first holds the lock. The file is
 *  made exclusively (never checked and then written: two starting together would both pass the
 *  check), and a lock whose holder is gone is taken over. */
export function takeLock(file = lockFile()): () => void {
  mkdirSync(paths.state, { recursive: true })
  const release = () => {
    // Only this process's own: a lock taken over meanwhile is the other's.
    try {
      if (Number(readFileSync(file, "utf8")) === process.pid) rmSync(file, { force: true })
    } catch {}
  }
  for (let tries = 0; tries < 3; tries++) {
    try {
      const fd = openSync(file, "wx", 0o600)
      writeFileSync(fd, String(process.pid))
      closeSync(fd)
      return release
    } catch (e) {
      if ((e as { code?: string }).code !== "EEXIST") throw e
    }
    let held = 0
    try {
      held = Number(readFileSync(file, "utf8"))
    } catch {}
    if (holdsLock(held)) throw new LinkError(`already running (pid ${held})`)
    // Stale: its holder is gone. Removed, and the exclusive create is tried again — if another
    // start got there first, that one holds it and this one is refused on the next round.
    rmSync(file, { force: true })
  }
  throw new LinkError("could not take the service's lock (another copy is starting)")
}

/** The status file, replaced in one step: a program reading it (LLeMbas Desktop) never sees half
 *  of one. `code` is what it reads; `detail` is for a person. */
function writeStatus(s: LinkStatus) {
  const tmp = `${statusFile()}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify({ ...s, pid: process.pid }, null, 2))
    renameSync(tmp, statusFile())
  } catch {
    rmSync(tmp, { force: true })
  }
}

/** An installed unit from an older release is brought up to this one's text, so a change to
 *  how it stops reaches machines that installed it before. It takes effect at the next start. */
function refreshUnit() {
  try {
    if (!existsSync(unitFile())) return
    const want = unitText()
    if (readFileSync(unitFile(), "utf8") === want) return
    writeFileSync(unitFile(), want)
    systemctl("daemon-reload")
    console.log(`brought ${unitFile()} up to this release`)
  } catch {}
}

/** Exit status for "the binary was updated; start me again" — non-zero, so Restart=on-failure does. */
export const RESTART_FOR_UPDATE = 75

export async function run(instance?: string): Promise<number> {
  let release: () => void
  try {
    release = takeLock()
  } catch (e) {
    if (!(e instanceof LinkError)) throw e
    // Another copy holds it (one started by hand, say). Non-zero, so the unit tries again and
    // takes over when that one has gone — said in a line, not as a crash.
    console.error(`lembas service: ${e.message}`)
    return 1
  }
  const stop = new AbortController()
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.once(sig, () => stop.abort())
  refreshUnit()
  // The hub: the terminals on this machine share their sessions through the service. A
  // terminal that holds the link itself for /remote keeps it until it closes; one link per device,
  // so the service waits for it rather than knocking it off.
  // The limits are live: `lembas remote …` applies to this process within seconds (link.ts).
  const hub = new Hub({ service: true, limits: limitsFromConfig() })
  let said = false
  while (!stop.signal.aborted && !(await hub.listen())) {
    if (!said) console.log("a terminal here holds the link (/remote); waiting for it to close")
    said = true
    await new Promise<void>((r) => {
      const t = setTimeout(r, 15_000)
      stop.signal.addEventListener("abort", () => (clearTimeout(t), r()), { once: true })
    })
  }
  // Updated on disk: a terminal installs a new release, and this process goes on running
  // the old one. It starts again on the new one only when nothing works here — no session
  // working, none a terminal shares in the middle of a turn — so an update never cuts a reply off.
  // Sessions are in the store; the terminals reconnect by themselves.
  let updated = false
  const binary = process.execPath
  const fromSource = /(^|\/)bun$/.test(binary)
  const builtAt = fromSource ? 0 : mtime(binary)
  const watch = fromSource
    ? undefined
    : setInterval(() => {
        if (!builtAt || mtime(binary) === builtAt || hub.busy()) return
        updated = true
        console.log("a new release is installed and nothing is working: starting again on it")
        stop.abort()
      }, 30_000)
  watch?.unref?.()
  try {
    // Remote work off or no roots: linked all the same, telling the instance `roots: []` and
    // refusing every session; `lembas remote add <dir>` or `enable` makes it serve, no restart.
    // It stays (`stay`): not logged in, a token the instance refuses, or a newer link of this
    // device having taken its place, is a state — `stopped`, with its code — not an exit. The
    // unit is Restart=on-failure, so an exit 0 would leave the machine without a service until
    // somebody restarted it by hand, and an exit 1 would restart it every ten seconds for ever;
    // staying, it watches the sign-in kept here and links again when `lembas login` has run.
    let last = ""
    await runLink({
      instance,
      hub,
      stay: true,
      signal: stop.signal,
      onStatus: (s) => {
        writeStatus(s)
        const line = `${s.state}${s.detail ? `: ${s.detail}` : ""}`
        if (line !== last) console.log(line)
        last = line
      },
    })
    return updated ? RESTART_FOR_UPDATE : 0
  } catch (e) {
    console.error(`lembas service: ${(e as Error).message}`)
    // A configuration that cannot work (local mode) is not fixed by restarting: exit 0 so
    // Restart=on-failure leaves it, and the status file and the journal say why.
    if (e instanceof LinkError) writeStatus({ state: "stopped", code: e.code, instance: "", since: new Date().toISOString(), detail: e.message, attempts: 0 })
    return e instanceof LinkError ? 0 : 1
  } finally {
    clearInterval(watch)
    hub.close()
    release()
  }
}

function mtime(file: string): number {
  try {
    return statSync(file).mtimeMs
  } catch {
    return 0
  }
}
