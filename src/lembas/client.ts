// Talking to a LLeMbas instance: finding it, signing this machine in by device code (RFC 8628),
// reading the account's models and what else it offers, and signing out. The `webui` connection
// (webui.ts) uses the same calls at every start.
//
// The instance's address is all a person types. `/.well-known/lembas.json` says whether it is
// LLeMbas at all, which versions it speaks, and where to log in, so nobody is asked to approve
// anything for a server that only looks like one.
import { existsSync, readFileSync } from "node:fs"
import { hostname } from "node:os"
import { VERSION } from "../version.ts"
import { belowMinimum, CONNECTION, judgeVersions, minimumFor, normalise as oneRule, onOrigin, retryAfter, sentence, tokenRefused, USER_AGENT, type Code } from "./connection.ts"

/** The device protocol this build speaks (LLeMbas `services/device_link.py:PROTOCOL`): 3, the
 *  same number as the link's `_lembas/*` extension (acp/agent.ts LEMBAS_PROTOCOL). */
export const PROTOCOL = 3
/** The ones it can log in to and link with: 3 alone. LLeMbas CLI 2.0 needs a LLeMbas 2.0 server
 *  (its tree, its memory, its models only); a 1.x server speaks 1 and 2, and is refused with a word
 *  on what to update (harness/acp.md *Versions*). */
export const PROTOCOLS = [3]

/** What the server lists as its link protocols: `protocols` where it says, else `protocol`. */
const listed = (d: Pick<Discovery, "protocol" | "protocols">): number[] => (Array.isArray(d.protocols) && d.protocols.length ? d.protocols : [d.protocol])

/** What this CLI says to a server that does not speak its protocol — at login, and at a dial —
 *  and which side is the old one (harness connection.md §5): a 1.x server (1 and 2) needs
 *  updating, a newer one needs a newer CLI. The numbers follow the sentence, for whoever reads a log. */
export function protocolMismatch(base: string, d: Pick<Discovery, "protocol" | "protocols" | "version">): { code: "server_too_old" | "client_too_old"; message: string } {
  const theirs = listed(d)
  const code = judgeVersions(PROTOCOLS, theirs).verdict === "client_too_old" ? "client_too_old" : "server_too_old"
  return { code, message: `${sentence(code, { host: hostOf(base), version: d.version })} (it speaks link protocol ${theirs.join(" and ")}; LLeMbas CLI ${VERSION} speaks ${PROTOCOLS.join(" and ")})` }
}

/** A failure talking to the server, with its machine code (harness connection.json `codes`):
 *  what `lembas login --json` and the service's status file say beside the sentence. */
export class LembasError extends Error {
  constructor(
    message: string,
    readonly code: Code = "failed",
    /** A 429's `Retry-After`, in seconds. */
    readonly retryAfter?: number,
  ) {
    super(message)
  }
}
/** The instance answered 401: the token this machine holds is revoked or unknown there. `login` signs in afresh. */
export class SignInRejected extends LembasError {
  constructor(message: string) {
    super(message, "signed_out")
  }
}
/** The server and this CLI speak no link protocol in common: no login, and no dial gets further. */
export class ProtocolError extends LembasError {}

