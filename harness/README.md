# The harness spec

LLeMbas CLI (a terminal coding agent, TypeScript) and LLeMbas (a
self-hosted web UI, Python) are two independent projects that share **one harness design**: the
same tools, the same permission design, the same prompt texts, the same model quirks and model
metadata. This directory writes that design down as data. Each project implements it in its own
language; neither ever runs the other. LLeMbas CLI embeds these files at build time; LLeMbas vendors a pinned, hash-checked copy.

The concept-by-concept map of the two implementations, and where they still differ, is the wiki
page *Harness-parity* in LLeMbas CLI's wiki.

## What is here

| Path | What |
|---|---|
| `VERSION` | The spec's own version, apart from LLeMbas CLI's |
| `purpose.json` | The `purpose` argument added to a tool whose calls say what they are for |
| `tools/<name>.json` | One tool each: name, `scope`, `sessions`, `risk`, `exclusive`, `block` (how a call is shown: `shell`, `edit`, `read`, `search`, `web`, `task`, `plan` — not drawn, the plan card refreshes — `hidden`, `tool`), `purpose`, former names (`aliases`, per project), renamed arguments, `variables`, what a project offers of the parameters (`narrow`, per project), `offered` (`subagent`: given to subagents only, never to the main agent — `report`, `team_finish`, `team_request`; `main`, spec 3.4.0: given to the main agent only, never to a subagent — `team_add`, `team_assign`, `team_replace`, `team_stop`, `team_decide`; 3.12.0: `terminal_run`, `terminal_read`), `requires` and `unavailable` (when it can be offered, and what a call answers when that has gone), `texts` (3.7.0: a tool's other fixed answers by key — `python`'s `no_answer` and `timeout`), `confirm` (`always`: the person is asked in every mode), the description and the JSON Schema of its parameters — exactly what a model is sent |
| `prompts/` | The prompt texts; `prompts/index.json` says which are shared, which LLeMbas fragment each one is, and what each `{{variable}}` in a text means. `prompts/personality/` holds the personality presets both offer |
| `permission/hardline.json` | The floor: commands refused in every mode, protected paths, and how a command is spelled plainly before it is checked again |
| `permission/arity.json` | How much of a command an "always allow" covers |
| `permission/defaults.json` | The rules every session starts from |
| `permission/modes.json` | The four modes — manual, edit, auto, plan — as what each does with each risk class |
| `models/schema.json` | Model metadata: context, output limit, efforts and the thinking switch, vision, tools, notes, capacity (`parallel`); `levels` — the effort levels a chat offers and what each sends |
| `loop.json` | How one prompt runs: the step backstop, budgets, wrap-up, nudges, parallel calls, capacity; `jobs` — background work, its marks and limits; `subagents` — the model refusals, what names a model, the setting's label; `team` — a team's size, names, marks, refusals and texts; `progress` — the phases' texts; `context` — result ids, stubs, the output cap, the compaction table, the environment lines, the session notes; `scheduled` (3.5.0) — scheduled work on a linked computer: the setting, the modes, the approval wait, the sentinel, the watch command's limits and the refusals; `phone` (3.6.0) — phone actions: the capability, each action's fields, what is required and checked, the wait and the texts; `display` (3.7.0) — a call's title keys, states and facts, the blocks, the cards' actions; `scheduled.notify` (3.8.0) — notify-when and its texts; `pages` (3.8.0) — the fence word, the frame's variables, the note and the projection; `interactive` (3.9.0) — interactive-only models: the field, the two sentences, what each background call does with nowhere to go; `editor` (3.11.0) — autocomplete, rewrite, the editor block, diff items and buffers: their limits; `files` (3.11.0) — device files and `show`: chunk, listing, upload and size limits; `terminal` (3.12.0) — a terminal as the client: the environment, the user vars, the context file and its block, the two tools, and a shell line completed; 3.13.0, contract 2 — the display, the tool profile, the status record and the wait, what is new of a context, the two models; 3.14.0, contract 3 — a command placed at the prompt, the settings store; 3.15.0, contract 4 — the terminal renamed LLeMbas TERM: the names, and the ones from before the rename that are also read |
| `filesystem.md` | The file system a session works in: paths, node kinds, the four access levels, errors, listings, search and indexing by tokens, stacked instruction files, skills, memory |
| `context.md` | Context hygiene: what happens to a tool result when it is inserted, and never afterwards; the prefix that stays still; reasoning sent back during its turn; no absolute paths in the prompt; the `<terminal>` block (3.12.0) |
| `team.md` | Teams: a lead and the members it adds, the size setting, the room, who receives what, reports, a manager's refusals, capacity, stopping |
| `subagents.md` | Subagents: the word, which model one runs on (the session's, or one the person named), the capacity refusals, and when the Subagents setting is offered; from 3.4.0 (§5–§13) the main agent and its tree — only it adds, permissions inherited and never widened, request options, a subagent's life and its findings, what clients show |
| `phone.md` | Phone actions (3.6.0): `phone_action`, carried out by the LLeMbas app on the person's phone and confirmed there — who offers it, how a call is checked, the answer, navigation |
| `progress.md` | Progress (3.4.0): the thirteen phases every client shows the same way, the data each carries, their texts, and where they are sent |
| `reports.md` | Reports (3.8.0): a schedule's run files a report with `report_write`, or leaves a history line; notify-when (`always`, `when`, `never`) and the instruction for each; what a run leaves; the retired `[SILENT]`; a run on a linked computer |
| `pages.md` | HTML pages in answers (3.8.0, experimental): the `html-view` fence, what the model is told, the note and the text projection for a reader that cannot show a page, when pages are offered, the session note, the frame |
| `permission/rules.md` | Which permission rule decides (3.8.0): the layers, the candidate, the floors a later-made rule gives way to (3.9.0: a narrower rule that a later one narrows again is set aside), and what making a rule does; a command typed into the person's terminal (3.12.0, §4) |
| `interactive.md` | Interactive-only models (3.9.0): the field, what counts as a person's own turn, scheduled work that never runs on one, and where a session's background calls (title, compaction) go instead |
| `display.md` | Display (3.7.0): one display in every client — a tool call's title, its four states, the duration and the facts beside it, the kinds of block; how `stopped` and `failed` stay on a finished reply; what the approval, question and plan cards offer; numbers in the client's locale |
| `quirks.json` | What real servers do, and how both harnesses cope |
| `connection.md`, `connection.json` | LLeMbas connection 1: how every LLeMbas product connects to another — the one address rule and which address is stored (the typed one, normalised), discovery and its outcomes, `min_clients`, how a product names itself (`llembas-<product>/<version>`), versions judged both ways, a refused token, the link's handshake, close codes (4409: replaced) and liveness, the one reconnect schedule, state between programs as codes, and the table of conditions → code → sentence. The numbers, names and words are the JSON; `conformance/address.json`, `version.json` and `errors.json` are its cases |
| `conformance/<area>.json` | Cases with their expected results, run by both test suites |
| `acp.md` | The link between them: ACP plus every `_lembas/*` method, field and capability; scheduled work on a linked computer (3.5.0) and the two types of schedule, Chat and Agentic (3.9.0); the model last used in a directory (3.9.0); a turn the harness starts by itself, over the link (3.10.0); an editor as the client, device files, and files that are not text shown in the chat (3.11.0); a terminal as the client (3.12.0), the terminal's display, contract 2 (3.13.0), and a command placed at the prompt and the terminal's settings, contract 3 (3.14.0); the terminal renamed LLeMbas TERM, contract 4 (3.15.0) |

## Vocabulary

- **Risk classes:** `read`, `write`, `execute`, `interact`. **Reading and writing are never one
  tool** among the shared ones, so a read-only subagent is given exactly the readers.
- **Modes:** `manual`, `edit`, `auto`, `plan` (`unrestricted` is read as `auto`).
- **Scopes:** `shared` — both projects implement it; `cli` or `llembas` — only that one. The same
  two names key what is per project elsewhere: a tool's `aliases`, `loop.json`'s budgets, a
  protected path's `scope`.
- **Sessions** (a tool's `sessions`, spec 3.0.0): where a tool is offered — `chat`, a conversation
  on the server, working in the server's file system (`filesystem.md`); `agent`, a session on a
  device (the CLI's own, Desktop's agent — which is the CLI — or an agent chat the web UI runs on a
  linked device), working on that machine's disk; `both`. The two say different things: `read` is
  `shared` and `both` (each project implements it for its own world); `bash` is `cli` and `agent`;
  `mkdir` is `llembas` and `chat`.
- **Requires** (spec 3.0.0): what must hold for a tool to be offered at all — `page`: a browser
  page of the chat is open and attached (not a schedule, not a background job); `display`: the
  session is shown somewhere a file can be opened (the web UI, Desktop; not a bare terminal);
  `forge`: the session's view holds a repository mounted from a forge; `plan`: the session is in
  plan mode; `team` (3.2.0): the session's team setting allows more than one agent, and a model could
  serve as a subagent (3.3.0: `subagents.md` §4; before, the chat's model serving two requests at
  once); `phone` (3.6.0): a message in the chat came from an app on the person's phone that
  carries out phone actions (`phone.md` §1). `scheduled` (3.8.0): the session was opened by a schedule for its
  run, and the turn is that run (`reports.md` §2). `terminal` (3.12.0): the session is a terminal's own, in a LLeMbas terminal that named its command-line program, and the person has sent it a context from a pane (`acp.md`, *A terminal as the client*) — the CLI's alone: **offered: terminal client only**, never by a server. A requirement that goes away between the offer and the call makes the call answer the
  tool's `unavailable` text, word for word, as its result. **From 3.1.0 a requirement that can come
  and go during a session does not take the tool out of the list** (`context.md` §10, rule 4): the
  tool is offered from the start and answers `unavailable` while the requirement is not met.
- **Confirm** (spec 3.0.0): `always` — the call is put to the person before it runs, in every mode,
  auto included, and runs on a yes only; nothing remembers the answer (`permission/modes.json`).
- A tool's other names, per project, are listed in its `aliases` and work as the tool. A former
  name may have taken different arguments; the project converts them. The one such case:
  **`todo` → `plan_write`**, `todos[]` becoming one phase called "Work" (`pending` → `todo`,
  `in_progress` → `doing`, `completed` → `done`, `cancelled` → `dropped`; `conformance/plan.json`).
- **The plan** (`plan_write`, `plan_update`, `plan_submit`) is one structure both keep per session —
  title, summary, findings, objectives, phases of tasks with a status each, ids given by the
  implementation and never by the model — shown as a card in every UI. From 3.1.0 it is in the
  system prompt (`{{plan_context}}`) only as it was when the prompt was made; the model sees it change
  in its own `plan_write` / `plan_update` results, and a change by the person comes as a note
  (`context.md` §10). All three are offered in every mode; `plan_submit` (`requires: plan`) is the
  approval in plan mode and answers its `unavailable` text outside it. Their permission key is
  `plan` (`permission/defaults.json`), which a rule written for the former `todo` key still reaches.

## 3.15.0

- **The terminal is renamed LLeMbas TERM: terminal contract 4** (`acp.md`, *Recognising the
  terminal*, *The names before the rename*; `loop.json` `terminal.env`, `status`, `place.input`).
  No behaviour changes; every name the terminal gives the CLI does: `LLEMBAS_TERM`,
  `LLEMBAS_TERM_PANE`, `LLEMBAS_TERM_EXECUTABLE`, `LLEMBAS_TERM_STATUS_DIR`; a status record's
  first line `llembas-term-status=1`, an input mark's `llembas-term-input=1`; the default status
  directory `llembas-term`; the remote route's user var `llembas_term_status`. These are THE
  names. **The names from before the rename are also read** (`LLEMBAS_TTY…`, `llembas-tty-…`,
  `terminal.env.before` and the `…_before` keys), so the terminal's releases 1.0.0-beta.1 to 5
  work unchanged: a whole family at a time, the new one first, never a mix; a file's first line
  in either spelling.
- `lembas --version --json`: `terminal_contract: 4`, capability **`terminal_names_2`** — what a
  terminal that exports only the new names checks first.
- `connection.json` `products`: `term` — `llembas-term/<version>`, "LLeMbas TERM"; `tty` stays
  known for the terminal's releases before the rename.
- **What a command touches is a rule, and it fails closed** (`permission/rules.md` §5;
  `permission/hardline.json` `commands`). A command's words are read as the shell will expand
  them — brace lists, `~`, `$HOME`/`$PWD`, globs — and a word that cannot be resolved (`~name`,
  any other variable, a sequence, a substitution) makes the line *unresolved*: never allowed by
  a rule, asked instead. A path riding on an option (`--opt=PATH`, `-fPATH`) or behind `name=`
  is a path; a quoted `>` is not a redirection; a `cd` moves where later paths are read.
  **Both implementations must change**: before, `cat .en{v,}`, `cat ~name/.ssh/key`,
  `wc --files0-from=.env` and `rg -f.env x` were allowed where `cat .env` asks.
- **The protected paths hold for commands** (`rules.md` §5.5; `hardline.json`
  `commands.readers`): a redirection into one, or a command naming one whose program is not
  known to only read, is refused in every mode — `cp x ~/.ssh/authorized_keys` in auto mode
  was allowed.
- **A line over `commands.max_bytes` (32 KiB) is not analysed and is asked about in every
  mode** (`rules.md` §5.6): the floor's patterns are quadratic on hostile input.
- **`force-push-main` reads a push by its refspecs** (`hardline.json`: `check: git_push`, no
  pattern). No longer refused: a forced push to `feature/main-menu`. Now refused: `:main`,
  `--delete main`, `-d`, a forced `--all`/`--mirror`, and a forced push naming no branch when
  the current branch is known to be main or master. `conformance/hardline.json` has `branch`.
- **A search does not read what `read` would ask about** (`filesystem.md`): `grep` returns no
  line of a file whose `read` is not allowed at that moment, and names the files left out;
  `glob` and `list` are names, not content, and unchanged. **Both implementations.**
- **A custom command's `` !`…` `` is a `bash` call of the session** (`permission/rules.md` §6;
  the CLI's alone): judged in the session's mode, run only on `allow`, the arguments positional.
- **The device's limits are judged on every request of an open session** (`acp.md`, *The
  device's limits*, *Which sessions a client may reach*; new area `conformance/limits.json`):
  a session that no longer fits is refused and stopped, one that fits is lowered to `max_mode`,
  an open terminal is closed; `cancel`, `status` and `delete` are always answered. Sessions the
  client was never shown and that lie outside the roots are out of reach of `sessions/list`,
  `session/status` and `session/title`. The device's alone; the server sees refusals it did not
  see before, and `_lembas/terminal/exit` may carry `code: null` with a `reason`.
- **The settings tool is the person's alone** (`permission/rules.md` §1, `defaults.json`
  `user_only`; `conformance/rules.json`): for a call of a user-only permission only the
  `default` and `user` layers are read. A project's key that matches it — `settings`, `sett*`,
  `*` — and a rule made in the session are not read for it. **Both implementations**: before,
  a trusted project's `sett*: {"session *": allow}` opened it.
- **Files that run code: both names of the project's directory** (`loop.json`
  `files.runs_code.project_dirs`, was `project_dir`; `acp.md`, *Files that run code*;
  `conformance/device_files.json`): `.lembas` as well as `.agent`. With
  `remote.files_that_run_code` off, `_lembas/fs/*` wrote `.lembas/config.yaml` and its commands.
  The CLI's edit mode reads the same list (one definition). **Both implementations; the key was
  renamed**, so a reader of `project_dir` must read `project_dirs`.
