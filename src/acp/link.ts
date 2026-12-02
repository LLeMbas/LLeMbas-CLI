// The link: this machine dials out to the LLeMbas instance it is logged in to, and the web
// UI drives sessions here over ACP. Nothing listens on this machine — the connection is outbound,
// one per device, re-dialled with backoff when it drops — and what the instance may ask is bounded
// by this machine's own global `remote:` block (agent.ts: Limits), never by the server.
//
// One WebSocket message is one JSON-RPC message. The token goes in the Authorization header and
// never in the address. A token the instance refuses (revoked from its Settings → Security, or the
// account lost the permission) ends the link for that token: retrying it would only knock on a
// closed door — until the sign-in kept here changes, which is read again at every dial.
//
// How it is made, kept and lost is the harness's connection.md (LLeMbas connection 1); its numbers
// are connection.json `link` and `reconnect`.
import { existsSync, readFileSync } from "node:fs"
import { hostname } from "node:os"
import { resolve as resolvePath } from "node:path"
import { expandHome } from "../config/paths.ts"
import { remoteBlock } from "../config/remote.ts"
import { refusedLocally } from "../project/local.ts"
import type { Mode } from "../config/schema.ts"
import { HARNESS_VERSION } from "../harness.ts"
import { instances, keyFile, rememberProtocols, type Instance } from "../lembas/login.ts"
import { discover, LembasError, linkProtocol, ProtocolError, spoken } from "../lembas/client.ts"
import { codeFor, CONNECTION, reconnectWait, sentence, USER_AGENT, type Code } from "../lembas/connection.ts"
import { VERSION } from "../version.ts"
import { AcpAgent, type Limits } from "./agent.ts"
import type { Hub } from "./hub.ts"
import { Peer, type Transport } from "./rpc.ts"

/** The link cannot run, and why as a machine code (harness connection.json `codes`). */
export class LinkError extends Error {
  constructor(
    message: string,
    readonly code: Code = "failed",
  ) {
    super(message)
  }
}

/** The device's limits, read from the global `remote:` block each time one is looked at — so a
 *  running service follows `lembas remote …` (or an edit of config.yaml) without a restart. Every
 *  property is a getter: never spread this object, or it stops following.
 *
 *  With remote work off the roots are none, whatever `remote.roots` lists: the link is up, the
 *  instance is told `roots: []`, and every session, directory and terminal is refused.
 *
 *  `sharedOnly`: the link a terminal holds for /remote. While remote work is off it reaches only
 *  what that terminal shares; once it is on, the roots count like the service's. */
export function limitsFromConfig(o: { sharedOnly?: boolean } = {}): Limits & { enabled: boolean } {
  const r = () => remoteBlock()
  return {
    get enabled() {
      return r().enabled === true
    },
    get sharedOnly() {
      return o.sharedOnly === true && r().enabled !== true
    },
    get roots() {
      return r().enabled === true ? (r().roots ?? []) : []
    },
    get maxMode() {
      return (r().max_mode ?? "edit") as Mode
    },
    get approvalTimeoutMs() {
      return (r().approval_timeout ?? 600) * 1000
    },
    get requireTrust() {
      return r().require_trust !== false
    },
    get terminal() {
      return r().terminal === true
    },
    get scheduled() {
      return r().enabled === true && r().scheduled === true
    },
    get filesThatRunCode() {
      return r().files_that_run_code === true
    },
    get terminalIntegration() {
      return r().terminal_integration !== false
    },
  }
}

/** What the instance is told when the link opens (the hello, initialize's limits and
 *  capabilities): when it changes, the link is dialled again so the instance hears the new one. */
function announced(L: Limits & { enabled: boolean }): string {
  return JSON.stringify([L.enabled, L.sharedOnly, L.roots, L.maxMode, L.requireTrust, L.terminal, L.scheduled === true, L.filesThatRunCode === true])
}

export function pickInstance(name?: string): Instance {
  const all = instances()
  if (name) {
    const one = all[name]
    if (!one) throw new LinkError(`not logged in to ${name}${Object.keys(all).length ? ` — logged in: ${Object.keys(all).join(", ")}` : ""}`, "not_logged_in")
    return one
  }
  const list = Object.values(all)
  if (!list.length) throw new LinkError("not logged in to any LLeMbas instance — lembas login <address>", "not_logged_in")
  if (list.length > 1) throw new LinkError(`logged in to several instances; name one: ${Object.keys(all).join(", ")}`, "not_logged_in")
  return list[0]!
}

