// LLeMbas connection 1 (harness/connection.md, harness/connection.json): the one way every LLeMbas
// product connects to another, as this CLI does it. The pure parts — what a typed address becomes,
// whether two sides speak a version in common, which code and sentence a condition gets, how long
// to wait before dialling again — are here, and the spec's conformance cases (address, version,
// errors) run through them. Nothing else in the CLI decides any of these for itself.
import SPEC from "../../harness/connection.json"
import { VERSION } from "../version.ts"

export const CONNECTION = SPEC

export type Code = keyof typeof SPEC.codes
export type Product = keyof typeof SPEC.products

/** Who this is, on every HTTP request, on the link's upgrade request and as a device code's
 *  `client_id`: `llembas-cli/<version>`. */
export const USER_AGENT = identity("cli", VERSION)

export function identity(product: Product, version: string): string {
  return SPEC.identity.replace("{product}", product).replace("{version}", version)
}

/** A failure with its machine code: what a program reads, beside the sentence a person does. */
export class CodedError extends Error {
  constructor(
    readonly code: Code,
    message: string,
  ) {
    super(message)
  }
}

// ---- address ------------------------------------------------------------------------------

export interface Address {
  /** scheme://host[:port] — lower case, no default port, no path, query, fragment or slash. */
  base: string
  /** Whether a scheme was typed: without one, https is a default and not the person's word. */
  scheme_given: boolean
}

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i

/** What a person typed, as the base address every product stores, shows and compares
 *  (connection.md §1). Throws `invalid_address`. */
export function address(typed: string): Address {
  const bad = () => new CodedError("invalid_address", sentence("invalid_address"))
  const a = typeof typed === "string" ? typed.trim() : ""
  if (!a || /\s/.test(a)) throw bad()
  const given = SCHEME.test(a)
  // A scheme with no host after it (`http:///x`) is not read as a host further along.
  if (given && !/^[^:]+:\/\/[^/?#\\]/.test(a)) throw bad()
  let u: URL
  try {
    u = new URL(given ? a : `https://${a}`)
  } catch {
    throw bad()
  }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || !u.hostname) throw bad()
  return { base: `${u.protocol}//${u.host}`, scheme_given: given }
}

/** The base address alone. */
export function normalise(typed: string): string {
  return address(typed).base
}

/** Whether two addresses are one server: equal once both are normalised — and an address typed
 *  without a scheme is the same server as a stored one on either scheme, since its https was only
 *  the default. Something that is not an address is the same as nothing. */
export function sameServer(a: string, b: string): boolean {
  let x: Address, y: Address
  try {
    x = address(a)
    y = address(b)
  } catch {
    return false
  }
  if (x.base === y.base) return true
  if (x.scheme_given && y.scheme_given) return false
  return x.base.replace(/^https?:/, "") === y.base.replace(/^https?:/, "")
}

/** Whether a login kept here is for the server now being signed in to (connection.md §1). The
 *  stored address and the typed one are one server — or the stored one is from before the typed
 *  address was what is stored, when it was the `base_url` the server's discovery named: then the
 *  server still names it, and discovery of the typed address says so. Never the other way round:
 *  a server cannot claim a login by naming an address in its discovery that nobody stored. */
export function sameLogin(stored: string, typed: string, discoveryBaseUrl?: unknown): boolean {
  if (sameServer(stored, typed)) return true
  if (typeof discoveryBaseUrl !== "string" || !discoveryBaseUrl.trim()) return false
  try {
    return address(stored).base === address(discoveryBaseUrl).base
  } catch {
    return false
  }
}

/** Whether `url` is on the server a base address names: same scheme, host and port. An endpoint
 *  discovery names anywhere else is not used (connection.md §2). */
export function onOrigin(base: string, url: unknown): boolean {
  if (typeof url !== "string") return false
  try {
    const u = address(url)
    return u.scheme_given && u.base === address(base).base
  } catch {
    return false
  }
}

// ---- versions -----------------------------------------------------------------------------

export interface Verdict {
  /** The version both use: the highest one in common. Null when there is none. */
  use: number | null
  verdict: "ok" | "server_too_old" | "client_too_old"
}

const whole = (list: unknown): number[] => (Array.isArray(list) ? list : [list]).filter((n): n is number => Number.isInteger(n))

/** One surface's integers, both ways (connection.md §5): `mine` what this client speaks, `theirs`
 *  what the other side lists. Nothing in common: the side whose highest is lower is the old one. */
export function judgeVersions(mine: unknown, theirs: unknown): Verdict {
  const m = whole(mine)
  const t = whole(theirs)
  const common = m.filter((n) => t.includes(n))
  if (common.length) return { use: Math.max(...common), verdict: "ok" }
  // A side that lists nothing says nothing this client can use: it is the one to update.
  if (!t.length) return { use: null, verdict: "server_too_old" }
  if (!m.length) return { use: null, verdict: "client_too_old" }
  return { use: null, verdict: Math.max(...t) > Math.max(...m) ? "client_too_old" : "server_too_old" }
}

/** stdio: the client says its `_meta.lembas.protocol`, the agent answers its own, both use the
 *  lower. `told`: the client said a higher one than the agent has, which the agent says in words. */
export function stdioProtocol(agent: number, client: unknown): { use: number; told: boolean } {
  const said = typeof client === "number" && Number.isInteger(client) && client >= 1 ? client : 1
  return { use: Math.min(agent, said), told: said > agent }
}

const RELEASE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z]+)\.(\d+))?$/