- **"Always" makes what the card asked about** (`permission/rules.md` §3; `conformance/rules.json`
  `call`): a call asked about because it reaches outside the project is remembered with an
  `external_directory` rule for each such path as well, for the session only and never saved to
  a project. **Both implementations**: before, "always" on a file outside the project left the
  next identical call asked.
- **Device files open regular files only** (`acp.md`, `_lembas/fs/read`): a named pipe, a device
  or a socket is refused `not_a_file` without being opened — opening a pipe waited for a writer
  and stopped the service. **Both implementations** (the server's file manager reads its own
  files the same way).
- **A terminal context is removed only once it reads as one, and never from the CLI's own
  directories** (`acp.md`, *Terminal context*; `loop.json` `terminal.context.refusals.own`,
  the other refusals now say the file is left where it is; `conformance/terminal.json` `kind:
  file` takes `own`). **A context with no command and no screen is valid**, nothing attached
  (`texts.chip_empty`; `refusals.empty` is gone). **`lembas terminal` starts with a refused
  context** and says so. The CLI's alone.
- **Shell lines that look as if they hold a secret: one table** (`loop.json` `terminal.secrets`,
  replacing `terminal.complete.history_secret`; `acp.md`; `conformance/terminal.json` `kind:
  secret`, with a list of ordinary commands that must not match). `lembas complete --shell`
  sends no such typed line (status 0, nothing printed, `texts.secret` on standard error); a
  terminal context's block with such a command reaches the model as `placeholder`, its output
  left out. Wider than before: assignments and `set`/`setenv` of a key-, token-, secret-,
  password- or credential-named variable, client passwords (`-p…`, `--password`, `--token`,
  `--api-key`, `--secret`, `-u user:pass`), `Authorization`/`Bearer`/`Basic`, `user:pass@` in an
  address, known key beginnings, long random words. The CLI's alone; the table is data for the
  terminal too.