/** The sign-in as it is on disk now: the instance and its token. Read at every dial, never kept —
 *  a `lembas login` made again by another process is then what the next dial uses. A login whose
 *  key file is gone is no login: said, not thrown as a crash. */
export function heldLogin(name?: string): { instance: Instance; token: string } {
  const instance = pickInstance(name)
  let token = ""
  try {
    token = readFileSync(keyFile(instance.connection), "utf8").trim()
  } catch {}
  if (!token) throw new LinkError(`not logged in: the sign-in kept here for ${instance.base_url} has no key any more — lembas login ${instance.base_url}`, "not_logged_in")
  return { instance, token }
}

/** What identifies the sign-in a dial used: when it differs, somebody signed in again. */
function loginMark(name?: string): string {
  try {
    const { instance, token } = heldLogin(name)
    return `${instance.connection}\n${instance.base_url}\n${token}`
  } catch {
    return ""
  }
}

export function linkUrl(instance: Instance): string {
  const u = new URL(instance.base_url)
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:"
  u.pathname = CONNECTION.link.path
  return u.toString()
}

function wsTransport(ws: WebSocket): Transport {
  let onMsg: (t: string) => void = () => {}
  let onEnd: () => void = () => {}
  ws.addEventListener("message", (e) => onMsg(typeof e.data === "string" ? e.data : new TextDecoder().decode(e.data as ArrayBuffer)))
  ws.addEventListener("close", () => onEnd())
  return { send: (t) => ws.send(t), onMessage: (fn) => (onMsg = fn), onClose: (fn) => (onEnd = fn), close: () => ws.close() }
}

export interface LinkStatus {
  state: "connecting" | "linked" | "waiting" | "stopped"
  /** Why, for a program (harness connection.json `codes`): `detail` is the same for a person. */
  code: Code
  instance: string
  since: string
  detail?: string
  attempts: number
}

export interface LinkOptions {
  instance?: string
  /** Each change of state, for the service's status file and log. */
  onStatus?: (s: LinkStatus) => void
  /** Stop for good when this aborts. */
  signal?: AbortSignal
  /** Only for tests: the backoff's first wait and its ceiling. */
  backoffMs?: [number, number]
  /** The hub this link serves: the terminals' sessions reach the instance through it. */
  hub?: Hub
  /** A terminal's link for /remote: it runs whatever `remote.enabled` says; with remote
   *  work off, only the sessions the terminal shares can be reached. */
  sharedOnly?: boolean
  /** Only for tests: how often the config is looked at while linked (default 2 s). */
  pollMs?: number
  /** The service: a stop that a sign-in would heal — not logged in, the token refused, replaced
   *  by a newer link — does not end it. It stays, says `stopped` with the code, watches the
   *  sign-in kept here and dials again when that changes, so `lembas login` on a machine nobody
   *  sits at brings its link back without anybody restarting anything. Without it (a terminal's
   *  /remote) such a stop is returned. */
  stay?: boolean
  /** Only for tests: the timers of connection.json `link` and `reconnect`, in milliseconds, and
   *  the jitter's random number. */
  timers?: { handshake?: number; ping?: number; silence?: number; healthy?: number; login?: number; random?: () => number }
}

type Outcome =
  | { kind: "changed" }
  | { kind: "refused"; reason: string }
  | { kind: "replaced"; reason: string }
  | { kind: "protocol"; reason: string }
  | { kind: "dropped"; code: Code; detail: string; healthy: boolean }

/** Dial, serve, and dial again, until stopped or refused. Resolves when it stops for good.
 *
 *  It links whether remote work is on or not, and with no roots at all: the instance then hears
 *  `roots: []` and can tell a device that allows no folder yet from one that is not running, and a
 *  `lembas remote add` or `enable` makes it serve, without a restart. */
