// One way out for every front end. Every command the program starts runs in a process group of
// its own; the groups are remembered here, and whatever is left in one when the program ends is
// stopped — TERM, a grace, KILL — whether the end is /quit, the last line of `lembas run`, or a
// signal. A program meant to outlive lembas has to leave its group (`setsid`); `nohup cmd &`
// alone does not.
const groups = new Set<number>()
let hooked = false
let prune: ReturnType<typeof setInterval> | undefined

/** Whether anything is left in the process group. */
export function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0)
    return true
  } catch (e) {
    // EPERM: something is there that is not ours to signal.
    return (e as NodeJS.ErrnoException).code === "EPERM"
  }
}

/** Remember a command's process group (its leader's pid) until it is empty. */
export function trackGroup(pgid: number | undefined): void {
  if (!pgid) return
  groups.add(pgid)
  if (!hooked) {
    hooked = true
    process.once("exit", () => killGroupsSync())
  }
  // An emptied group is forgotten soon, so that its number is never signalled once it could
  // belong to something else.
  prune ??= setInterval(() => {
    for (const g of groups) if (!groupAlive(g)) groups.delete(g)
    if (!groups.size) {
      clearInterval(prune)
      prune = undefined
    }
  }, 15_000)
  prune.unref?.()
}

/** The groups that still hold a process. */
export function liveGroups(): number[] {
  for (const g of groups) if (!groupAlive(g)) groups.delete(g)
  return [...groups]
}

/** TERM every group left, a grace, then KILL — synchronously: nothing runs after this. */
export function killGroupsSync(graceMs = 300): number {
  const alive = liveGroups()
  if (!alive.length) return 0
  for (const g of alive)
    try {
      process.kill(-g, "SIGTERM")
    } catch {}
  const until = Date.now() + graceMs
  while (Date.now() < until && alive.some(groupAlive)) Bun.sleepSync(20)
  for (const g of alive)
    try {
      process.kill(-g, "SIGKILL")
    } catch {}
  groups.clear()
  return alive.length
}

export const SIGNAL_EXIT = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const

/** The signals of a front end with no screen (`lembas run`): the first Ctrl+C is `gentle` — stop
 *  the turn, stop waiting; a second Ctrl+C, or one SIGTERM or SIGHUP, is the hard way: `last`
 *  (say what is being stopped), every group killed, and the signal's exit status. Returns what
 *  takes the handlers off again. */
export function onSignals(o: { gentle(): void; last?(left: number): void }): () => void {
  let interrupted = false
  const hard = (sig: keyof typeof SIGNAL_EXIT) => {
    const left = liveGroups().length
    try {
      o.last?.(left)
    } catch {}
    killGroupsSync()
    process.exit(SIGNAL_EXIT[sig])
  }
  const int = () => {
    if (interrupted) return hard("SIGINT")
    interrupted = true
    o.gentle()
  }
  const term = () => hard("SIGTERM")
  const hup = () => hard("SIGHUP")
  process.on("SIGINT", int)
  process.on("SIGTERM", term)
  process.on("SIGHUP", hup)
  return () => {
    process.off("SIGINT", int)
    process.off("SIGTERM", term)
    process.off("SIGHUP", hup)
  }
}