- **A status record that came by user var is never sole evidence** (`acp.md`, *The user var
  route*; `loop.json` `terminal.run.texts.unverified`; `conformance/terminal.json` `prompt`,
  `answer`): an end it alone reports is said as the remote shell's word, its exit status not
  given as known; it never makes a prompt free for placing or typing (the pane is read). The
  CLI's alone.
- **Approvals bind to what was shown** (`acp.md`, `lembas_ask`; `loop.json`
  `terminal.surface.ask_id`, `texts.wrong_id`; capability **`terminal_ask_id`**;
  `conformance/terminal.json` `kind: ask_id`): `lembas_ask` is `approval#12 yn …` (the id 1–9
  digits), `/approve 12`, `/always 12`, `/deny 12` decide only for the id they name; `/answer
  <n>` as before (`/answer <id> <n>` bound too); no id, as before. A `lembas_ask` cut to fit ends
  in `…`. The CLI's alone.
- **One answer to "inside a directory"** (`conformance/paths.json`, `op: within`): by whole names;
  a child named `..cache` is a child.
- Conformance: every case of `conformance/terminal.json` is in the new names; cases of `env`,
  `status`, `status_dir` and `prompt` in the old ones; `errors.json` for the product `term`.

## 3.14.0

**Terminal contract 3**, written first for the round after the terminal was used for a day. The
CLI's alone — offered: terminal client only. Contracts 1 and 2 keep working.

- **Manual mode places the command; the person runs it** (`acp.md`, *A command placed at the
  prompt*; `loop.json` `terminal.place`; `permission/rules.md` §4 step 4): in the display's
  manual mode `terminal_run` types the command at the person's prompt **without Enter** and
  opens no approval card. Their Enter is the approval, editing is their right, Ctrl+C the
  refusal. Only at an empty prompt (the status record, the terminal's input mark, the pane's
  last line); one at a time. The call waits `place.wait_seconds` and answers *ran* (exit status,
  and the line as it was run when the person changed it), *dismissed*, *left*, or — without a
  status record — *unknown*. `lembas_ask` gains the kind `placed`; a status record gains `ran`.
  The hardline and written denies refuse before anything is typed. Auto mode is unchanged.
- **The terminal's settings** (`acp.md`, *The terminal's settings*; `loop.json`
  `terminal.settings`): one store on the machine, `terminal.json` in the configuration
  directory, version 2 — a `global` level and one entry per working directory, the nearest
  ancestor's entry overriding global key by key. `lembas terminal settings`, `settings set`,
  `settings forget`; `terminal models` reads and writes its global level. The display starts on
  the effective model and mode; `lembas complete --shell` uses the effective autocomplete model
  and answers nothing where `ai` or `autocomplete` was set to false.
- **`lembas complete --shell`**: `--cwd` may be left out; `--debug` (or
  `LEMBAS_COMPLETE_DEBUG=1`) says each decision on standard error; the timeouts a terminal is
  told to ask with (`complete.timeout_ms_recommended`, `timeout_ms_warm`).
- `lembas --version --json`: `terminal_contract: 3`, capabilities `terminal_settings` and
  `terminal_placed`. Conformance: `conformance/terminal.json`, kinds `placed`, `prompt`,
  `settings`, `migrate`, `set`, `gate`, and `permission` cases with `placed`.

## 3.13.0

Written first, for the round in which the terminal became "LLeMbas in a terminal" rather than a
terminal that launches the CLI: **terminal contract 2**. The CLI is the engine behind the
terminal; what the person sees of it is a display-only surface, and what the agent does in a
shell happens in the person's own pane. Contract 1 keeps working, unchanged, for a terminal
written for it; the split-pane TUI it used is superseded. All of it is the CLI's alone —
**offered: terminal client only**: a server offers none of it.

- **The terminal's display** (`acp.md`, *The terminal's display*; `loop.json`
  `terminal.surface`): `lembas terminal --window <id> [--pane <n>]` — a header line, the
  conversation, one row per tool call, cards; no prompt box. Input is what the terminal writes
  to its pane: a bracketed paste and a carriage return is a question, `/name` at the start of a
  line is a command, `y` `a` `n` and `1`…`9` answer what is asked, everything else is ignored.
  Two more user vars: `lembas_surface`, `lembas_ask`.
- **The terminal profile** (`terminal.profile`): `terminal_run`, `terminal_read`, the web, skills
  to read, memory, questions, the plan, and reading what is kept — and no other tool: no `bash`,
  no file tool, no subagent, no MCP tool. Its system text is `prompts/system/terminal.md`, its
  mode texts `prompts/modes/terminal_manual.md` and `terminal_auto.md`. **Two modes, manual and
  auto**; edit and plan are refused in words (`permission/modes.json` `surface`).
- **A typed command is waited for** (`terminal.status`, `terminal.run`): the shell integration
  writes a status record per pane at every prompt — a file, or a user var the terminal writes
  to that file for a pane on another machine — and `terminal_run` answers the exit status and
  the end of the pane's text, "still running", "waiting for the person", or, without a record,
  "typed" as before. **Never typed at a password prompt.** `terminal_run` gains `at_prompt`,
  `terminal_read` gains `wait`.
- **Context that continues** (`context.md` §12, *What is new*): context files of version 2
  (`seq` per command block, `host`); in the display's session only what the model has not been
  given is added, a command the agent typed is named without its output, and what was given is
  kept with the session. Both versions are read everywhere.
- **One conversation per terminal window**, resumed by the window's id; one display per window.
- **The terminal's two models** (`terminal.models`): its chat model and its autocomplete model,
  each a quick switch, then the person's choice for the terminal (kept on this machine), then
  the account's default. `lembas terminal models [--json]`, `… models set`, and `--model` of
  `lembas complete --shell`.
- `lembas --version --json`: `terminal_contract: 2`, and the capabilities `terminal_surface`,
  `terminal_await`, `terminal_context_2`, `terminal_models`.
- **LLeMbas**: nothing to implement. Open for a later version of both: the terminal's two model
  settings kept in the account, per product, as an editor's are.

## 3.12.0

Written first, for the terminal round: a terminal emulator with LLeMbas built in as the client of
the CLI. It speaks no ACP — its own layer cannot hold a connection — so the contract is the
environment, user vars, a context file and the terminal's own command-line program. Two tools,
one requirement, one permission rule, one block in a message; the hardline, the modes and every
other tool are as they were, and **without `LLEMBAS_TTY` the CLI behaves as before, byte for
byte**. All of it is the CLI's alone: a server offers none of it.