export async function runLink(o: LinkOptions = {}): Promise<LinkStatus> {
  const local = refusedLocally("the link to a LLeMbas instance (lembas service, /remote)")
  if (local) throw new LinkError(local, "disabled")
  const limits = limitsFromConfig({ sharedOnly: o.sharedOnly })
  const poll = o.pollMs ?? 2000
  const T = {
    handshake: o.timers?.handshake ?? CONNECTION.link.handshake_s * 1000,
    ping: o.timers?.ping ?? CONNECTION.link.ping_s * 1000,
    silence: o.timers?.silence ?? CONNECTION.link.silence_s * 1000,
    healthy: o.timers?.healthy ?? CONNECTION.reconnect.healthy_s * 1000,
    login: o.timers?.login ?? 2000,
    random: o.timers?.random ?? Math.random,
  }
  // Without `stay`, a machine that is not logged in is the caller's to say at once.
  if (!o.stay) heldLogin(o.instance)
  // A service runs for weeks: the webui connections' models are read again every ten minutes, so a
  // session the web UI opens here starts with the instance's models as they are then.
  const freshen = setInterval(() => void import("../lembas/webui.ts").then((w) => w.refreshWebui()), 10 * 60_000)
  freshen.unref?.()
  const [first, ceiling] = o.backoffMs ?? [CONNECTION.reconnect.first_s * 1000, CONNECTION.reconnect.ceiling_s * 1000]
  /** Dials in a row that did not end in a connection that stayed healthy: what the wait grows by. */
  let failures = 0
  let attempts = 0
  let base = ""
  const status = (state: LinkStatus["state"], code: Code, detail?: string): LinkStatus => {
    const s = { state, code, instance: base, since: new Date().toISOString(), detail, attempts }
    o.onStatus?.(s)
    return s
  }
  const finish = (s: LinkStatus) => (clearInterval(freshen), s)
  /** A stop a sign-in heals: returned — or, for the service, waited out until the sign-in kept
   *  here is another one than `mark`. True when there is something new to dial with. */
  const healed = async (mark: string): Promise<boolean> => {
    if (!o.stay) return false
    while (!o.signal?.aborted && loginMark(o.instance) === mark) await sleep(T.login, o.signal)
    failures = 0
    return !o.signal?.aborted
  }

  while (!o.signal?.aborted) {
    // The sign-in as it is now: the token is read at every dial, so one made again since — by
    // `lembas login` in another process — is the one used.
    const mark = loginMark(o.instance)
    let held: ReturnType<typeof heldLogin>
    try {
      held = heldLogin(o.instance)
    } catch (e) {
      if (!(e instanceof LinkError)) throw e
      base = ""
      const stopped = status("stopped", e.code, e.message)
      if (await healed(mark)) continue
      return finish(o.signal?.aborted ? status("stopped", "stopped", "stopped") : stopped)
    }
    const { instance, token } = held
    base = instance.base_url
    const host = new URL(base).host
    // The CA the login was given, as a full path (an older login kept what was typed: relative, or
    // with ~, which a service started elsewhere does not find). One that is gone is said, not skipped.
    const caPath = instance.ca ? resolvePath(expandHome(instance.ca)) : undefined
    const caGone = caPath && !existsSync(caPath) ? caPath : undefined
    const loginCa = caPath && !caGone ? readFileSync(caPath, "utf8") : undefined

    attempts++
    status("connecting", "connecting")
    // What the instance speaks now: asked at every dial, since it may have been updated
    // since the login; what was said last when it cannot be asked.
    let protocols = instances()[instance.connection]?.protocols ?? instance.protocols
    // What the socket trusts is what discovery just got through with: the login's CA, or the
    // system's bundle when the instance's certificate needs it (Bun's own roots do not hold a
    // private CA). Why discovery failed is why a dial would, so none is made.
    let ca = loginCa
    let outcome: Outcome | undefined
    try {
      const found = await discover(instance.base_url, loginCa ? { ca: caPath! } : undefined)
      protocols = spoken(found.discovery)
      rememberProtocols(instance.connection, protocols, found.discovery.min_clients)
      if (found.tls?.ca && found.tls.ca !== caPath) ca = readFileSync(found.tls.ca, "utf8")
    } catch (e) {
      const why = (e as Error).message
      // A server that answers and speaks another protocol: no dial would get further.
      if (e instanceof ProtocolError) {
        const stopped = status("stopped", e.code, why)
        if (await healed(mark)) continue
        return finish(o.signal?.aborted ? status("stopped", "stopped", "stopped") : stopped)
      }
      const detail = [caGone && `the CA file given at login, ${caGone}, is not there`, why].filter(Boolean).join("; ")
      outcome = { kind: "dropped", code: e instanceof LembasError ? e.code : "unreachable", detail, healthy: false }
    }
    if (o.signal?.aborted) break
    const protocol = linkProtocol(protocols)
    outcome ??= await new Promise<Outcome>((resolve) => {
      let opened = false
      let changed = false
      let done = false
      /** When `initialize` was answered: only then is this a link. */
      let linkedAt = 0
      /** Why this end closed it, when it did: the handshake ran out, or nothing was heard. */
      let gaveUp: { code: Code; detail: string } | undefined
      let heard = Date.now()
      let watch: ReturnType<typeof setInterval> | undefined
      let alive: ReturnType<typeof setInterval> | undefined
      const ws = new WebSocket(linkUrl(instance), {
        headers: { authorization: `Bearer ${token}`, "user-agent": USER_AGENT },
        ...(ca ? { tls: { ca } } : {}),
      } as unknown as string[])
      const stop = () => ws.close()
      const end = (out: Outcome) => {
        if (done) return
        done = true
        o.signal?.removeEventListener("abort", stop)
        clearInterval(watch)
        clearInterval(alive)
        clearTimeout(deadline)
        resolve(out)
      }
      /** Close a socket the other end may never answer on again: a close handshake with a peer
       *  that is gone would wait for ever, so the outcome is said now. */
      const giveUp = (code: Code, detail: string) => {
        gaveUp = { code, detail }
        const hard = (ws as unknown as { terminate?: () => void }).terminate
        try {
          if (hard) hard.call(ws)
          else ws.close()
        } catch {}
        end({ kind: "dropped", code, detail, healthy: false })
      }
      o.signal?.addEventListener("abort", stop, { once: true })
      // Connect and handshake together (connection.md §7): the upgrade, the hello, and the
      // instance's `initialize` answered here. A socket that hangs half-way is not waited on.
      const deadline = setTimeout(() => giveUp("timeout", `${host} did not finish linking in ${Math.round(T.handshake / 1000)} s`), T.handshake)
      const life = () => (heard = Date.now())
      ws.addEventListener("message", life)
      ws.addEventListener("pong" as "message", life)
      ws.addEventListener("ping" as "message", life)
      ws.addEventListener("open", () => {
        opened = true
        life()
        const peer = new Peer(wsTransport(ws))
        const agent = new AcpAgent(peer, limits, instance.connection, o.hub, protocol)
        // Linked once the instance's `initialize` was answered — not at the open socket, which the
        // instance accepts before it has judged the token.
        agent.onInitialized = () => {
          if (done || linkedAt) return
          linkedAt = Date.now()
          clearTimeout(deadline)
          status("linked", "linked")
        }
        peer.notify("_lembas/hello", {
          protocol,
          version: VERSION,
          harness_spec: HARNESS_VERSION,
          device: { host: hostname(), platform: `${process.platform}-${process.arch}` },
          limits: { roots: limits.roots, max_mode: limits.maxMode, require_trust: limits.requireTrust, scheduled: limits.scheduled === true, files_that_run_code: limits.filesThatRunCode === true },
        })
        // The limits apply at once, each time they are looked at. What the instance was told at
        // the start is told again by dialling again, once nothing is working here: the sessions
        // are the hub's, so they outlive the link either way.
        const said = announced(limits)
        let applied = said
        watch = setInterval(() => {
          const now = announced(limits)
          // A change is applied to what is open at once (acp.md): a session that no longer fits
          // is stopped, a terminal closed — `lembas remote disable` is a stop. Then the redial.
          if (now !== applied) {
            applied = now
            try {
              agent.enforce()
            } catch {}
          }
          if (changed || now === said || o.hub?.busy()) return
          changed = true
          ws.close()
        }, poll)
        watch.unref?.()
        // Liveness (connection.md §7): a ping every so often, and anything heard is life. A link
        // that died without a close — a cable, a sleeping laptop, a proxy that forgot it — would
        // otherwise say `linked` for ever.
        alive = setInterval(() => {
          if (Date.now() - heard >= T.silence) return giveUp("timeout", `nothing was heard from ${host} for ${Math.round(T.silence / 1000)} s`)
          try {
            ;(ws as unknown as { ping?: () => void }).ping?.()
          } catch {}
        }, T.ping)
        alive.unref?.()
      })
      ws.addEventListener("close", (e) => {
        if (changed) return end({ kind: "changed" })
        if (gaveUp) return end({ kind: "dropped", ...gaveUp, healthy: false })
        const close = CONNECTION.link.close
        // 4409: a newer link of this same device took this one's place. Dialling again would take
        // it back, and the two would close each other for ever.
        if (e.code === close.replaced) return end({ kind: "replaced", reason: e.reason })
        // 4401/4403: the instance's word that this token is done; 1008 policy, likewise.
        if (close.refused.includes(e.code)) return end({ kind: "refused", reason: e.reason || "the instance refused this device's token" })
        // 4400: the hello's protocol is not one it speaks. Dialling again would say the same.
        if (e.code === close.protocol) return end({ kind: "protocol", reason: e.reason })
        const healthy = linkedAt > 0 && Date.now() - linkedAt >= T.healthy
        end({ kind: "dropped", code: codeFor({ kind: "close", code: e.code }) ?? "unreachable", detail: opened ? `the link dropped (${e.code}${e.reason ? `: ${e.reason}` : ""})` : `${sentence("unreachable", { host })} (the link could not be opened)`, healthy })
      })
      ws.addEventListener("error", () => {})
    })
    if (o.signal?.aborted) break
    if (outcome.kind === "changed") {
      status("waiting", "connecting", "the remote settings changed; linking again")
      continue
    }
    if (outcome.kind === "refused") {
      // Refused — but with which token? Signed in again since this dial began (`lembas login`
      // replaces the token and signs the old one out, which is what closed this link): the new
      // one has not been tried, so it is, at once.
      if (loginMark(o.instance) !== mark && loginMark(o.instance)) {
        status("waiting", "connecting", "the sign-in kept here changed; linking again with it")
        failures = 0
        continue
      }
      const stopped = status("stopped", "signed_out", `${sentence("signed_out", { host })} (${outcome.reason})`)
      if (await healed(mark)) continue
      return finish(o.signal?.aborted ? status("stopped", "stopped", "stopped") : stopped)
    }
    if (outcome.kind === "replaced") {
      const stopped = status("stopped", "replaced", `${sentence("replaced", { host })}${outcome.reason ? ` (${outcome.reason})` : ""}`)
      if (await healed(mark)) continue
      return finish(o.signal?.aborted ? status("stopped", "stopped", "stopped") : stopped)
    }
    if (outcome.kind === "protocol") {
      const said = `the instance does not speak link protocol ${protocol}, which this LLeMbas CLI ${VERSION} speaks: it needs a LLeMbas 2.0 server — update the server, or use LLeMbas CLI 1.x with it${outcome.reason ? ` (${outcome.reason})` : ""}`
      const stopped = status("stopped", "server_too_old", said)
      if (await healed(mark)) continue
      return finish(o.signal?.aborted ? status("stopped", "stopped", "stopped") : stopped)
    }
    // Dropped, or never made. The wait starts over only after a link that stayed healthy
    // (connection.md §9): one that opens and is closed a moment later — a handshake the instance
    // gives up on, a message it will not take — grows the wait like any other failure.
    failures = outcome.healthy ? 1 : failures + 1
    const wait = reconnectWait(failures, T.random(), first, ceiling)
    status("waiting", outcome.code, `${outcome.detail}; trying again in ${wait < 1000 ? `${wait} ms` : `${Math.round(wait / 1000)} s`}`)
    await sleep(wait, o.signal)
  }
  return finish(status("stopped", "stopped", "stopped"))
}

/** Wait, or stop waiting when `signal` aborts. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((r) => {
    const t = setTimeout(done, ms)
    function done() {
      clearTimeout(t)
      signal?.removeEventListener("abort", done)
      r()
    }
    signal?.addEventListener("abort", done, { once: true })
  })
}
