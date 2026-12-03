#!/usr/bin/env bun
import { existsSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { createApp } from "./app.ts"
import { expandSlash } from "./session/commands.ts"
import { attachmentsFor } from "./project/attach.ts"
import { ConfigError, loadConfig } from "./config/load.ts"
import { asMode, EFFORTS, MODES, type Mode } from "./config/schema.ts"
import { isLocal, localRoot } from "./config/paths.ts"
import { SettingError } from "./config/settings.ts"
import { renderJson, renderPlain, settleJobs, terminalAsker } from "./headless.ts"
import { enterLocal, localFor, LocalError, localRefusal, localTmp, LOCAL_FLAGS } from "./project/local.ts"
import { findProject, setTrust, trustOf } from "./project/root.ts"
import { isLevel, levelsFor } from "./provider/effort.ts"
import { clientFor, ModelError, NOT_LOGGED_IN, resolveModel } from "./provider/index.ts"
import { Store } from "./session/store.ts"
import { promptTitle } from "./session/title.ts"
import { VERSION } from "./version.ts"

const HELP = `lembas ${VERSION} — terminal coding agent and project manager

Usage:
  lembas [-l] [-m model] [--mode M] [-c | -s id]
                                  the TUI (-c continues the last session here, -s resumes one)
  lembas run [options] "…"        one prompt, headless
  … | lembas complete --shell <bash|zsh|fish> [--cwd <dir>] [--history <file>] [--timeout-ms n] [--model id] [--debug]
                                  the rest of a shell command line (the line so far on stdin),
                                  from your autocomplete model; printed, never run
  lembas models                   list the server's models
  lembas terminal --window <id> [--pane n] [--terminal-context file] [-m model] [--mode manual|auto] [--new]
                                  the display of a LLeMbas terminal: what the agent says, beside
                                  your own pane, where what it runs is typed (started by the
                                  terminal; it takes its input from the terminal, not from a box)
  lembas terminal models [--json] | models set [--main <model>|default] [--autocomplete <model>|default]
                                  the terminal's own chat model and autocomplete model
  lembas terminal settings [--cwd <dir>] [--json]
  lembas terminal settings set (--global | --cwd <dir>) <key>=<value>…  ·  settings forget --cwd <dir>
                                  the terminal's settings, kept on this machine for everywhere
                                  and per working directory (the nearest directory's win):
                                  main_model, autocomplete_model, mode, ai, autocomplete,
                                  suggestions, highlight, display_width; the value "default" removes a key
  lembas sessions [--json]        list recent sessions (--json: one array of {id, title, model,
                                  root, updated}, newest first)
  lembas sessions delete <id>…    delete sessions, here and in the web UI
  lembas sessions prune [--dry-run]
                                  delete every session nobody said anything in, but the last
                                  hour's (--dry-run: list them)
  lembas config check             validate ~/.config/lembas
  lembas config list | get <key> | set <key> <value> [--project]
                                  settings (the same as /settings in the TUI)
  lembas config schema [--link]
                                  write JSON Schemas for editors (--link: point the files at them)
  lembas login [address] [--ca file] [--default] [--keep-services] [--json]
                                  sign in to a LLeMbas server: its models, voice and search
                                  (again: read them now; --default pins its default model;
                                  --json: one JSON object per line, for a program to read)
  … | lembas login --token-stdin --server <url> [--ca file] [--json]
                                  sign in with a token a program already holds (lmb_…, read
                                  from stdin only), checked against the server first
  lembas logout [name]            sign out, and remove what login wrote
  lembas serve --stdio            an ACP agent on stdin/stdout, for an editor that speaks ACP
  lembas service install | uninstall | status | logs [-f] | run
                                  work from the LLeMbas server as a background service (remote:)
  lembas service scheduled [on|off]
                                  Accept scheduled work: your schedules may run here as agent
                                  turns (remote.scheduled, off by default)
  lembas remote list | add <dir>… | remove <dir>… | enable | disable
         | mode <manual|edit|auto|plan> | terminal <on|off> | scheduled <on|off>
         | files-that-run-code <on|off>  [--json]
                                  what the server may do here (remote:): the directories it may
                                  work in (add turns remote work on), the most permissive mode,
                                  terminals; a running service applies a change within seconds
                                  (--json: one object, {enabled, roots, max_mode, terminal,
                                  scheduled, files_that_run_code})
  lembas mcp [list]               connect the MCP servers and list their tools and prompts
  lembas mcp auth <server>        sign in to a remote MCP server (OAuth)
  lembas mcp logout <server>      forget a server's stored sign-in
  lembas voice [check]            what voice input and output use
  lembas voice say "…" [-o f]     speak (or write a WAV); voice transcribe <file>
  lembas trust [--readonly]       trust the current project (its .agent/ config is then honoured)
  lembas update [--check] [--channel stable|beta] [vX.Y.Z] [--rollback]
                                  install the newest release of this major version (or the one named,
                                  any major; --rollback: the one before). A version named or rolled
                                  back to stays until lembas update is run again
  lembas kb [create|add|docs|search|rm|reindex]
                                  knowledge bases the agent can search (lembas kb help)
  lembas uninstall [--purge] [--yes]
                                  remove LLeMbas CLI (--purge: settings, sessions and memory too)
  lembas --version [--json]       (--json: one object — the version, the harness spec, and what
                                  a LLeMbas terminal may ask of this CLI)
  lembas --licenses               the licences of everything this binary contains

Local mode:
  lembas -l | --local [command …]
                                  keep everything in this project: config, sessions, memory, skills,
                                  the library, snapshots, worktrees, caches and trust live in
                                  .agent/local/lembas/ (git-ignored), and nothing is written outside
                                  it. Your logins and connections.yaml are read, never written; your
                                  config.yaml is not read (the local one is used; lembas -l config set
                                  … writes it). A LLeMbas instance is used only for its models, chat,
                                  speech in and out (/v1/audio) and the usage: no link, /remote or
                                  service, no sessions or deletes sent to it, no server library,
                                  search, fetch or embeddings, no account personalization, and no
                                  self-update. The instance still records the usage of each request,
                                  as any API does. The project is not trusted by -l itself: the first
                                  start asks, and the answer is kept in the local directory.

Options for run:
  -m, --model ID            a model the server serves, by its id — lembas models lists them
                            (default: the project's \`model\`, else the one last used in
                            this directory, else config.yaml \`model\`). With no terminal at
                            all (cron, a pipeline) a model for interactive use only is refused:
                            run it at a terminal (ssh -t), or name another model
      --mode MODE           manual | edit | auto | plan
  -e, --effort LEVEL        ${EFFORTS.join(" | ")} | off | default (one the model offers)
  -y, --yes                 approve every ask (still never the hardline)
      --json                events as JSON lines
      --reasoning           show the model's reasoning
      --no-store            do not record the session
      --no-wait             do not wait for background jobs the prompt started; stop them

In a LLeMbas terminal (LLEMBAS_TERM set), for the TUI and for run:
      --terminal-context FILE
                            what the terminal showed (a file it wrote; read once and removed),
                            attached to your next message; in the TUI also /terminal-context FILE
`

function fail(msg: string, code = 1): never {
  process.stderr.write(`lembas: ${msg}\n`)
  process.exit(code)
}

async function loginCommand(cmd: "login" | "logout", args: string[]) {
  const { codeEvent, codeInstructions, doneEvent, instances, isWebuiEntry, login, loginSummary, loginWithToken, logout, sync, LembasError, SignInRejected } = await import("./lembas/login.ts")
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      ca: { type: "string" },
      default: { type: "boolean" },
      "keep-services": { type: "boolean" },
      json: { type: "boolean" },
      // The token only ever from stdin: an argument or a variable would show in a process list.
      "token-stdin": { type: "boolean" },
      server: { type: "string" },
    },
  })
  const known = instances()
  const json = cmd === "login" && values.json
  const emit = (o: object) => console.log(JSON.stringify(o))
  // "Is this the server I am already logged in to": the one address rule, both sides normalised
  // (harness connection.md §1) — never a comparison of what happened to be typed and stored.
  const { sameServer: sameBase } = await import("./lembas/connection.ts")
  if (cmd === "login" && (values["token-stdin"] || values.server !== undefined)) {
    const usage = "usage: … | lembas login --token-stdin --server <url> [--json] [--ca file]"
    if (!values["token-stdin"]) fail(`--server goes with --token-stdin (${usage}); a sign-in by code is lembas login <address>`, 2)
    if (!values.server) fail(usage, 2)
    if (positionals.length) fail(`--token-stdin takes the address as --server <url> (${usage})`, 2)
    if (process.stdin.isTTY) fail(`--token-stdin reads the token from a pipe, never from the terminal or an argument (${usage})`, 2)
  }
  try {
    if (cmd === "login" && values["token-stdin"]) {
      const token = (await Bun.stdin.text()).slice(0, 65536)
      const before = Object.values(known).find((i) => sameBase(i.base_url, values.server!))
      const r = await loginWithToken(values.server!, token, { ca: values.ca ?? before?.ca, setDefault: values.default, keepServices: values["keep-services"] })
      if (json) emit(doneEvent(r, true))
      else console.log(loginSummary(r, true).join("\n"))
      return
    }
    if (cmd === "logout") {
      const name = positionals[0] ?? (Object.keys(known).length === 1 ? Object.keys(known)[0]! : "")
      if (!name) fail(Object.keys(known).length ? `which one? lembas logout <${Object.keys(known).join("|")}>` : "not logged in to a LLeMbas server", 2)
      const r = await logout(name)
      console.log(`Signed out of ${name}${r.revoked ? "" : " here (the server could not be told — revoke it under User → Security → Devices there)"}; its sign-in is removed here.`)
      if (r.modelLeft) console.log(`config.yaml still starts on ${r.modelLeft}: choose another with lembas config set model <id>.`)
      return
    }
    let address = positionals[0] ?? ""
    // `login` again with no address refreshes the one instance there is.
    const again = address ? Object.values(known).find((i) => sameBase(i.base_url, address)) : Object.keys(known).length === 1 ? Object.values(known)[0] : undefined
    if (again && !values.ca && isWebuiEntry(again.connection)) {
      try {
        const r = await sync(again.connection, { setDefault: values.default })
        if (json) emit(doneEvent(r, false))
        else console.log(loginSummary(r, false).join("\n"))
        return
      } catch (e) {
        // The token here was revoked or is unknown to the instance: refreshing it can never work,
        // and "run login again" would send the person straight back here. Sign in afresh instead;
        // the new login replaces the old one.
        if (!(e instanceof SignInRejected)) throw e
        if (!json) console.error("The LLeMbas server no longer accepts the sign-in kept here: signing in again.")
        address = again.base_url
      }
    }
    // An older kind of login (the models copied into connections.yaml) is replaced by signing in
    // again, at the address it had.
    if (again && !address) address = again.base_url
    if (!address) {
      if (!process.stdin.isTTY || json) fail("usage: lembas login <server address>", 2)
      process.stdout.write("LLeMbas server address: ")
      for await (const line of console) {
        address = line.trim()
        break
      }
      if (!address) fail("no address given", 2)
    }
    const r = await login(address, {
      ca: values.ca ?? again?.ca,
      setDefault: values.default,
      keepServices: values["keep-services"],
      onCode: (start, d) => (json ? emit(codeEvent(start, d)) : console.log(`\n${codeInstructions(start, d)}\n`)),
    })
    if (json) emit(doneEvent(r, true))
    else console.log(loginSummary(r, true).join("\n"))
  } catch (e) {
    if (e instanceof LembasError) {
      // `code`: what a program driving the login reads (harness connection.md §10) — never the sentence.
      if (json) emit({ event: "error", code: e.code, message: e.message })
      fail(e.message)
    }
    throw e
  }
}