- **A terminal as the client** (`acp.md`, section of that name; `loop.json` `terminal`;
  `conformance/terminal.json`).
  - **Recognising it**: `LLEMBAS_TTY`, `LLEMBAS_TTY_PANE`, `LLEMBAS_TTY_EXECUTABLE` in every
    pane's environment. `lembas --version --json` says `terminal_contract: 1` and the
    capabilities `terminal_state`, `terminal_context`, `terminal_tools`, `complete_shell`.
  - **Session state as user vars** (`OSC 1337 ; SetUserVar`): `lembas_session`, `lembas_title`,
    `lembas_model`, `lembas_mode`, `lembas_effort`, `lembas_state` (`idle`, `waiting`,
    `thinking`, `tools`, `writing`, `asking`), `lembas_context`, `lembas_tokens`,
    `lembas_spend` — each one plain line of at most 200 bytes, written by the TUI on start and
    on change, emptied on the way out.
  - **Terminal context**: `lembas --terminal-context <file>` and `/terminal-context <file>` —
    a JSON file (version 1: pane, cwd, shell, command blocks, screen) the terminal wrote in a
    runtime, temporary, state or data directory of the person's; read once, removed, checked,
    and attached to the person's next message as one `<terminal>` block (`context.md` §12). The
    transcript shows a chip, not the content.
  - **`terminal_run` and `terminal_read`** (`tools/`; new requirement **`terminal`**;
    `offered: main`): type a command into the pane the person showed, and read that pane — by
    running the terminal's program with an argument list, never through a shell. Offered: terminal
    client only.
  - **`lembas complete --shell`**: the rest of a shell command line, from the account's
    autocomplete model through `POST /v1/lembas/complete`; only the suggestion on standard
    output, never executed.