const hostOf = (url: string): string => {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

export interface Discovery {
  service: "lembas"
  version: string
  /** The instance's own name (Example), where it gives one. */
  name?: string
  /** What a device calls it: its name as a connection name (example). */
  connection?: string
  protocol: number
  /** Every link protocol it speaks (`protocol: 1, protocols: [1, 2]` — `protocol` stays the
   *  lowest, so a client that compares it for equality still logs in). */
  protocols?: number[]
  harness_spec: string
  /** The server's own idea of its address. Advisory: shown and logged, never stored and never
   *  compared — what is stored is the address the person typed (harness connection.md §1). */
  base_url: string
  /** The lowest version of each product the server still serves (connection.md §5):
   *  `{ cli: "2.0.0" }`. Absent, or without this product: no minimum. */
  min_clients?: Record<string, string>
  api: { openai: string; instance?: string }
  login: { device: { code: string; token: string; verify: string } }
}

/** One entry of /v1/models: OpenAI's fields, then the harness spec's model metadata. */
export interface ServedModel {
  id: string
  name?: string
  family?: string
  context?: number
  max_output?: number
  temperature?: number
  top_p?: number
  efforts?: string[]
  effort?: string
  /** Spec 3.2.0: the server turns thinking off for enable_thinking false. */
  thinking_switch?: boolean
  vision?: boolean
  /** Spec 3.8.0 (harness pages.md): the model can write HTML pages. */
  html_pages?: boolean
  /** Spec 3.9.0 (harness interactive.md): for a person's own turns only. Sent only when true. */
  interactive_only?: boolean
  tools?: boolean
  notes?: string
  capacity?: { group?: string; single_session?: boolean; parallel?: number }
  default?: boolean
  /** The provider's slug — the part of `id` before its `/` — and what kind of model it is. */
  provider?: string
  /** "chat", "embedding", "stt", "tts" or "image"; absent from an older instance, which
   *  lists chat models only. */
  kind?: string
}

export interface Tls {
  ca?: string
}

/** Where a CA bundle that includes the system's own (and so an estate's internal CA, once it is
 *  installed system-wide) usually is. Bun trusts its built-in roots, not these, so a private CA
 *  needs naming — and this is the name to try before asking. */
export const SYSTEM_BUNDLES = ["/etc/ssl/certs/ca-certificates.crt", "/etc/pki/tls/certs/ca-bundle.crt", "/etc/ssl/cert.pem"]

function tlsInit(tls: Tls | undefined): { tls?: { ca: string } } {
  if (!tls?.ca) return {}
  try {
    return { tls: { ca: readFileSync(tls.ca, "utf8") } }
  } catch {
    throw new LembasError(`cannot read the CA file ${tls.ca}`)
  }
}

function untrusted(e: unknown): boolean {
  const code = String((e as { code?: string }).code ?? "")
  return /CERT|SIGNATURE|SELF_SIGNED|UNABLE_TO_GET_ISSUER/.test(code)
}

/** One request to the instance. Every one says who is asking (`User-Agent: llembas-cli/<version>`,
 *  harness connection.md §3), and a failure to get an answer is one of three codes with the
 *  spec's own sentence. */
async function call(url: string, init: RequestInit, tls: Tls | undefined, timeoutMs = DISCOVERY_MS, signal?: AbortSignal): Promise<Response> {
  const headers = { "user-agent": USER_AGENT, ...(init.headers as Record<string, string> | undefined) }
  try {
    return await fetch(url, { ...init, headers, ...tlsInit(tls), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) } as RequestInit)
  } catch (e) {
    // Stopped by whoever asked (a newer autocomplete request): theirs to handle, not a failure to reach.
    if (signal?.aborted) throw e
    const host = hostOf(url)
    if (untrusted(e)) throw new LembasError(sentence("tls_untrusted", { host }), "tls_untrusted")
    if ((e as Error).name === "TimeoutError") throw new LembasError(sentence("timeout", { host }), "timeout")
    throw new LembasError(`${sentence("unreachable", { host })} (${(e as Error).message})`, "unreachable")
  }
}

const DISCOVERY_MS = CONNECTION.discovery.timeout_s * 1000

/** Whether an answer is the instance refusing the token that was sent: a 401 with its own
 *  challenge (harness connection.md §6). A 401 without it came from further along — a model's
 *  provider, whose status the instance's /v1 passes through — and signs nobody out. */
export const signedOut = (res: Response): boolean => res.status === 401 && tokenRefused(res.headers.get("www-authenticate"))

/** A 401, thrown as what it is: the sign-in refused (`SignInRejected`), or — without the
 *  instance's challenge — a failure in the instance's own words, with nobody signed out. */
async function unauthorised(res: Response, what: string): Promise<never> {
  if (signedOut(res)) throw new SignInRejected("the instance no longer accepts this sign-in — run login again")
  const said = await res
    .json()
    .then((b: any) => (typeof b?.error?.message === "string" ? b.error.message : typeof b?.detail === "string" ? b.detail : ""))
    .catch(() => "")
  throw new LembasError(`${what}: ${said.trim().slice(0, 300) || "401, and not from the instance itself (it did not refuse this sign-in)"}`, "failed")
}

/** A 429 as the error every caller here throws for one: `busy`, with what `Retry-After` said. */
export function busy(url: string, res: Response): LembasError {
  return new LembasError(sentence("busy", { host: hostOf(url) }), "busy", retryAfter(res.headers.get("retry-after")))
}