/** A product version as numbers: X.Y.Z, or X.Y.Z-<word>.N (a pre-release, older than its X.Y.Z).
 *  Undefined for anything else. */
function release(v: unknown): [number, number, number, string, number] | undefined {
  const m = typeof v === "string" ? RELEASE.exec(v.trim()) : null
  if (!m) return undefined
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ?? "", m[5] === undefined ? 0 : Number(m[5])]
}

/** Negative when version `a` is older than `b`; undefined when either is not a version. Numbers
 *  are compared as numbers, never as text; a pre-release is older than its release, and two
 *  pre-releases of one release compare by their word, then by their number. */
export function compareReleases(a: unknown, b: unknown): number | undefined {
  const x = release(a)
  const y = release(b)
  if (!x || !y) return undefined
  for (const i of [0, 1, 2] as const) if (x[i] !== y[i]) return x[i] - y[i]
  if (x[3] !== y[3]) return x[3] === "" ? 1 : y[3] === "" ? -1 : x[3] < y[3] ? -1 : 1
  return x[4] - y[4]
}

/** `min_clients` (connection.md §5): whether this product's version is below the lowest the
 *  server still serves. No minimum, or a version on either side that cannot be read: not below —
 *  a server never locks out a client by a typing mistake in its own table. */
export function belowMinimum(mine: unknown, minimum: unknown): { verdict: "ok" | "client_too_old" } {
  const c = compareReleases(mine, minimum)
  return { verdict: c !== undefined && c < 0 ? "client_too_old" : "ok" }
}

/** The minimum a server's discovery names for one product, or undefined. */
export function minimumFor(minClients: unknown, product: string | undefined): string | undefined {
  if (!product || !minClients || typeof minClients !== "object" || Array.isArray(minClients)) return undefined
  const v = (minClients as Record<string, unknown>)[product]
  return typeof v === "string" && release(v) ? v.trim() : undefined
}

/** The product a client named itself as (`llembas-nvim`, `llembas-nvim/1.0.0`): `nvim`. */
export function productOf(name: unknown): Product | undefined {
  const m = typeof name === "string" ? /^llembas-([a-z]+)(?:\/.*)?$/.exec(name.trim()) : null
  return m && m[1]! in SPEC.products ? (m[1] as Product) : undefined
}

// ---- codes and sentences ------------------------------------------------------------------

export interface Vars {
  host?: string
  product?: Product
  version?: string
  needed?: string
  /** This product's own version, and an address the server named: for the sentences that say them. */
  mine?: string
  other?: string
  /** The sentence for a client below the server's `min_clients`. */
  minimum?: boolean
  status?: number
  /** The sentence of a client of `lembas serve --stdio`, where a code has one. */
  stdio?: boolean
}

/** A code's sentence for this product, with the product's own step after it. A variable nobody
 *  gave reads as the plainest true thing ("the server"), never as a brace. */
export function sentence(code: Code, v: Vars = {}): string {
  const entry = SPEC.codes[code] as { text: string; stdio?: string; minimum?: string }
  const product = v.product ?? "cli"
  const fill: Record<string, string> = {
    host: v.host || "the server",
    product: SPEC.products[product],
    version: v.version || "(an unknown version)",
    needed: v.needed || "(a newer version)",
    mine: v.mine || "(an unknown version)",
    other: v.other || "another address",
    status: String(v.status ?? "an error"),
  }
  let text = (v.minimum && entry.minimum ? entry.minimum : v.stdio && entry.stdio ? entry.stdio : entry.text).replace(/\{(\w+)\}/g, (_, k: string) => fill[k] ?? "")
  // A sentence that begins with the stand-in for a host nobody named begins with a capital; a
  // host's own name is never changed.
  if (!v.host) text = text.charAt(0).toUpperCase() + text.slice(1)
  const step = (SPEC.steps as Record<string, Record<string, string>>)[code]?.[product]
  return step ? `${text} ${step}` : text
}