- **A command typed into the person's terminal** (`permission/rules.md` §4;
  `permission/modes.json` `typed`): `terminal_run` is its own permission, judged as `bash` would
  judge the line — what `bash` would refuse is refused — and beyond that asked every time in
  manual, edit and plan mode, once and never always; in auto mode it follows `bash`.
  `permission/defaults.json` allows `terminal_read`. `loop.json` `team.work.execute` gains
  `terminal_run` (a manager does not type into the person's terminal either).
- **LLeMbas**: nothing to implement. The server vendors the spec as written and offers neither
  tool (`scope: cli`); `conformance/terminal.json` is the CLI's area.

## 3.11.0

Written first, for the editor round: an editor (a Neovim plugin, a VS Code extension, a desktop
workspace) as the client of `lembas serve --stdio`, the files of a linked computer in a client's
file manager, and files that are not text shown in a chat. Three capabilities, one prompt text,
one tool's description; no new tool, and nothing about permissions or the hardline changes.

- **An editor as the client** (`acp.md`, section of that name; capability `editor`;
  `conformance/editor.json`, 51 cases; `loop.json` `editor`). A client says
  `clientCapabilities._meta.lembas.editor: true`.
  - **`_lembas/complete`** — autocomplete: `prefix` and `suffix` in, the insertion out, through
    the server's new `POST /v1/lembas/complete`. No session and nothing read per request; a newer
    request cancels the older one, which is answered `{ text: "", cancelled: true }`;
    `_lembas/complete/cancel` by the client's own `id`.
  - **`_lembas/edit`** — rewrite a selection: one model request with no tools
    (`prompts/tasks/rewrite.md`), streamed as `_lembas/edit/delta`, only the replacement text
    back; `_lembas/edit/cancel`. Nothing is written: the client shows a diff.
  - **Editor context in a prompt** — `_meta.lembas.editor` on `session/prompt` (the file in
    front, the cursor, the selection, diagnostics, open files) becomes one `<editor>` block in
    the user message.
  - **Unsaved text** — where the client offers ACP's `fs/read_text_file` and
    `fs/write_text_file` (on `serve --stdio`), the file tools read the client's buffers and write
    through them; text read from the editor is never replaced from the disk.
  - **Edits as diffs** — to such a client an approval card for an edit carries ACP `diff` items
    (old and new text per file), and every finished edit's update carries them too.
  - **`_lembas/models`** and **`_lembas/editor/settings`** — the models for a picker, and the
    person's two model settings (autocomplete; main) kept in their account
    (`GET`/`PUT /v1/lembas/editor`).
- **Device files** (`acp.md`, section of that name; capability `fs`, on the link only;
  `conformance/device_files.json`, 57 cases; `loop.json` `files`): `_lembas/fs/list`, `stat`,
  `read`, `write`, `mkdir`, `move`, `copy`, `delete`, `search` — the person's own hands on the
  files inside `remote.roots`. Symlinks followed before a path is judged; never the CLI's own
  files or a protected path; read-only where the device allows plan mode only; a write checked
  against the hash the client last saw (`base`), large files in parts; a delete goes to the
  system's trash or is refused until the client says `permanent`. Changes run one at a time and
  a path is judged again after every wait, so a link moved in meanwhile is refused. **Files that
  run code** — git's own directory, a project's agent configuration, the user's start-up files
  (`files.runs_code`) — are read, and changed from here only where the device's
  `remote.files_that_run_code` is on (off by default; said in `limits.files_that_run_code`).
- **Files that are not text, shown in the chat** (`_lembas/show`; capability `media`;
  `conformance/show.json`, 18 cases; `tools/show.json`'s description). To a client that said
  `media: true` the `show` tool hands over a picture, a sound, a video, a PDF or a 3D model —
  whatever the session's model can read itself — by a handle the client fetches with
  `_lembas/show/read` while the request is open; a table, an SVG and a notebook are named as
  such. The `kind` sent is a hint from the name; the client decides from the bytes.
- **The HTTP API** gains `POST /v1/lembas/complete` and `GET`/`PUT /v1/lembas/editor`.

## 3.10.0

Written with the CLI's implementation, after a turn the harness started was found to be half a turn
over the link. A new capability and two fields; one prompt text made plainer; no tool.

- **A turn the harness starts is a turn like any other over the link** (`acp.md`, section of that
  name; capability `harness_turns`; `conformance/reattach.json`, 9 cases). A note that wakes an idle
  session — a finished job's, a subagent's or a team's report — already had an id of its own on
  its `task` and `prompt` events. What is new is everything a client asks *about* it:
  `_lembas/session/status` says `busy` and names it (`turnId`, then `lastTurnId`, kept across a
  restart); `_lembas/steer` is accepted while it runs, and a message it ended before taking in
  comes back as **`unsent` on its `task` end event** (it has no prompt's answer to carry it);
  `session/cancel` stops it; a `session/prompt` that arrives meanwhile **waits its turn** and is
  listed in `queued`; compacting and rewinding are refused while it runs; the link is not closed
  under it. **`_lembas/session/history` marks its user turn `machine`**, with its `turnId` and the
  whole note as `text`. Written down as well: the order of such a turn's events, that turns never
  overlap, and what two notes in a row are (one turn with both, or two turns one after the other).
- **The client's side**: the row of such a turn is never sent to the device as a prompt — not on
  seeing it, and not on reattaching when the device no longer knows its id; then what the history
  has for that id is imported. `conformance/reattach.json` is that decision, for a person's turn
  and for the harness's.
- **Clarified, not changed**: on a `machine` turn's `prompt` event, `text` is the line a transcript
  shows (`⏎ ` and the note's first line), not the whole note.
- **`blocks/team_lead.md`**, one bullet more: the main agent does not wait for a report or ask for
  one; a report starts its next turn by itself, and when the reports it needs are in it answers the
  person in that turn, unasked, and never tells the person to ask again. A session keeps the system
  prompt it was started with (`context.md` §10), so only sessions started after the change read it.

Amended before any release carried it, after a review of the CLI's implementation found work that
could be lost around such turns. No capability, field or method is added by these; a client that
follows 3.10.0 as first written follows this.

- **A schedule's run waits for its subagents** (`acp.md`, *Scheduled work* → *The run waits for its
  subagents*; `reports.md` §2). A scheduled turn on a device does not end while a subagent it
  started is still out: the turn stays open (`waiting_for_subagents`), each report reaches the main
  agent in the same turn, and the answer's `text` and `report` come from the last reply. Before,
  the run answered with the reply that ended the main agent's first turn ("the subagents are on
  it") and the real answer came in a turn `report_write` was not offered in. A run is one turn;
  background commands are not waited for; Stop on a scheduled turn stops the run's subagents too,
  and so does any other end of the turn with subagents still out.
- **A session that still has work out** (`acp.md`, section of that name; `conformance/outstanding.json`,
  8 cases): with no turn running, a subagent that works or waits, a report about to wake the main
  agent, or a background command makes a session *not idle* for the device — the link is not
  closed for a change of limits, a service does not start again for an update, and a terminal
  opening the session is refused in words. `status.busy` still means "a turn runs".
- **Stop, said whole** (`session/cancel`; *A turn the harness starts*): it stops the turn and no
  subagent (the scheduled turn apart); a turn stopped while it waited for a model slot is in the
  history like any stopped turn, its note with it; notes a stopped turn had not delivered are kept
  with the session, across a restart.
- **A steer nobody could be handed** (*A turn the harness starts*, Steer): kept with the session,
  across a restart, and taken in at the next turn's first step in every mode — said with `steered`
  and its id — and never also handed back as `unsent`. And the `task` end that carries `unsent`
  comes before the `inbox` event that says the queue is empty.
- **A wake that may not start a turn** (a schedule's session on an interactive-only model): the
  session is idle again and the note is kept for the person's next message.
- **A steered message is given to the model once** (`_lembas/steer`; part of `harness_turns`). A
  prompt's turn that ends with no link up carries its too-late steers to the next turn, as a
  harness turn does — an `unsent` in an answer nobody reads was a message lost. And a
  `session/prompt` whose `turnId` is the `messageId` of a steered message the device still knows
  (taken in, carried, or waiting in the running turn) does not run: it is answered with
  `_meta.lembas.steered` saying which. A client that lost the link can send again safely.
- **`session/cancel` may name its turn** (`_meta.lembas.turnId`; part of `harness_turns`, which no
  release has carried yet; `conformance/cancel.json`, 7 cases). A prompt can now wait behind a
  turn its client did not start, and a cancel that names no turn stops whatever runs: a client
  stopping a reply whose prompt still waited stopped the harness's turn instead, and its own
  prompt ran later with nobody following. With the id: the turn is stopped if it runs; taken out
  of the queue if it waits — its `session/prompt` answered `cancelled`, the running turn left
  alone; nothing if it is neither. Sent as a request, the cancel is answered
  `{ cancelled: "running" | "queued" | "none" }`. Without the id, as before.

## 3.9.0

Written ahead of the implementations; the CLI carries it in the same round. A new capability and
a field, a rule amended, no tool and no text for a model.

- **The model last used in a directory** (`acp.md`, section of that name; capability
  `directory_model`; `conformance/last_model.json`). A new agent session in a directory starts on
  the model last used in exactly that directory — from the terminal, the web, the desktop app or
  a phone — instead of the instance's default. The memory is the device's and stays on it
  (`models.json` in the CLI's state): the server keeps no record. The device writes it when a
  person's turn begins and when the person changes the session's model; never for a subagent, a
  turn the harness started, a command's own model, a one-shot run or a schedule's session. A
  session of the device's own starts by: the model asked for, the project's setting, **the
  directory's model** (while it is served), the global setting, the instance's default.
  `_lembas/directories` carries it — `model` on each `Dir` and on the answered directory — and
  takes `list: false` to describe one directory without listing it. The client's rule: a new
  agent chat on (device, directory) with no model chosen starts on that model when the person
  still has it, else as before; an older device sends no `model`, which reads as *as before*.
- **Schedules have two types, Chat and Agentic** (`acp.md` *Scheduled work on a linked
  computer*): Agentic is a schedule with `runs_on` — one device, one directory, the agent's tools
  there — and Chat one without; no new field. **The run's model** of an Agentic schedule: the
  model the schedule names, else the model last used in its directory on that device (asked of
  the device as the run starts) when the person still has it, else as before. **A scheduled run
  never becomes the directory's model.** A device that is away was already specified (3.5.0: the
  run waits, then is missed); the model is resolved only once it is linked.
- **Permission rules** (`permission/rules.md` §2 rule 2; six cases in `conformance/rules.json`):
  among the narrower rules a later-made candidate gives way to, one that a later rule narrows
  again is set aside. The defaults ask about `*.env.*` and then allow `*.env.example`; after a
  broad `read: allow` both counted and the strictest won, so making the allow *started* asking
  about `.env.example`. Now the example file is read without asking after it as before it.
  LLeMbas: the same change in its rule lookup, if it has the same floor. The same holds for a
  rule **written again** — the same permission and pattern, later: the later one counts (five
  more cases pin it, a project's deny narrowed by its own allow, and the person's own answer
  standing through all of it).
- **Interactive-only models** (`interactive.md`, `models/schema.json` `interactive_only`,
  `loop.json` `interactive`, `conformance/interactive.json`; three more cases in
  `last_model.json`). A model served through a connection its provider sells for a person's own
  turns only says `interactive_only: true`. **Scheduled work never runs on one**: it is not
  offered for a schedule and is refused when named; a run whose model is one fails with the
  sentence, and a device refuses such a scheduled turn itself (`data.reason:
  "interactive_only"`), its subagents included; so does a one-shot `lembas run` with no
  terminal at all. **Background calls go elsewhere**: a title or a compaction for a session on
  such a model is asked of its twin (the same model under another provider), else of a default
  that is not interactive-only, else the title and automatic compaction are skipped and a
  compaction the person asked for is refused in words. What a person starts — their turns, the
  subagents and teams of their session — stays on the model. A model that cannot take a summary
  (its window too small, no tools) is nowhere to go; a rerouted call is counted under the model
  asked, and the client names it. In a schedule's session, what runs with no person's turn — a
  turn a job wakes, a subagent started after the run — is still scheduled work.
- **A schedule's session keeps its model, and is not run in a terminal** (`acp.md` *The run's
  model*, *When the device is away, or refuses*): the device keeps the model with the session,
  so one opened from its store again is on the model it had; and a scheduled prompt for a
  session open in a terminal is refused (`data.reason: "terminal"`, `scheduled.texts.terminal`)
  rather than run there as a person's turn.

## 3.8.1

A text. `prompts/blocks/html-pages.md` (`pages.md` §2) now says which of the two ways of
showing HTML is for what: **something the person asks to see in the answer is a page** — not
an HTML file written and opened with `show`, which is what a model did when nothing said
otherwise, leaving a card to open where the drawing was asked for — and **something that has to
run is not a page**: a page is static, so for a calculator, a game or anything that reacts to a
click the model says a page cannot do it and, where it has `write` and `show`, writes an HTML
file and shows that. Nothing else changes: no tool, rule, field or conformance case; the CLI is
never offered pages, so its behaviour is the same.

## 3.8.0

Written ahead of the implementations; the CLI carries it in the same round.

- **Reports** (`reports.md`, `tools/report_write.json`, `loop.json` `scheduled.notify`). A
  schedule's run no longer answers into a conversation: the model files a report with
  **`report_write`** (title, body, summary, importance) or the run leaves one line in the
  schedule's history. New requirement **`scheduled`**: the tool is offered only in a session a
  schedule opened for its run, and is unavailable in a turn of it that is not the run. **Notify
  when** is `always` (a report every run), `when` (only if the person's condition holds; the
  default) or `never` (the tool is not offered); the instruction for each is a spec text the
  server puts into the run's prompt. A run files at most one report — a second call replaces the
  first; under `always` an answer without a report is filed as one. **`[SILENT]` is retired**:
  told to no model, and a reply that still carries it leaves no report. A run on a linked
  computer carries its report **in the turn's answer** (`acp.md`, capability `reports`,
  `scheduled.notify` in the request, `scheduled.report` in the answer) — no new method.
  Conformance area **`reports`**.
- **HTML pages in answers** (`pages.md`, `prompts/blocks/html-pages.md`, `loop.json` `pages`,
  `models/schema.json` `html_pages`) — experimental, off unless switched on. The reply stays
  Markdown; the model may add a complete, self-contained page in a fence whose info string is
  `html-view` and a title. **A page is static everywhere** — HTML, CSS and inline SVG; no script,
  no event handlers, no `<link>`/`<meta>`/`<base>`, frames, media or forms, no address but
  `#fragment` and an inline `data:image/…`; a client rebuilds it from the allow-list
  (`loop.json` `pages.static`) and shows it in a frame with scripts off, or shows the note.
  Offered only when the instance's switch, the model's flag and the
  chat's switch are all on (a scheduled run: instance and model); never to a subagent, the phone
  assistant or an agent chat. A reader that cannot show a page sees *This answer has a page:
  title*; anything that reads a reply as text sees `[page: title]`. A switch changed mid-chat is
  a session note (`context.note.pages_on`, `pages_off`). **`blocks/prototypes.md`, the context
  field `prototypes` and the capability of that name are gone** (the CLI alone had kept them);
  the conformance area `prototype` is replaced by **`pages`**.
- **Which permission rule decides** (`permission/rules.md`): the last matching rule is the
  candidate, and a candidate made after the written ones — a project's, an "always" answer, one
  set in a menu — gives way to a narrower stricter written rule, to the person's own config, and
  (an "always" answer) to a written deny. So `read: allow` leaves `read *.env: ask` asking,
  whether a menu wrote it or a person typed it. Making a rule: the action already in force is a
  no-op; a rule the person's own config or a written deny takes in whole is refused; the stricter
  rules that still apply are named. Conformance area **`rules`**. `permission/defaults.json`
  allows `report_write`.

## 3.7.0

Written ahead of the implementations; the CLI carries it in the same round (`display.md`,
`loop.json` `display`).

- **One display in every client** (`display.md`). **A tool call has one short title**, made from
  its arguments alone — `questions` and `patch` by what they name, else the first non-blank string
  among `summary`, `command`, `code`, `pattern`, `query`, `url`, `path`, `file_path`, `from`,
  `description`, `name`, `id`, `title`, `key`, `target`, `to`, `action`; first line, 80 characters
  — and it is the same string in the transcript, as `running_tool`'s `what` and as the link's
  `tool_call` title. **This fixes the order `what` is taken in**: before, both implementations
  looked at `path` before `pattern` and `query`, so a `grep` was titled by its directory.
- **Four states** — `running`, `done`, `failed`, `denied` — told apart in every client; a finished
  call shows **how long it took** (`0.4s`, `1m 05s`, `2h 03m`), a denied one never; an edit shows
  **`+added −removed`**, counted from the diff **by its hunks** (a header without `a/` `b/` is
  still a header; a removed line beginning `-- ` is still a line); a command its non-zero
  `exit N`; a search its hits.
- **The blocks** every client distinguishes: `shell`, `edit`, `read`, `search`, `web`, `task`,
  `tool`; `plan` and `hidden` are not drawn.
- **`stopped` and `failed` stay on the finished reply**: the progress text alone (`Stopped: by
  you`, `Stopped: budget`, `Failed: …`) at the end of that reply, in every client, and again
  wherever the reply is shown from what was stored. Nothing else says it twice.
- **The cards**: an approval offers Allow once / Always allow (where the request offers it) /
  Deny / Deny, and say why; a question its options and always "Something else"; a plan Approve
  with the mode to continue in, and Revise (`loop.json` `display.actions`).
- **Numbers in the client's locale format**; durations, ids, exit codes and line numbers never.
  Conformance texts are in the plain format.
- **`python` says why it could not run** (`tools/python.json`): one text used to answer three
  situations. `unavailable` is now only *no page of this chat is open* and says where to open
  it; `texts.no_answer` — a page is open but did not answer; `texts.timeout` — the run passed
  its `{{seconds}}`. Conformance area **`python`** (the server's).
- **The approval card keeps its own title** (`acp.md` `session/request_permission`): the whole
  command, or the tool's name — not the short title — and `_meta.lembas.tool` names the tool.
- Conformance area **`display`** (titles, durations, hunk counts, facts, the end line, drawn
  blocks); `progress` gains the `budget` stop.

## 3.6.0

- **Phone actions** (`phone.md`, `tools/phone_action.json`, `loop.json` `phone`): a chat's model
  may do something on the person's phone when they write from the LLeMbas app on it — an alarm or a
  timer, a calendar event, an SMS or email draft, the dialer, a route (`navigate`, `add_stop`,
  `search_nearby`, `stop_navigation`), an app or an address, media, the torch, a settings panel,
  an automation. The app declares the capability `phone_actions` with each message; the person
  confirms every call on the phone (`confirm: always`); the result is `done`, `declined` or
  `failed` with what the phone said. The server's alone (`scope: llembas`, `sessions: chat`); new
  requirement `phone`, offered once a message came from the phone and kept, answering
  `unavailable` when the message being answered did not. Conformance area **`phone`** (the checks
  and the result texts).

## 3.5.0

Written ahead of both implementations; the server vendors it as written, both carry it in the same
round (`acp.md` *Scheduled work on a linked computer*, `loop.json` `scheduled`).

- **Scheduled turns on a linked computer.** A schedule may run each time as an agent turn on a
  linked device, in a folder of it. The device must allow it: **Accept scheduled work**
  (`remote.scheduled`, off by default; `lembas service scheduled on|off`), said to the server as
  `limits.scheduled` and judged again at every request — off, every scheduled request is refused
  with one fixed text. The server opens an agent session marked `scheduled` (schedule, run, mode,
  approval wait) with the schedule's Min/Max as an agent chat's, and prompts it with the run's own
  text. **The mode** is the schedule's — Manual, Edit or Auto, **Edit when none was chosen**, so never
  wider than Edit unless the person picked Auto; Plan refused — lowered to `remote.max_mode`. The
  answer reports the run: `status` `ok`, `silent` (the `[SILENT]` sentinel on the first or last
  line, the server's rule), `failed` or `cancelled`, and the final reply's `text`. A device that is
  away is waited for like a busy model, then the run is missed; a refusal fails the run.
- **Approvals in a scheduled turn** go to the person through the server (a phone notification with
  the card), carry `scheduled` on `session/request_permission`, and wait the schedule's wait
  (default 30 minutes) instead of `remote.approval_timeout`; then they count as denied and the turn
  goes on. `ask_user` and `plan_submit` have nobody to answer; `show` is not offered.
- **Monitor mode, the device's half**: `_lembas/monitor` runs a schedule's watch command in its
  folder, with a timeout, under the mode's permission rules — **a command the mode would ask about
  is refused** — and answers the output's hash (`sha256:` over the bytes and then the exit status) and a
  short excerpt; the server runs the model only when the hash changed, and records `unchanged`
  otherwise.
- **Schedules over `/api/v2` with the device's token** (scope `link`): the CLI's `/schedule` lists,
  creates from words (compile), pauses, resumes, runs now and reads history. A run may be
  `unchanged`, may wait for the `device`; a schedule may say `runs_on` and `watch`.
- **`team_add` under a sub-manager** says where the report goes: `team.texts.added_under` and
  `added_waiting_under` ("Its report goes to <parent> when it finishes").
- Capability `scheduled`. Conformance areas **`scheduled`** (the mode, the wait, the refusals),
  **`silent`** (the sentinel and the stripped text) and **`monitor`** (the hash, and what a watch
  command may run); `team` cases changed for `added_under`.

## 3.4.0

Written ahead of both implementations; the server vendors it as written, both carry it in the same
round (`progress.md`, `subagents.md` §5–§13).

- **Progress** (`progress.md`, `loop.json` `progress`): one fixed set of phases — `queued`,
  `waiting_for_model`, `loading_model`, `reading_prompt`, `thinking`, `writing`, `running_tool`,
  `waiting_for_person`, `waiting_for_subagents`, `compacting`, `retrying`, `stopped`, `failed` —
  each a structured object `{ phase, since, …data }` with fixed fields, an English text that is
  the shared i18n key, and one line every client draws: `text · elapsed`. Sent beside the old
  `status` text in `/api/v2` and over the link (`acp.md` capability `progress`: the `phase` event,
  `progress` in `status`); `status` stays. Area `progress`.
- **Subagents v2** (`subagents.md` §5–§13; supersedes `team.md` where they differ, which says so):
  the **main agent** is the session's, permanent, and **alone adds, assigns, replaces, stops and
  decides** (`offered: main`); a member with `lead: true` is a **sub-manager** that directs those
  placed under it (`team_add`'s `parent`). Every subagent has an id (`s1`…), a name, a position, a
  parent, a task, a mode and a model. Min above 1 opens `min − 1` **slots** from the start of the
  reply. **Permissions are inherited and never widened**: a subagent's mode is its parent's or
  stricter; a narrowed one may get **request options** (`read`, `write`, `execute`) and ask the
  main agent (`team_request` → `team_decide`, a grant that never reaches past the main agent's own
  mode); a call nobody in the tree can allow goes **to the person**. A subagent ends with
  `team_finish`, is stopped, or **runs out of context**: paused, one final turn to save its
  findings and tell its parent, then `out_of_context` and a report; findings and transcripts are
  kept, readable by the parent, the main agent and the person. New tools `team_whoami`,
  `team_finish`, `team_findings`, `team_request`, `team_decide`, `team_assign`, `team_replace`;
  `team_add` gains `parent`, `mode`, `request`; `team_send` takes `parent`; `team_stop` is the main
  agent's. `blocks/team_submanager.md`; `team_lead.md` and `team_member.md` reworded. Over the link,
  capability `tree`: the `team` event, `_lembas/team`, `/transcript` (read-only), `/findings`,
  `/stop`, `subagent` on an approval. **An agent chat's subagents are the device's** (`subagents.md`
  §14, `acp.md` *Subagents in an agent chat*): capability `agents` carries the chat's `{ min, max }`
  down on every turn (and `said`, the person's earlier words, on `session/new`); the tree, progress,
  approvals, findings and transcripts come up. Areas `team` (cases changed where a member used to add or
  stop, and new ones) and `delegation`.

## 3.3.0

Written ahead of both implementations as LLeMbas CLI 02c7282; both carry it in the same round (`subagents.md`).

- **Subagent** is the word everywhere a person or a model reads one — a `task` subagent and a
  team's member alike; *helper* is retired. Tool names and aliases are unchanged. The `team`
  conformance area's step `helper_done` is now **`task_done`**.
- **The model**: a subagent runs on the session's model, unless the person named another one in
  this session's own messages (its served id, its id at its connection or its display name, a whole
  word, without case — never the model's text or a tool's output). `task`'s and `team_add`'s
  `model` is refused otherwise: "Use another model for subagents only when the person names it."
  No setting chooses a subagent's model; an agent definition's own `model` is not used for one.
- **Capacity, the logical restrictions only**: another model on the session's model's one-model
  server is refused ("That model is on the same one-model server as this chat's model; name a
  model on another server."); the session's model as its own subagent needs `parallel ≥ 2` or no
  limit, else "This model serves one request at a time: name another model, on another server,
  for subagents." — and nothing else is picked. A member is refused for these too, and still only
  waits for a full model.
- **The offer**: the `agents {min, max}` setting is shown as **Subagents** (**Min**, **Max**;
  `loop.json` `subagents.setting`) — one range from 1 to the cap with two handles, and a hint that
  the numbers count the session's own agent: 1 is the agent alone, Max 4 the agent and up to three
  subagents — and with it the team tools, when subagents are enabled and at
  least one model could serve: the session's, with the capacity, or any usable model off its
  one-model server. `context.note.team_own` tells the model, and `subagents.setting.own` the
  person, when the session's model cannot serve subagents itself.
- `task`'s and `team_add`'s `model` descriptions, `task`'s description (a line on the model),
  `models/schema.json` capacity texts, `team.md` §2, §4, §8. Conformance area **`subagents`**.

## 3.2.0

Written ahead of both implementations; both carry it in the same round.

- **Effort levels and the thinking switch** (`models/schema.json`). `thinking_switch`: the model's
  server turns thinking off for `chat_template_kwargs.enable_thinking: false`. The level `off`
  exists only then, and sends that and no effort — before, `off` sent nothing, which left the model
  at its server's default effort. A model that takes no efforts has the one level `default`, which
  sends nothing. The levels a chat offers are `off` (with the switch) and the efforts; one level
  shows no control, `[off, X]` a Thinking on/off switch, more a slider. `capacity.parallel`: how
  many requests the model serves at once (`single_session` is `parallel: 1`). Conformance area
  `levels`; `quirks.json` `thinking-default`; in `acp.md` an `effort` is one of these levels.
- **Reasoning goes back during its turn** (`context.md` §8): every assistant message after the last
  message that started a turn carries its reasoning (`reasoning_content`; Anthropic thinking
  blocks); earlier turns carry none. Area `reasoning`.
- **No absolute paths in the prompt** (`context.md` §11): an agent session's environment block names
  the project and says paths are relative to its root (`loop.json` `context.env`); relative paths
  resolve against the project root, absolute ones are still taken. Area `paths`.
- **Teams** (`team.md`): `team_add`, `team_send`, `team_read`, `team_stop` (shared, both,
  `requires: team`); the chat setting `agents {min, max}`; the room and its marks; reports to the
  manager; the size across the tree, `task` helpers included; a manager's work tools refused with a
  fixed text while the tool list stays the same; members waiting for a slot past the model's
  capacity; `blocks/team_lead.md` and `blocks/team_member.md`; size notes in `context.note`. Area
  `team`.

## 3.1.0

Written ahead of both implementations as `3.1.0-draft`, and `3.1.0` once both carried it (LLeMbas CLI 8e06590, LLeMbas 48e905f). **The prefix stays still** (`context.md` §10). Found on 2026-11-05 by measuring a local model's
prompt cache: a harness that rebuilds its system prompt for every request re-reads the whole session
whenever any part of it changes — the date at midnight, a permission mode, a memory, the plan. So:
the system prompt is made once per session and resent byte for byte; no clock is in it; what
changes during a session comes as a `<session-note>` on the next user message (`loop.json`
`context.note`); the tool list is fixed for the session (`requires` that can come and go no longer
remove a tool — `plan_submit` gains `requires: plan` and an `unavailable` text); compaction asks
for its summary as the next turn of the same conversation instead of a separate request with a
pasted transcript (§7); every request records its cached input tokens.

## 3.0.0

Written ahead of both implementations as `3.0.0-draft`, and `3.0.0` once both carried it (LLeMbas
CLI 2.0.0-beta.1, LLeMbas 2.0.0-beta.1). **Two worlds, one harness**: a chat works in the server's file
system, an agent session on its device's disk, and neither sees the other's files; what is shared is
this design.

- **`sessions`, `requires`, `unavailable`, `confirm`** — new fields on a tool (Vocabulary). Every
  tool says its `sessions`.
- **New tools.** `mkdir`, `mv`, `rm` (to the trash) and `search` (meaning and words over the files
  this session can see, filtered by its view after scoring) — LLeMbas, chat. `show` (a file in the
  user's viewer: Markdown, code, text, HTML in a sandboxed frame) — shared, `requires: display`: a
  chat in the web UI, an agent session through the link to the web UI or Desktop (`acp.md`
  `_lembas/show`), never a bare terminal. `python` (Pyodide in the user's browser) — LLeMbas, chat,
  `requires: page`; with no page it answers *Python cannot run now: no open browser page is attached
  to this chat.* The forge verbs `commit`, `branch`, `pr`, `merge`, `tag`, `release` — LLeMbas,
  chat, `requires: forge`; `merge`, `tag` and `release` `confirm: always`. `recall` — shared, both
  (`context.md`). An agent session keeps git through `bash`, as before.
- **The file tools are shared.** `read`, `write`, `edit`, `glob`, `grep` and `list` are `shared` and
  offered in both: on the device's disk, and over the server's tree in a chat. `multiedit`,
  `apply_patch` and `bash` stay the agent's. A chat's listing marks a mount and a read-only entry
  (`filesystem.md`, told to the model in `blocks/workspace.md`). `skills_list`, `skill_view` and `skill_manage` work over skill files on both
  sides; `memory` is the same tool on both, and its records are the server's for both
  (`filesystem.md`, *Memory*; `acp.md`, *The HTTP API*). `session_search` is shared.
- **Removed from chat** (LLeMbas): `knowledge_search`, `knowledge_get`, `notes_search`,
  `note_view`, `note_manage` — now `cli` and `agent` only: the CLI keeps its local library — and
  LLeMbas's own `report_*`, `scratch_write`, the prototype tools and the canvas, which were never
  in the spec. Notes, reports and knowledge become files; prototypes become `show`.
  `blocks/library.md` and `blocks/prototypes.md` are the CLI's alone.
- **`filesystem.md`** — the file system as a contract: paths, the kinds `dir`, `file`, `mount`, the
  levels `none`, `ro`, `stage`, `commit`, grants and floors, the exact error texts, and the rule
  that a granted path under one that is not is reached only by its full path, its ancestor denied
  for reading and writing and never listed. Paths absolute in every answer but a result's bracket;
  one `No such file or directory` for every tool, the `write`/`edit` refusals' texts, the `list`
  tree; where skills are found and in what order, and the name rule
  (`^[a-z0-9][a-z0-9-]{0,63}$`). Search results and **indexing by tokens** (at most 480
  tokens a piece, 64 repeated; a piece the embedder refuses is split, never dropped).
  **Instruction files stack** from the boundary down to the start directory, outermost first, one
  per directory (`AGENTS.md`, else `CLAUDE.md`), none from a directory the session cannot read —
  the CLI took only the nearest one before. `blocks/workspace.md` (LLeMbas) tells a chat's model its
  view.
- **`context.md`** — context hygiene, insert-time only, nothing sent ever rewritten: every result
  has an id (`#0001`: its number in the session, in hex, at least 4 digits); a read carries its
  lines and content hash, under the path as the call gave it; an unchanged re-read, or a range
  inside an earlier unchanged read, is a stub — naming only a result in the request being built; output over 400 lines or 40,000 characters keeps its
  head and tail with `[N lines elided, full output #id]`; `recall` shows any stored result; edits
  answer with their diff; the same listing or search with the same result is a stub; compaction
  adds a table of the reads it covers (those since the previous compaction, in turns still in the
  history) and empties the dedupe table; earlier reasoning is left to the chat
  template. `loop.json` `context` holds the texts and numbers, `blocks/context.md` tells the model.
- **`acp.md`**: **link protocol 3** — LLeMbas 2.0 and LLeMbas CLI 2.0 speak it alone, and a 1.x peer
  and a 2.0 one refuse each other, each saying what to update (discovery's `protocol` is raised to 3
  on purpose); the served id is the device's ref for a model (one server, no connection prefix);
  `session/new`'s result carries `instance`; a session the client opened runs on the
  chat's model and no other — refused rather than answered on the device's own, so the "answered on
  its own model" notice is gone; capability `show` with `_lembas/show`; memory through the
  instance; a 3.0.0 instance sends neither `library` nor `prototypes`. `GET /v1/usage` counts
  and prices without credits: the month's cost per currency (`month.cost_by_currency`), never
  summed across currencies; the credit fields are null. The device asks for the `memory` scope.
- **Permissions**: default rules for the new tools (`search`, `recall`, `show`, `python` allowed;
  the forge verbs asked); `modes.json` `confirm`.
- **Conformance**: `fs_access`, `instructions`, `context`, `chunk_tokens` — new, their answers
  written from a reference model of the rules, not recorded from either implementation (neither has
  them yet). `chunk` stays, noted as the character rule.

## 2.0.0

Background work is one thing in both projects: a **job**, owned by a session, is a command run in
the background (bash `background: true`, or one still running when its `timeout` passed — it is no
longer killed) or a subagent run in the background (task `background: true`, new). One id sequence
per session; `job_list`, `job_output`, `job_stop` (renamed from `bash_list`, `bash_output`,
`bash_kill` — the CLI's former names, read for one minor) now cover both kinds and are shared;
`job_send` (new, shared) messages a running subagent or starts a finished one again with its
context; `report` (new, shared, `offered: subagent`) lets a subagent message the main agent before
its final reply. A job that ends wakes the session that owns it with a marked message
(`loop.json` `jobs.marks`, `conformance/jobs.json`): at the next step while a prompt runs, else as
a turn of its own marked `machine`. The subagent's preamble and the two built-in agents' texts are
prompt texts now (`blocks/subagent.md`, `agents/*.md`). `acp.md`: capability `jobs` — the `job` and
`job_note` events, `_lembas/jobs`, `_lembas/job/output|stop|send|transcript`, `jobs` in `status`,
`job` on an approval, `machine` on a `prompt`. The capacity rule counts the subagents already
running.

## 1.2.0

The library's tools fit both projects: `memory`, `notes_search`, `note_view`, `note_manage`,
`skills_list`, `skill_view` and `skill_manage` say the CLI's facts (files, projects, supporting files,
sessions) through `variables`, so LLeMbas sends the same tools with its own facts; filled with the
CLI's values, every description is word for word what 1.1.0 said. Tool descriptions are filled by
the prompt texts' rules, including the descriptions inside the parameters. A tool's `narrow` says
what a project offers of its parameters where it offers less (LLeMbas: one memory target, no note
scope, no skill categories, supporting files or project skills). Note and knowledge-document ids are
strings on both sides. Three conformance areas: `fill`, `narrow`, `memory` (one change or a batch,
applied together, against the size limit).

## 1.1.0

Planning as one shared structure: `plan_write` and `plan_update` (new, shared, in every mode) and
`plan_submit` now shared; `todo` folded into `plan_write` as a former name. The shared system text
(`system/default.md`) is now one text for both projects, with variables for what differs;
`modes/*.md` shared; `blocks/prototypes.md` and `blocks/library.md` new and shared. `acp.md`: the
client hands the device what only it knows (`context`, `library`, `prototypes`), the plan travels
as a structure (`plan_state`), the device scopes library calls to the chat (`_meta.lembas.scope`),
and a client may rewind a session (`rewind`). `loop.json` says its numbers as numbers. Four
conformance areas: `plan`, `prototype`, `library_scope`, `toolcall_index`.

## 1.0.1

`acp.md`: a device links even with remote work off or no roots, saying `limits.roots: []` and
refusing every session, directory and terminal; and one whose limits change dials the link again so
the client hears the new ones. No change for a client: it already takes empty roots and a link that
drops and comes back.

## 1.0.0

The spec as described here: the shared tools with their scopes, risk classes, call blocks and
aliases; the prompt texts and the six personality presets; the permission floor, arity table,
default rules and the four modes; model metadata; the loop; the quirks of real servers; the
conformance cases; and `acp.md`, the link between the two projects (`_lembas` protocol 2, every
feature beyond protocol 1 gated on its capability string).

## Variables in a description, and in a prompt text

A description may hold `{{name}}` where the two projects differ in a fact, not in design — a
timeout's default, whether commands may run in the background, which subagents exist, where a
skill's supporting files are. The tool's `variables` says what each one means; each project fills
them before sending the description — and the `description` of every parameter, which may hold
them too — and none may reach a model unfilled.

A prompt text may hold them too, declared in `prompts/index.json` under its entry. The same rules
for both, and one more: **a line that is nothing but a bullet and a variable (`- {{name}}`)
disappears when the variable is empty**, so one text serves a project that has the fact and one that
does not (`conformance/fill.json`).

## Offering less of a shared tool

A project that does not have part of a shared tool says so in the tool's `narrow.<project>` rather
than in a different tool: `drop` leaves out optional properties, `enum` keeps some of a property's
values (`a.b` is b inside a; `a[].b` is b inside the items of the array a). It offers a subset and
nothing else — never a property the spec does not have, never another type — so a call valid for the
narrower tool is valid for the whole one (`conformance/narrow.json`). The description says the
narrower tool's facts through its `variables`.

## Changing it

1. Change the spec first, and bump `VERSION`: **patch** for a text or a new conformance case,
   **minor** for a new tool, rule or field, **major** for a rename or a removed tool — removed
   from either project. A spec written ahead of its implementations carries a pre-release suffix
   (`3.0.0-draft`) until both have it. A tool folded
   into another, its name kept as an alias that still runs, is minor: nothing stored or trained
   breaks.
2. A fix comes with a **conformance case** that fails without it. In LLeMbas CLI,
   `bun run harness record` fills in the expected result of a new case from the implementation,
   and `bun run harness record --all` shows every case whose result would change.
3. Implement it in both projects — in the same session, or with an open item recorded against the
   other. A bug found in one is searched for in the other.
4. Nothing here names a host, a path on a server or anybody's setup: both projects are public.

Licence: MIT, as LLeMbas CLI. Files that came from elsewhere say so in their `source` field
(Hermes Agent's hardline patterns, OpenCode's arity table) or in an HTML comment (prompt texts).