/** One request to the instance with the device's token, its JSON answer and status (spec 3.5.0:
 *  the schedule routes of /api/v2). A body that is not JSON is null. */
export async function apiCall(base: string, token: string, tls: Tls | undefined, method: string, path: string, body?: unknown, timeoutMs = 30_000, signal?: AbortSignal): Promise<{ status: number; json: any; signedOut: boolean; retryAfter?: number }> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: "application/json" }
  if (body !== undefined) headers["content-type"] = "application/json"
  const res = await call(`${base}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }, tls, timeoutMs, signal)
  const json = res.status === 204 ? null : await res.json().catch(() => null)
  // `signedOut`: the 401 is the instance's own refusal of this token, not one passed through.
  return { status: res.status, json, signedOut: signedOut(res), ...(res.status === 429 ? { retryAfter: retryAfter(res.headers.get("retry-after")) } : {}) }
}

/** What a person typed, as a base address — the one rule (connection.ts `address`) — as this
 *  module's own error, naming what was typed. */
export function normalise(address: string): string {
  try {
    return oneRule(address)
  } catch {
    throw new LembasError(`${address.trim() ? `${address.trim()}: ` : ""}${sentence("invalid_address")}`, "invalid_address")
  }
}

/** Find the instance. With no CA given and an untrusted certificate, the system's own bundle is
 *  tried once — it is what an internal CA installed on this machine is in — and returned, so the
 *  connection written afterwards uses it too. */
/** The protocols both this CLI and the instance speak: `protocols` where it says, else `protocol`. */
export function spoken(d: Pick<Discovery, "protocol" | "protocols">): number[] {
  const theirs = listed(d)
  return PROTOCOLS.filter((p) => theirs.includes(p))
}

/** The `_lembas` protocol to say in the link's hello: 3, the only one this build speaks. An
 *  instance that does not take it closes the link with 4400. Features stay gated by capabilities. */
export function linkProtocol(_protocols?: number[]): number {
  return PROTOCOL
}

export async function discover(address: string, tls?: Tls): Promise<{ discovery: Discovery; tls?: Tls; base: string }> {
  const base = normalise(address)
  const host = hostOf(base)
  const url = `${base}${CONNECTION.discovery.path}`
  let res: Response
  let used = tls
  try {
    res = await call(url, { headers: { accept: "application/json" } }, tls)
  } catch (e) {
    const bundle = SYSTEM_BUNDLES.find((f) => existsSync(f))
    if (tls?.ca || !bundle || !(e instanceof LembasError) || e.code !== "tls_untrusted") throw e
    used = { ca: bundle }
    res = await call(url, { headers: { accept: "application/json" } }, used)
  }
  // Three different things, never one sentence: it is not LLeMbas (404, or an answer that is not
  // its discovery), it is LLeMbas and failing (any other status), or it is fine.
  const notLembas = (why: string) => new LembasError(`${sentence("not_lembas", { host })} (${why})`, "not_lembas")
  if (res.status === 404) throw notLembas(`no ${CONNECTION.discovery.path}`)
  if (res.status === 429) throw busy(url, res)
  if (!res.ok) throw new LembasError(sentence("server_error", { host, status: res.status }), "server_error")
  let body: Discovery
  try {
    body = (await res.json()) as Discovery
  } catch {
    throw notLembas(`${CONNECTION.discovery.path} is not JSON`)
  }
  if (body?.service !== "lembas") throw notLembas(`${CONNECTION.discovery.path} does not say it is`)
  if (!spoken(body).length) {
    const m = protocolMismatch(base, body)
    throw new ProtocolError(m.message, m.code)
  }
  // Below the lowest version of this product the server still serves: said here, with both
  // versions and what to do, and nothing goes on.
  const minimum = minimumFor(body.min_clients, "cli")
  if (belowMinimum(VERSION, minimum).verdict === "client_too_old")
    throw new ProtocolError(sentence("client_too_old", { host, minimum: true, needed: minimum, mine: VERSION }), "client_too_old")
  if (!body.login?.device?.code) throw new LembasError(`${base} offers no device login`)
  return { discovery: body, tls: used, base }
}

export interface DeviceStart {
  device_code: string
  user_code: string
  verification_uri: string
  verification_uri_complete?: string
  expires_in: number
  interval: number
}

/** An endpoint discovery names, to call: only on the server that was asked (harness
 *  connection.md §2). Where to sign in is the server's to say — on itself, and nowhere else: an
 *  address on another origin would take the sign-in, and then the token, somewhere nobody typed. */
export function endpoint(base: string, url: unknown): string {
  if (onOrigin(base, url)) return url as string
  throw new LembasError(sentence("other_origin", { host: hostOf(base), other: typeof url === "string" && url ? url.slice(0, 200) : "none" }), "other_origin")
}

export async function startDevice(d: Discovery, tls: Tls | undefined, base: string, scopes = ["models", "memory", "link"]): Promise<DeviceStart> {
  // Both are checked before anything is sent: a code is not started that could not be finished.
  endpoint(base, d.login.device.token)
  const res = await call(
    endpoint(base, d.login.device.code),
    {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        client_id: USER_AGENT,
        // The machine's name alone: the program is said by client_id, and the web UI shows this
        // where room is short.
        device_name: hostname(),
        device_host: hostname(),
        device_platform: `${process.platform}-${process.arch}`,
        scope: scopes.join(" "),
      }),
    },
    tls,
  )
  const body = (await res.json().catch(() => ({}))) as DeviceStart & { error?: string; error_description?: string }
  if (res.status === 429) throw busy(base, res)
  if (!res.ok) throw new LembasError(body.error_description ?? body.error ?? `${res.status} ${res.statusText}`, res.status >= 500 ? "server_error" : "failed")
  return body
}

export interface Granted {
  access_token: string
  scope: string
  account: { email?: string; name?: string }
  base_url?: string
}

/** Poll until the person decides, the code runs out, or `signal` stops it. */
export async function awaitToken(d: Discovery, start: DeviceStart, tls: Tls | undefined, base: string, opts: { signal?: AbortSignal; sleep?: (ms: number) => Promise<void> } = {}): Promise<Granted> {
  const tokenUrl = endpoint(base, d.login.device.token)
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  let interval = Math.max(1, start.interval || 5)
  const deadline = Date.now() + Math.max(1, start.expires_in) * 1000
  while (Date.now() < deadline) {
    await sleep(interval * 1000)
    if (opts.signal?.aborted) throw new LembasError("cancelled")
    const res = await call(
      tokenUrl,
      {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: start.device_code }),
      },
      tls,
    )
    const body = (await res.json().catch(() => ({}))) as Granted & { error?: string }
    if (res.ok && body.access_token) return body
    switch (body.error) {
      case "authorization_pending":
        continue
      case "slow_down":
        interval += 5
        continue
      case "access_denied":
        throw new LembasError("the sign-in was denied on the instance", "not_allowed")
      case "expired_token":
        throw new LembasError("the code expired before it was approved — run login again", "expired")
      default:
        // Too many polls, or a server that fails for a moment: not the end of the sign-in. The
        // code is still good until it runs out, so wait — what Retry-After says, else one more
        // interval — and ask again.
        if (res.status === 429 || res.status >= 500) {
          const more = retryAfter(res.headers.get("retry-after"))
          if (more) await sleep(more * 1000)
          continue
        }
        throw new LembasError(`the instance refused the sign-in: ${body.error ?? `${res.status} ${res.statusText}`}`, res.status === 403 ? "not_allowed" : "failed")
    }
  }
  throw new LembasError("the code expired before it was approved — run login again", "expired")
}

/** The scopes a token carries, as the instance granted them (`models memory link`). */
export function scopesOf(scope: string | undefined): string[] {
  return (scope ?? "").split(/\s+/).filter(Boolean)
}

/** `lembas login --token-stdin`: prove a token handed over by another program — GET
 *  /api/v1/instance with it, which says the account and what the token may do (`scope`) — and
 *  return it as a device login's poll would have. A token that cannot link is refused: it would
 *  give this machine models but no agent chats, and the program handing it over is after the
 *  agent. Nothing is written by this. */
export async function checkToken(d: Discovery, token: string, tls: Tls | undefined, base: string): Promise<Granted> {
  const host = new URL(base).host
  const res = await call(`${base}/api/v1/instance`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } }, tls)
  const older = `${base} runs LLeMbas ${d.version}, which cannot say what a token may do: lembas login --token-stdin needs a newer LLeMbas 2.0 server. Update the server, or sign in with lembas login ${base}`
  if (signedOut(res)) throw new LembasError(`${host} does not accept this token: it is revoked, expired, or not one of this instance's`, "signed_out")
  if (res.status === 401) await unauthorised(res, "checking the token")
  if (res.status === 403) throw new LembasError(`${host} refused this token for its models: it needs the models scope, and the account the “Use the API” permission`, "not_allowed")
  if (res.status === 404) throw new LembasError(older, "server_too_old")
  if (res.status === 429) throw busy(base, res)
  if (!res.ok) throw new LembasError(`checking the token: ${res.status} ${res.statusText}`, res.status >= 500 ? "server_error" : "failed")
  const body = (await res.json().catch(() => undefined)) as (InstanceInfo & { scope?: unknown; account?: { email?: string; name?: string } }) | undefined
  if (!body || typeof body !== "object" || typeof body.scope !== "string") throw new LembasError(older, "server_too_old")
  const scopes = scopesOf(body.scope)
  if (!scopes.includes("link"))
    throw new LembasError(`this token cannot link this machine to ${host}: it carries ${scopes.length ? scopes.join(" ") : "no scope"}, and LLeMbas CLI's needs link (models memory link). Sign in with lembas login ${base} instead`, "not_allowed")
  const account = body.account && typeof body.account === "object" ? { email: body.account.email, name: body.account.name } : {}
  return { access_token: token, scope: scopes.join(" "), account, base_url: base }
}