async function main() {
  // The environment as it was given, before local mode sets anything in it.
  const startEnv = { ...process.env }
  let argv = process.argv.slice(2)
  // -l / --local: before the command, or anywhere among the TUI's options.
  let local = false
  while (LOCAL_FLAGS.includes(argv[0] ?? "")) {
    local = true
    argv = argv.slice(1)
  }
  if ((!argv[0] || argv[0].startsWith("-")) && argv.some((a) => LOCAL_FLAGS.includes(a))) {
    local = true
    argv = argv.filter((a) => !LOCAL_FLAGS.includes(a))
  }
  const cmd = argv[0]
  if (local && (cmd === "-h" || cmd === "--help" || cmd === "help"))
    return void process.stdout.write(`Local mode here keeps everything in ${localFor(process.cwd()).root}\n\n${HELP}`)
  if (local && !["-v", "--version", "--licenses", "licenses", "-h", "--help", "help"].includes(cmd ?? "")) {
    try {
      for (const note of enterLocal(process.cwd()).notes) process.stderr.write(`${note}\n`)
    } catch (e) {
      if (e instanceof LocalError) fail(e.message)
      throw e
    }
    // What local mode turns off, said in one line.
    const off: Record<string, string> = { service: "lembas service", update: "lembas update", uninstall: "lembas uninstall (run it without -l)", remote: "lembas remote" }
    if (cmd && off[cmd]) fail(localRefusal(off[cmd]))
  }
  // install.sh asks where the three directories are before it writes anything into them.
  // Internal, so not in --help; it prints where each one is, and install.sh writes where it says.
  if (cmd === "__paths") {
    const { paths } = await import("./config/paths.ts")
    return void console.log(`config=${paths.config}\ndata=${paths.data}\nstate=${paths.state}`)
  }
  if (cmd === "-h" || cmd === "--help" || cmd === "help") return void process.stdout.write(HELP)
  if (cmd === "--licenses" || cmd === "licenses") return void process.stdout.write((await import("../LICENSES.txt", { with: { type: "text" } })).default)

  if (!cmd || cmd.startsWith("-") && !["-v", "--version"].includes(cmd)) {
    const { values } = parseArgs({
      args: argv,
      options: {
        model: { type: "string", short: "m" },
        mode: { type: "string" },
        effort: { type: "string", short: "e" },
        continue: { type: "boolean", short: "c" },
        session: { type: "string", short: "s" },
        "terminal-context": { type: "string" },
      },
    })
    if (!process.stdin.isTTY || !process.stdout.isTTY) fail('the TUI needs a terminal; use: lembas run "…"', 2)
    // Local mode: the TUI starts again with TMPDIR inside the project, which the runtime reads
    // only as it starts (the native library it unpacks goes there). The user's TMPDIR is passed on
    // for the commands the agent runs.
    const root = localRoot()
    if (root && process.env.TMPDIR !== localTmp(root))
      await (await import("./reload.ts")).restart(["-l", ...argv], { ...startEnv, TMPDIR: localTmp(root), LEMBAS_OUTER_TMPDIR: startEnv.TMPDIR ?? "" })
    if (values.mode && !asMode(values.mode)) fail(`--mode must be one of ${MODES.join(", ")}`, 2)
    // A LLeMbas terminal (harness acp.md, *A terminal as the client*): what it showed, read once
    // — after the restart above, which would otherwise find the file gone — and refused in words
    // before anything is started.
    const terminal = (await import("./terminal/env.ts")).terminalEnv()
    const shown = values["terminal-context"] !== undefined ? (await import("./terminal/session.ts")).contextFromFlag(values["terminal-context"], terminal) : undefined
    if (shown && "refused" in shown) fail(shown.refused, 2)
    await (await import("./lembas/webui.ts")).refreshWebui({ timeoutMs: 3000 })
    const { runTui } = await import("./tui/index.tsx")
    const done = await runTui({
      cwd: process.cwd(),
      model: values.model,
      mode: asMode(values.mode),
      effort: values.effort,
      resume: values.session ?? (values.continue ? "last" : undefined),
      ...(terminal ? { terminal } : {}),
      ...(shown ? { terminalContext: shown.context } : {}),
    })
    if (done.reload) await (await import("./reload.ts")).restart(done.reload)
    process.exit(0)
  }
  // --json: what a LLeMbas terminal reads to know what this CLI can do for it (harness acp.md,
  // *A terminal as the client*); a CLI from before it prints the bare version here too.
  if (cmd === "--version" || cmd === "-v") return void console.log(argv.includes("--json") ? (await import("./terminal/env.ts")).versionJson() : VERSION)

  // The terminal's display, and the terminal's two models (harness acp.md, *The terminal's display*).
  if (cmd === "terminal") {
    const { terminalCommand } = await import("./terminal/cli.ts")
    process.exit(await terminalCommand(argv.slice(1)))
  }

  // A shell line completed, for a LLeMbas terminal: one request with the login, nothing else read.
  if (cmd === "complete") {
    const { completeCommand } = await import("./terminal/complete.ts")
    const max = (await import("./harness.ts")).LOOP.terminal.complete.stdin_max_bytes
    const stdin = process.stdin.isTTY ? "" : (await Bun.stdin.text()).slice(0, max)
    process.exit(await completeCommand(argv.slice(1), { stdin, out: (t) => process.stdout.write(t), err: (l) => process.stderr.write(`${l}\n`) }))
  }

  if (cmd === "login" || cmd === "logout") return void (await loginCommand(cmd, argv.slice(1)))

  if (cmd === "remote") process.exit((await import("./remote.ts")).remoteCommand(argv.slice(1)))

  // A webui connection's models are the instance's as they are now: read before anything that
  // loads the configuration to use it. A few seconds at most; an instance that does not answer
  // leaves what it said last.
  if (["run", "models", "serve", "service", "voice", "config"].includes(cmd ?? "")) await (await import("./lembas/webui.ts")).refreshWebui({ timeoutMs: 3000 })

  if (cmd === "serve") {
    if (!argv.includes("--stdio")) fail("usage: lembas serve --stdio", 2)
    const { Peer, stdioTransport } = await import("./acp/rpc.ts")
    const { AcpAgent } = await import("./acp/agent.ts")
    // stdout is the protocol: anything else printed would corrupt it, so it goes to stderr.
    console.log = (...a: unknown[]) => console.error(...a)
    const peer = new Peer(stdioTransport())
    // What the server says of itself now (its minimum for each client), kept with the login for
    // `initialize` to pass on; not waited for.
    void import("./lembas/login.ts").then((m) => m.refreshDiscovery())
    new AcpAgent(peer)
    await new Promise<void>((resolve) => peer.onClose(resolve))
    process.exit(0)
  }

  if (cmd === "service") {
    const service = await import("./service.ts")
    const sub = argv[1] ?? "status"
    if (sub === "install") return void console.log(service.install().join("\n"))
    if (sub === "uninstall") return void console.log(service.uninstall().join("\n"))
    if (sub === "status") return void console.log(service.status().join("\n"))
    if (sub === "logs") process.exit(service.logs(argv.includes("-f") || argv.includes("--follow")))
    if (sub === "run") process.exit(await service.run(argv[2]))
    // Accept scheduled work (spec 3.5.0): the same switch as `lembas remote scheduled`.
    if (sub === "scheduled") {
      const { remoteCommand } = await import("./remote.ts")
      const v = argv[2]
      if (v === undefined || v === "--json") {
        const { remoteState } = await import("./config/remote.ts")
        const s = remoteState()
        if (v === "--json") console.log(JSON.stringify({ scheduled: s.scheduled, enabled: s.enabled }))
        else console.log(`accept scheduled work: ${s.scheduled ? "on" : "off"}${s.scheduled && !s.enabled ? " (but remote work is off, so nothing runs: lembas remote enable)" : ""}`)
        process.exit(0)
      }
      process.exit(remoteCommand(["scheduled", ...argv.slice(2)]))
    }
    fail("usage: lembas service install | uninstall | status | logs [-f] | run [name] | scheduled [on|off]", 2)
  }

  if (cmd === "run") {
    const { values, positionals } = parseArgs({
      args: argv.slice(1),
      allowPositionals: true,
      options: {
        model: { type: "string", short: "m" },
        mode: { type: "string" },
        effort: { type: "string", short: "e" },
        yes: { type: "boolean", short: "y" },
        json: { type: "boolean" },
        reasoning: { type: "boolean" },
        "no-store": { type: "boolean" },
        "no-wait": { type: "boolean" },
        "terminal-context": { type: "string" },
      },
    })
    let prompt = positionals.join(" ").trim()
    if (!prompt && !process.stdin.isTTY) prompt = (await new Response(Bun.stdin.stream()).text()).trim()
    if (!prompt) fail('nothing to do: lembas run "your prompt"', 2)
    if (values.mode && !asMode(values.mode)) fail(`--mode must be one of ${MODES.join(", ")}`, 2)
    if (values.effort && !isLevel(values.effort)) fail(`--effort must be one of ${EFFORTS.join(", ")}, off, default`, 2)

    // A LLeMbas terminal: what it showed goes with this prompt (read once, refused in words).
    const terminal = (await import("./terminal/env.ts")).terminalEnv()
    const shown = values["terminal-context"] !== undefined ? (await import("./terminal/session.ts")).contextFromFlag(values["terminal-context"], terminal) : undefined
    if (shown && "refused" in shown) fail(shown.refused, 2)
    const { nobodyAtIt, RUN_HINT } = await import("./provider/interactive.ts")
    const { InteractiveOnlyError } = await import("./app.ts")
    const options = {
      cwd: process.cwd(),
      model: values.model,
      mode: asMode(values.mode),
      effort: values.effort,
      asker: terminalAsker({ yes: values.yes ?? false, unattended: loadConfig().config.question?.unattended, theme: loadConfig().config.theme }),
      unattended: !values.yes && !process.stdin.isTTY,
      store: values["no-store"] ? (false as const) : undefined,
      snapshots: false as const,
      modelTitles: false as const,
      // A one-shot run starts on the directory's model and never becomes it (spec 3.9.0).
      kind: "run" as const,
      ...(terminal ? { terminal } : {}),
      // With no terminal at all it is a batch job — a cron line, a pipeline — and never runs on an
      // interactive-only model (harness interactive.md §2).
      ...(nobodyAtIt({ stdin: process.stdin.isTTY, stdout: process.stdout.isTTY, stderr: process.stderr.isTTY }) ? { automated: true as const } : {}),
    }
    let app: ReturnType<typeof createApp>
    try {
      app = createApp(options)
    } catch (e) {
      // The sentence, and the way forward.
      if (e instanceof InteractiveOnlyError) fail(`${e.message}\n${RUN_HINT}`)
      throw e
    }
    if (values.json) renderJson(app.bus)
    else renderPlain(app.bus, { color: process.stderr.isTTY ?? false, showReasoning: values.reasoning ?? false, icons: app.loaded.config.icons, theme: app.loaded.config.theme })
    // One way out (shutdown.ts): the first Ctrl+C stops the turn and the wait for background
    // jobs — the run then ends by itself, 130; a second one, or SIGTERM/SIGHUP, ends it now.
    // Either way nothing the run started is left behind.
    const interrupted = new AbortController()
    const { onSignals } = await import("./shutdown.ts")
    onSignals({
      gentle: () => {
        interrupted.abort()
        app.engine.cancel()
      },
      last: (left) => {
        if (left) process.stderr.write(`lembas: stopping ${left} command${left === 1 ? "" : "s"} still running\n`)
      },
    })
    // The transcript's one line for it, not the content.
    if (shown && app.terminal) app.bus.emit({ type: "notice", level: "info", message: app.terminal.accept(shown.context) })
    // One prompt, so the MCP servers' tools must be there before it (each server has its own
    // connect timeout; a failure is a notice, not a stop).
    await Promise.race([app.mcpReady, new Promise((r) => interrupted.signal.addEventListener("abort", r, { once: true }))])
    if (interrupted.signal.aborted) process.exit(130)
    // A command that only says something (/mcp, /agents, /team — what the TUI shows as a menu):
    // its text, and no model is asked.
    // /reports reads the server, so it is answered here rather than among the commands that only
    // read this process: the list, or one report by its id or title, as text.
    const reportsArg = /^\/reports(?:\s+(\S[\s\S]*))?$/.exec(prompt.trim())
    if (reportsArg) {
      const R = await import("./lembas/reports.ts")
      let text: string
      let failed = false
      try {
        const all = await R.listReports()
        const found = reportsArg[1] ? R.findReport(all, reportsArg[1]) : undefined
        if (typeof found === "string") (text = found), (failed = true)
        else text = found ? R.reportText(await R.getReport(found.id)) : R.listLines(all).join("\n")
      } catch (e) {
        text = `/reports: ${(e as Error).message}`
        failed = true
      }
      if (values.json) {
        app.bus.emit({ type: "notice", level: failed ? "error" : "info", message: text })
        app.bus.emit({ type: "done", reason: failed ? "error" : "stop" })
      } else (failed ? console.error : console.log)(text)
      app.discardIfEmpty()
      process.exit(failed ? 1 : 0)
    }
    const said = expandSlash(app, prompt, { plain: true })
    if (said?.kind === "message") {
      // With --json the text is an event of the stream like any other, then the end; plainly, it
      // is the output. A command that could not do what was asked exits 1.
      if (values.json) {
        app.bus.emit({ type: "notice", level: said.error ? "error" : "info", message: said.text })
        app.bus.emit({ type: "done", reason: said.error ? "error" : "stop" })
      } else (said.error ? console.error : console.log)(said.text)
      app.discardIfEmpty()
      process.exit(said.error ? 1 : 0)
    }
    const atts = attachmentsFor(prompt, app.engine.o.toolCtx, app.engine.model.spec.vision === true)
    // Through the turns, like every front end: a job's note wakes the session the same way.
    const reason = await app.turns.prompt(prompt, atts.flatMap((a) => (a.image ? [a.text, a.image] : [a.text])))
    // Jobs the prompt started: their notes come back as turns of their own, unless told not to wait.
    // Not after a prompt that failed or was stopped: the jobs' notes would start turns that fail
    // the same way, or that nobody asked for, and a job that never ends would hold the run for ever.
    await settleJobs(app, !values["no-wait"] && reason !== "error" && reason !== "cancelled" && !interrupted.signal.aborted, { stop: interrupted.signal, say: (t) => process.stderr.write(`lembas: ${t}\n`) })
    // Refused before the prompt was written (capacity, a cancel at once): no empty session is left
    // to crowd `lembas sessions`. Never shared, so nobody else is told.
    app.discardIfEmpty()
    process.exit(interrupted.signal.aborted ? 130 : reason === "stop" ? 0 : reason === "steps" || reason === "budget" ? 3 : reason === "cancelled" ? 130 : 1)
  }

  if (cmd === "models") {
    const loaded = loadConfig()
    if (!Object.keys(loaded.connections).length && !Object.keys(loaded.broken).length) console.log(NOT_LOGGED_IN)
    for (const [name, c] of Object.entries(loaded.connections)) {
      console.log(`${name}  (${c.webui?.url ?? c.base_url}${c.webui?.name ? ` — ${c.webui.name}` : ""}; models ${c.webui?.fetched_at ? `read ${c.webui.fetched_at.slice(0, 16).replace("T", " ")}` : "not read yet"})`)
      for (const [id, spec] of Object.entries(c.models)) {
        const m = resolveModel(loaded, id)
        const bits = [
          spec.context ? `ctx ${spec.context}` : "",
          spec.max_output ? `out ${spec.max_output}` : "",
          spec.vision ? "vision" : "",
          spec.tools === false ? "no-tools" : "",
          ((l) => (l.control === "none" ? "" : `effort ${l.start} of ${l.levels.join("/")}`))(levelsFor(m)),
          spec.parallel ? `parallel ${spec.parallel}` : spec.single_session ? "parallel 1" : "",
        ].filter(Boolean)
        console.log(`  ${m.ref}${bits.length ? "  — " + bits.join(", ") : ""}`)
      }
    }
    for (const [name, why] of Object.entries(loaded.broken)) console.log(`${name}  ✗ ${why}`)
    for (const w of loaded.warnings) console.error(`⚠ ${w}`)
    return
  }

  if (cmd === "sessions" && (argv[1] === "delete" || argv[1] === "prune")) {
    // Deleted the way /sessions deletes: a running hub lets go of the session first and
    // tells the instance, so the web UI's chat goes too; with no hub, the word waits in the pending
    // list for the service's next link (acp/pending.ts).
    const { deleteEverywhere } = await import("./acp/share.ts")
    const { addPendingDeleted } = await import("./acp/pending.ts")
    const { REMOTE_META } = await import("./session/store.ts")
    const store = new Store()
    if (argv[1] === "delete") {
      const ids = argv.slice(2).filter((a) => !a.startsWith("-"))
      if (!ids.length) fail("usage: lembas sessions delete <id>…", 2)
      let failed = 0
      for (const id of ids) {
        if (!store.session(id)) {
          console.error(`${id}: no such session`)
          failed++
          continue
        }
        const why = await deleteEverywhere(store, id)
        if (why) {
          console.error(`${id}: not deleted — ${why}`)
          failed++
        } else console.log(`${id}: deleted`)
      }
      if (failed) process.exit(1)
      return
    }
    const dry = argv.includes("--dry-run")
    // Every session, not a page of them: the empty ones are what crowded the lists. Not one touched
    // in the last hour: with no service running nothing can say whether a terminal has it open
    // right now, empty because nobody has typed yet — and deleting that would fail its first turn.
    const settled = Date.now() - 3_600_000
    const empty = store.sessions(1_000_000).filter((s) => s.updated < settled && store.isEmpty(s.id))
    if (dry) {
      for (const s of empty) console.log(`${s.id}  ${new Date(s.updated).toISOString().slice(0, 16).replace("T", " ")}  ${s.root}`)
      console.log(`${empty.length} empty session${empty.length === 1 ? "" : "s"} would be deleted`)
      return
    }
    // The instance is told only of the ones it was shown (REMOTE_META): it never heard of the
    // rest, and a prune of a thousand must not push real deletes out of the bounded pending list.
    // Not through the hub one by one either: an empty session is held by nobody, and nobody is
    // working in it, so there is nothing to release — it goes from the store, and the word with it.
    const { connectHub } = await import("./acp/hub.ts")
    const hub = await connectHub()
    let n = 0
    const told: string[] = []
    for (const s of empty) {
      if (hub) {
        // A session open in a terminal right now, or held by the service, is not pruned from under it.
        const free = await hub.request("hub/release", { sessionId: s.id }, 5000).then(() => true, () => false)
        if (!free) continue
      }
      const shown = store.meta<boolean>(s.id, REMOTE_META) === true
      if (!store.deleteSession(s.id)) continue
      n++
      if (shown) told.push(s.id)
    }
    if (hub) {
      for (const id of told) hub.notify("hub/deleted", { sessionId: id })
      await hub.request("hub/hello", { pid: process.pid }, 5000).catch(() => {})
      hub.close()
    } else addPendingDeleted(told)
    console.log(`deleted ${n} empty session${n === 1 ? "" : "s"}`)
    return
  }

  if (cmd === "sessions") {
    const store = new Store()
    // --json: one array, newest first, at most 30 — what a program lists to resume one (harness
    // acp.md, *A terminal as the client*). Read-only.
    if (argv.includes("--json")) {
      const rows = store.sessions(30, undefined, true).map((s) => ({ id: s.id, title: s.title || promptTitle(store.firstPrompt(s.id)) || "", model: s.model, root: s.root, updated: new Date(s.updated).toISOString() }))
      return void console.log(JSON.stringify(rows))
    }
    // Only sessions somebody said something in: every start makes one, as /sessions knows.
    for (const s of store.sessions(30, undefined, true)) {
      // Sessions from before titles: their first prompt's line.
      const title = s.title || promptTitle(store.firstPrompt(s.id))
      console.log(`${s.id}  ${new Date(s.updated).toISOString().slice(0, 16).replace("T", " ")}  ${s.model}  ${s.root}${title ? "  — " + title : ""}`)
    }
    return
  }

  if (cmd === "config" && argv[1] === "schema") {
    const { installSchemas, modeline, SCHEMA_FILES } = await import("./config/jsonschema.ts")
    for (const line of installSchemas(undefined, argv.includes("--link"))) console.log(line)
    if (!argv.includes("--link"))
      console.log(
        `\nAn editor with a YAML language server checks a file against these when its first line is:\n  config.yaml:      ${modeline(SCHEMA_FILES.config)}\n  connections.yaml: ${modeline(SCHEMA_FILES.connections)}\n(lembas config schema --link adds them.)`,
      )
    return
  }

  if (cmd === "config" && (argv[1] === "list" || argv[1] === "get" || argv[1] === "set")) {
    const { Settings } = await import("./settings.ts")
    const { show, describe } = await import("./config/settings.ts")
    const p = findProject(process.cwd())
    const trusted = trustOf(p.root) === "trusted"
    const project = argv.includes("--project")
    if (project && !trusted) fail(`${p.root} is not a trusted project (lembas trust)`)
    const args = argv.slice(2).filter((a) => a !== "--project")
    // Out of a session: nothing is live, so a value is checked and written, no more — except where
    // it is the account's (personalization, logged in), which is written there.
    const { PERSONAL_KEYS, pushPersonalization } = await import("./lembas/personal.ts")
    const pushes: Promise<unknown>[] = []
    const settings = new Settings({
      projectFile: trusted ? join(p.dir, "config.yaml") : undefined,
      live: () => undefined,
      apply: () => {},
      remote(key, v) {
        const loaded = loadConfig()
        if (!loaded.personalFrom || !(PERSONAL_KEYS as readonly string[]).includes(key)) return undefined
        pushes.push(pushPersonalization(key as (typeof PERSONAL_KEYS)[number], String(v ?? "")).catch((e) => fail(`could not save ${key} to ${loaded.personalFrom}: ${(e as Error).message}`)))
        return `on ${loaded.personalFrom}, shared with the web UI`
      },
      check(key, v) {
        if (key === "model" || key === "small_model") resolveModel(loadConfig(), String(v))
      },
    })
    const label = (src: string) => (src === "global" && isLocal() ? "local" : src)
    if (argv[1] === "list") {
      for (const e of settings.list()) console.log(`${e.def.key} = ${show(e.value) || `(${e.def.fallback ?? "unset"})`}${e.source === "default" ? "" : `  [${label(e.source)}]`}${e.note ? `  (${e.note})` : ""}`)
      return
    }
    const [key, ...rest] = args
    if (!key) fail(`usage: lembas config ${argv[1]} <key>${argv[1] === "set" ? " <value> [--project]" : ""}`, 2)
    if (argv[1] === "get") {
      const e = settings.get(key)
      console.log(`${key} = ${show(e.value) || `(${e.def.fallback ?? "unset"})`}${e.source === "default" ? "" : `  [${label(e.source)}]`}`)
      if (e.note) console.log(`⚠ ${e.note}`)
      const d = describe(e.def)
      if (d) console.log(d)
      return
    }
    if (!rest.length) fail(`usage: lembas config set ${key} <value> [--project]`, 2)
    const said = settings.set(key, rest.join(" "), project ? "project" : "global").message
    await Promise.all(pushes)
    console.log(said)
    return
  }

  if (cmd === "config" && argv[1] === "check") {
    const p = findProject(process.cwd())
    const trusted = trustOf(p.root) === "trusted"
    const loaded = loadConfig({ projectConfigDir: p.dir, trusted })
    if (!trusted && existsSync(join(p.dir, "config.yaml"))) console.log(`(${p.dir}/config.yaml not read: this project is not trusted — lembas trust)`)
    console.log(`files: ${loaded.files.join(", ") || "(none)"}`)
    console.log(`connections: ${Object.keys(loaded.connections).join(", ") || "(none)"}`)
    for (const [name, why] of Object.entries(loaded.broken)) console.log(`✗ ${name}: ${why}`)
    for (const w of loaded.warnings) console.log(`⚠ ${w}`)
    // Another `lembas` first on PATH — the LLeMbas server's console script.
    const shadowed = (await import("./doctor.ts")).lembasShadowed()
    if (shadowed) console.log(`⚠ ${shadowed}`)
    if (loaded.config.model) resolveModel(loaded, loaded.config.model)
    console.log("ok")
    return
  }

  if (cmd === "mcp") {
    const { McpManager } = await import("./mcp/index.ts")
    const p = findProject(process.cwd())
    const loaded = loadConfig({ projectConfigDir: p.dir, trusted: trustOf(p.root) === "trusted" })
    const sub = argv[1] ?? "list"
    const name = argv[2]
    const mcp = new McpManager(loaded.mcp, { root: p.root, version: VERSION, notice: (m) => console.error(`⚠ ${m}`) })
    for (const [n, why] of Object.entries(loaded.broken)) if (n.startsWith("mcp:")) console.log(`✗ ${n.slice(4)}: ${why}`)
    if (!mcp.servers.size && !Object.keys(loaded.broken).some((n) => n.startsWith("mcp:"))) {
      console.log("no MCP servers configured (mcp: in ~/.config/lembas/config.yaml)")
      process.exit(0)
    }
    if (sub === "list") {
      await mcp.start()
      for (const s of mcp.servers.values()) {
        console.log(`${s.status === "connected" ? "●" : s.status === "disabled" ? "○" : "✗"} ${s.name}  (${s.cfg.command !== undefined ? "local" : s.cfg.url}${s.cfg.source === "project" ? ", project" : ""})  ${s.status}${s.error ? ` — ${s.error}` : ""}`)
        for (const t of s.tools) console.log(`    ${t.name}${t.description ? ` — ${t.description.split("\n")[0]!.slice(0, 90)}` : ""}`)
        for (const pr of s.prompts) console.log(`    /${s.name}:${pr.name}  (prompt)`)
        if (s.resources) console.log(`    (resources)`)
      }
      await mcp.close()
      process.exit(0)
    }
    if (sub === "auth" && name) {
      console.log(`Signing in to ${name}…`)
      const rl = (await import("node:readline")).createInterface({ input: process.stdin })
      const pasted = new Promise<string>((resolve) => rl.once("line", resolve))
      const s = await mcp.auth(name, (url) => console.log(`\nOpen this page and sign in:\n\n  ${url}\n\nIf the browser cannot reach this machine afterwards, paste the address it ends on here.`), pasted).catch((e) => fail((e as Error).message))
      rl.close()
      console.log(s.status === "connected" ? `${name}: signed in — ${s.tools.length} tools` : `${name}: ${s.error ?? s.status}`)
      await mcp.close()
      process.exit(s.status === "connected" ? 0 : 1)
    }
    if (sub === "logout" && name) {
      mcp.logout(name)
      console.log(`${name}: stored sign-in removed`)
      process.exit(0)
    }
    fail("usage: lembas mcp [list] | mcp auth <server> | mcp logout <server>", 2)
  }

  if (cmd === "voice") {
    const { synthesize, transcribe } = await import("./voice/speech.ts")
    const { play, playerFor, recorderFor, PLAYER_NAMES } = await import("./voice/audio.ts")
    const { spokenText, believable } = await import("./voice/text.ts")
    const v = loadConfig().config.voice
    const sub = argv[1] ?? "check"
    if (sub === "check") {
      const rec = recorderFor(v)
      const pl = playerFor(v)
      console.log(`input:  ${v?.stt ? `${v.stt.provider ?? "openai"} ${v.stt.base_url ?? ""}` : "not set up (voice.stt)"}`)
      console.log(`output: ${v?.tts ? `${v.tts.provider ?? "openai"} ${v.tts.base_url ?? v.tts.model_path ?? ""}` : "not set up (voice.tts)"}`)
      console.log(`record: ${typeof rec === "string" ? `✗ ${rec}` : rec.join(" ")}`)
      console.log(`play:   ${typeof pl === "string" ? `✗ ${pl}` : `${pl.join(" ")} — the program that plays speech (${PLAYER_NAMES[pl[0]!] ?? "an audio player"})`}`)
      if (v?.tts)
        console.log(`\nTo hear it: lembas voice say "some text" here; in the TUI, /speak reads replies aloud and\n/voice test says one sentence (voice.speak: true in config.yaml speaks from the start).`)
      process.exit(0)
    }
    if (sub === "say") {
      const { values, positionals } = parseArgs({ args: argv.slice(2), options: { out: { type: "string", short: "o" } }, allowPositionals: true })
      const text = spokenText(positionals.join(" ") || (await new Response(Bun.stdin.stream()).text()))
      if (!text) fail("nothing to say", 2)
      const audio = await synthesize(v, text).catch((e) => fail((e as Error).message))
      if (values.out) {
        await Bun.write(values.out, audio)
        console.log(`${values.out}: ${audio.length} bytes`)
      } else {
        const pl = playerFor(v)
        if (typeof pl === "string") fail(`${pl} (or give -o file.wav)`)
        await play(pl, audio).done
      }
      process.exit(0)
    }
    if (sub === "transcribe" && argv[2]) {
      const audio = new Uint8Array(await Bun.file(argv[2]).arrayBuffer())
      const text = await transcribe(v, audio).catch((e) => fail((e as Error).message))
      console.log(believable(text) || "(nothing recognisable)")
      process.exit(0)
    }
    fail('usage: lembas voice [check] | voice say "text" [-o file.wav] | voice transcribe <file>', 2)
  }

  if (cmd === "update") {
    const { check, hold, heldVersion, install, installTag, lock, rollback, installedBinary } = await import("./update/index.ts")
    const { values, positionals } = parseArgs({
      args: argv.slice(1),
      allowPositionals: true,
      options: { check: { type: "boolean" }, channel: { type: "string" }, rollback: { type: "boolean" } },
    })
    if (values.channel && values.channel !== "stable" && values.channel !== "beta") fail("--channel is stable or beta", 2)
    // One update at a time: a session updating itself on start holds the same lock.
    const unlock = lock()
    if (!unlock) fail("another LLeMbas CLI is updating right now; try again in a minute")
    process.on("exit", () => unlock())
    // An update that fails for an ordinary reason (no network, nothing kept to roll back to) is said
    // in one line, never as a program's stack.
    const PAUSED = "Automatic updates are paused until you run lembas update."
    try {
      if (values.rollback) {
        const v = rollback()
        hold(v)
        console.log(`rolled back to ${v} (--rollback again goes back). ${PAUSED}`)
        return
      }
      const config = { ...loadConfig().config.update, ...(values.channel ? { channel: values.channel as "stable" | "beta" } : {}) }
      const later = (major?: string) => (major ? `\n${major} is out: a new major version is installed only when you name it — lembas update v${major}` : "")
      const say = (r: Awaited<ReturnType<typeof install>>) => {
        if (r.kind === "installed") console.log(`updated ${r.previous} → ${r.version} (${installedBinary()}); restart lembas, or /reload in a running one`)
        else if (r.kind === "current") console.log(`${r.version} is the newest ${config.channel ?? "stable"} release of its major version${later(r.major)}`)
        else if (r.kind === "available") console.log(`${r.version} is out — lembas update installs it${later(r.major)}`)
        else if (r.kind === "skipped") console.log(r.reason)
        else fail(r.reason)
      }
      if (positionals[0]) {
        const r = await installTag(positionals[0], { config })
        if (r.kind === "installed") {
          hold(r.version)
          say(r)
          console.log(`${PAUSED} (It stays on ${r.version}.)`)
          return
        }
        return say(r)
      }
      const found = await check({ config })
      if (values.check) {
        const held = heldVersion()
        if (held) console.log(`held at ${held}, which you chose. ${PAUSED}`)
        if ("kind" in found) return say(found)
        return say({ kind: "available", version: found.release.tag.replace(/^v/, ""), ...(found.major ? { major: found.major } : {}) })
      }
      // Run by hand: whatever was held is let go of, and automatic updates go on.
      hold(undefined)
      if ("kind" in found) return say(found)
      const r = await install(found.release, found.version, { config })
      say(r)
      if (found.major) console.log(later(found.major).trim())
      return
    } catch (e) {
      fail((e as Error).message)
    }
  }

  if (cmd === "kb") {
    const { kbCommand } = await import("./library/cli.ts")
    process.exit(await kbCommand(argv.slice(1)))
  }

  if (cmd === "uninstall") {
    const { uninstall } = await import("./uninstall.ts")
    process.exit(await uninstall({ purge: argv.includes("--purge"), yes: argv.includes("--yes") || argv.includes("-y") }))
  }

  if (cmd === "trust") {
    const p = findProject(process.cwd())
    setTrust(p.root, argv.includes("--readonly") ? "readonly" : "trusted")
    console.log(`${p.root}: ${argv.includes("--readonly") ? "read-only" : "trusted"}`)
    return
  }

  fail(`unknown command "${cmd}" — see lembas --help`, 2)
}

main().catch((e) => {
  if (e instanceof ConfigError || e instanceof ModelError || e instanceof SettingError) fail(e.message)
  fail((e as Error).stack ?? String(e))
})