export type Condition =
  | { kind: "network"; error: "dns" | "refused" | "reset" | "timeout" | "tls" }
  | { kind: "discovery"; status: number; json?: boolean; service?: unknown }
  | { kind: "http"; status: number; retry_after?: unknown; challenge?: unknown }
  | { kind: "close"; code: number }
  | { kind: "versions"; mine: unknown; theirs: unknown }
  | { kind: "state"; code: Code }

/** The code a condition gets (connection.md §11), or null when nothing is wrong. */
export function codeFor(c: Condition): Code | null {
  switch (c.kind) {
    case "network":
      return c.error === "tls" ? "tls_untrusted" : c.error === "timeout" ? "timeout" : "unreachable"
    case "discovery":
      if (c.status === 404) return "not_lembas"
      if (c.status < 200 || c.status > 299) return "server_error"
      return c.json === false || c.service !== "lembas" ? "not_lembas" : null
    case "http":
      // A 401 is the server refusing the token only when it carries the server's own challenge:
      // its /v1 routes pass a model provider's status through, and a provider's 401 is not a
      // sign-out (connection.md §6).
      if (c.status === 401) return tokenRefused(c.challenge) ? "signed_out" : "failed"
      if (c.status === 403) return "not_allowed"
      if (c.status === 429) return "busy"
      return c.status >= 500 ? "server_error" : null
    case "close":
      if (c.code === SPEC.link.close.protocol) return "server_too_old"
      if (SPEC.link.close.refused.includes(c.code)) return "signed_out"
      if (c.code === SPEC.link.close.replaced) return "replaced"
      return "unreachable"
    case "versions": {
      const v = judgeVersions(c.mine, c.theirs).verdict
      return v === "ok" ? null : v
    }
    case "state":
      return c.code
  }
}

/** A condition as its code and sentence. A 429 also says how long to wait first (`retry_s`:
 *  `Retry-After`, or null where the client's own schedule decides). */
export function explain(c: Condition, v: Vars = {}): { code: Code; text: string; retry_s?: number | null } | null {
  const code = codeFor(c)
  if (!code) return null
  const status = c.kind === "discovery" || c.kind === "http" ? c.status : v.status
  const text = sentence(code, { ...v, status })
  return c.kind === "http" && code === "busy" ? { code, text, retry_s: retryAfter(c.retry_after) ?? null } : { code, text }
}

/** Whether a 401's `WWW-Authenticate` header is the LLeMbas server's own challenge —
 *  `Bearer realm="lembas"` — and so its word that the token sent is not accepted. The scheme in any
 *  case of letters, the realm quoted or not; any other 401 came from further along. */
export function tokenRefused(challenge: unknown): boolean {
  if (typeof challenge !== "string") return false
  const m = /^\s*([A-Za-z]+)\s+(.*)$/s.exec(challenge)
  if (!m || m[1]!.toLowerCase() !== SPEC.challenge.scheme.toLowerCase()) return false
  const realm = /(?:^|[\s,])realm\s*=\s*(?:"([^"]*)"|([^\s,]+))/i.exec(m[2]!)
  return (realm?.[1] ?? realm?.[2]) === SPEC.challenge.realm
}

/** `Retry-After` as whole seconds to wait: a number of seconds as the header gives it, at least 1
 *  and at most the ceiling. Undefined for a header that is absent or says anything else (a date
 *  needs a clock both sides agree on: the client's own schedule is used instead). */
export function retryAfter(header: unknown): number | undefined {
  const text = typeof header === "number" ? String(header) : typeof header === "string" ? header.trim() : ""
  if (!/^\d{1,9}$/.test(text)) return undefined
  return Math.min(SPEC.retry_after.ceiling_s, Math.max(1, Number(text)))
}

// ---- reconnecting -------------------------------------------------------------------------

/** The wait before dial number `failures + 1` (connection.md §9): 1 s doubling to 60 s, ±20 %.
 *  `failures`: how many dials in a row ended without a connection that stayed healthy for
 *  `healthy_s` — only such a connection sets it back to none. `random` in [0, 1). */
export function reconnectWait(failures: number, random = Math.random(), first = SPEC.reconnect.first_s * 1000, ceiling = SPEC.reconnect.ceiling_s * 1000): number {
  const base = Math.min(ceiling, first * 2 ** Math.min(30, Math.max(0, failures - 1)))
  return Math.round(base * (1 + SPEC.reconnect.jitter * (2 * random - 1)))
}