export async function models(d: { api: { openai: string } }, token: string, tls: Tls | undefined, timeoutMs?: number): Promise<ServedModel[]> {
  const res = await call(`${d.api.openai}/models`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } }, tls, timeoutMs)
  if (res.status === 401) await unauthorised(res, "listing the models")
  if (res.status === 403) throw new LembasError("this account may not use the instance's models through the API (the “Use the API” permission)", "not_allowed")
  if (res.status === 429) throw busy(d.api.openai, res)
  if (!res.ok) throw new LembasError(`listing the models: ${res.status} ${res.statusText}`, res.status >= 500 ? "server_error" : "failed")
  const body = (await res.json()) as { data?: ServedModel[] }
  return Array.isArray(body.data) ? body.data : []
}

/** GET /api/v1/instance: the instance by name, the account's default model, and
 *  which of voice and web search it may use through the API. */
export interface InstanceInfo {
  name?: string
  /** The account the token belongs to. */
  account?: { email?: string; name?: string }
  /** What the token presented may do, space-separated, as its login granted it. */
  scope?: string
  connection?: string
  version?: string
  default_model?: string | null
  services?: { stt?: boolean; tts?: boolean; search?: boolean; fetch?: boolean }
}

/** The instance's own description; undefined from an instance that does not have it (a 404). */
export async function instanceInfo(base: string, token: string, tls: Tls | undefined, timeoutMs?: number): Promise<InstanceInfo | undefined> {
  const res = await call(`${base}/api/v1/instance`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } }, tls, timeoutMs)
  if (res.status === 404) return undefined
  if (res.status === 401) await unauthorised(res, "reading the instance")
  if (!res.ok) throw new LembasError(`reading the instance: ${res.status} ${res.statusText}`)
  const body = (await res.json().catch(() => undefined)) as InstanceInfo | undefined
  return body && typeof body === "object" ? body : undefined
}

/** Revoke this machine's token on the instance. Best-effort: signing out locally goes ahead even
 *  when the instance cannot be reached, and says so. */
/** DELETE /api/v1/token: the token revokes itself. `replacedBy`, a login again's new token: an
 *  instance that knows it hands the old device's agent chats to the new one first (one that does
 *  not ignores the body and only revokes). */
export async function signOut(baseUrl: string, token: string, tls: Tls | undefined, replacedBy?: string): Promise<boolean> {
  try {
    const headers: Record<string, string> = { authorization: `Bearer ${token}` }
    if (replacedBy) headers["content-type"] = "application/json"
    const body = replacedBy ? JSON.stringify({ replaced_by: replacedBy }) : undefined
    const res = await call(`${baseUrl}/api/v1/token`, { method: "DELETE", headers, body }, tls)
    return res.ok || res.status === 401
  } catch {
    return false
  }
}

/** GET /v1/usage, as the server's 2.0 answers it: counting and money, no credits. `plan`,
 *  `balance`, `balance_money`, the credit `cost` fields and `device.cost_money` are null and
 *  `windows` empty there; they are not read. */
export interface Usage {
  month: {
    from: string
    tokens_in: number
    tokens_out: number
    /** What the month cost in `currency` — null when it is in more than one currency. */
    cost_money?: number | null
    /** The month's cost per currency, `{ USD: 1.25, EUR: 0.4 }`: never added together. */
    cost_by_currency?: Record<string, number>
  }
  device: { tokens_in: number; tokens_out: number }
  /** The currency `month.cost_money` is in. */
  currency?: string
  /** An administrator of the instance. */
  admin?: boolean
  unit?: string
}

/** The usage, or undefined from an instance that does not have the endpoint. */
export async function usage(base: string, token: string, tls: Tls | undefined, timeoutMs = 5000): Promise<Usage | undefined> {
  const res = await call(`${base}/v1/usage`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } }, tls, timeoutMs)
  if (res.status === 404) return undefined
  if (res.status === 401) await unauthorised(res, "reading the usage")
  if (!res.ok) throw new LembasError(`reading the usage: ${res.status} ${res.statusText}`)
  const body = (await res.json().catch(() => undefined)) as Usage | undefined
  return body && typeof body === "object" ? body : undefined
}

/** GET/PUT /v1/me/personalization: how the account wants to be helped, the same
 *  three things a person says about themselves here (personality, personality_custom, instructions).
 *  `available`: the administrator allows it; `enabled`: and the person has it on. */
export interface Personalization {
  enabled: boolean
  available: boolean
  personality: string
  personality_custom: string
  instructions: string
}

function asPersonalization(b: unknown): Personalization | undefined {
  if (!b || typeof b !== "object") return undefined
  const o = b as Record<string, unknown>
  const str = (v: unknown) => (typeof v === "string" ? v : "")
  return { enabled: o.enabled === true, available: o.available === true, personality: str(o.personality), personality_custom: str(o.personality_custom), instructions: str(o.instructions) }
}

/** The account's personalization, or undefined from an instance without the endpoint. */
export async function personalization(base: string, token: string, tls: Tls | undefined, timeoutMs = 5000): Promise<Personalization | undefined> {
  const res = await call(`${base}/v1/me/personalization`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } }, tls, timeoutMs)
  if (res.status === 404) return undefined
  if (res.status === 401) await unauthorised(res, "reading the personalization")
  if (!res.ok) throw new LembasError(`reading the personalization: ${res.status} ${res.statusText}`)
  return asPersonalization(await res.json().catch(() => undefined))
}

/** Write it back (the CLI's /settings, logged in). 403: not available, or a token that is not a
 *  device's; 422: a field of the wrong type. */
export async function savePersonalization(base: string, token: string, tls: Tls | undefined, value: Partial<Omit<Personalization, "available">>, timeoutMs = 10_000): Promise<Personalization | undefined> {
  const res = await call(
    `${base}/v1/me/personalization`,
    { method: "PUT", headers: { authorization: `Bearer ${token}`, accept: "application/json", "content-type": "application/json" }, body: JSON.stringify(value) },
    tls,
    timeoutMs,
  )
  // 403 is two things (not available, or not a device token): the instance's own words, where it
  // says which; 422 a field it would not take.
  if (res.status === 403 || res.status === 422) {
    const detail = await res
      .json()
      .then((b: any) => (typeof b?.detail === "string" ? b.detail : typeof b?.error === "string" ? b.error : ""))
      .catch(() => "")
    if (res.status === 422) throw new LembasError(`the instance would not take that personalization${detail ? `: ${detail}` : ""}`)
    throw new LembasError(detail ? `the instance did not allow it: ${detail}` : "not allowed: the instance refused to save the personalization")
  }
  if (res.status === 401) await unauthorised(res, "saving the personalization")
  if (!res.ok) throw new LembasError(`saving the personalization: ${res.status} ${res.statusText}`)
  return asPersonalization(await res.json().catch(() => undefined))
}
