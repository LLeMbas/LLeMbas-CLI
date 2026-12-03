# Permission rules: which one decides

Spec 3.8.0; §2 rule 2 amended in 3.9.0. The rules are data (`defaults.json`, the person's own config, a project's, and those
made while a session runs); the modes say what happens to a call no rule settles (`modes.json`);
the hardline is under all of it (`hardline.json`). This says **which rule decides a call when
several match** — in both implementations, for a rule a person typed into a file exactly as for
one a menu wrote. Cases: `conformance/rules.json`.

## 1. A rule, and where it was made

A rule is `{ permission, pattern, action }`: the permission key (a tool's access; `*` is every
key), a pattern over what the call asks for (a command line, a path, an address; `*` is
anything), and `allow`, `ask` or `deny`. Every rule has a **layer**, by where it was made:

| Layer | Is | Read |
|---|---|---|
| `default` | the rules every session starts from (`defaults.json`) | first |
| `user` | the person's own configuration — theirs alone, on their machine or their account | then |
| `project` | a project's configuration (a trusted project's `.agent/config.yaml`; the server: none) | then |
| `made` | made during the session: an **"always" answer** to an approval card, or a rule **set in a menu** | last |

Within a layer, rules are read in the order they are written.

**User-only permissions** (spec 3.15.0; `defaults.json` `user_only`: `settings`). For a call of
one of these, only the `default` and `user` layers are read. A `project` or `made` rule is not
read for it by any key — its name, a pattern that matches its name (`sett*`), or `*`. A loader
that drops such a key from a project's file says so; the rule holds without the loader.

## 2. The rule that decides

For a call's permission and what it asks for, among the rules that match both:

1. **The last one read is the candidate** — later layers after earlier ones, later lines after
   earlier ones.

A candidate from the `project` or `made` layer then gives way to whichever of these is stricter
than it (`deny` over `ask` over `allow`) — the strictest of them decides:

2. **A narrower rule.** A rule is *narrower* than another when everything its permission and
   pattern take in, the other's take in too, and they are not the same (`read *.env` under
   `read *`; `read *` under `* *`). Any matching rule of the `default`, `user` or `project` layer
   that is narrower than the candidate counts. So `read: allow` in a project leaves
   `read *.env: ask` asking, and `bash: allow` leaves `bash "git push *": ask`: a later, broader
   rule changes what a broader rule decided, never what somebody wrote for the narrower case. To
   allow the narrow thing, name it.

   **A narrower rule that a later one narrows again does not count** (spec 3.9.0): among those
   rules, one is set aside when a rule read after it also matches the call and is narrower than
   it, **or has the same permission and pattern** (the same rule, written again) — that later
   rule is what was written for the case. The defaults say `read *.env.*: ask`
   and then `read *.env.example: allow`; under a candidate `read *` only the second counts for
   `.env.example`, so an example file is read without asking after a broad allow exactly as
   before it. (Before 3.9.0 both counted and the strictest won: making `read: allow` *started*
   asking about `.env.example`.) Order still matters as it does in a file: a narrower rule read
   *before* the rule it narrows sets nothing aside. So `read *.env: ask` in the defaults,
   written again as `read *.env: allow` by a project, is allowed under a later broad allow
   exactly as it is without one; and a project's `bash "rm *": deny` followed by its own
   `bash "rm -i *": allow` leaves `rm -i` allowed. The person's own answer (rule 3) is untouched
   by any of this: what the `user` layer says of the call still stands against a project's or a
   made rule, of any breadth.
3. **The person's own answer.** What the `user` layer alone says of the call — its last matching
   rule, of any breadth. A project, an "always" answer and a menu cannot loosen what the person's
   own configuration says.
4. **A written deny, for an "always" answer.** When the candidate was made by an "always" answer:
   the last matching rule of the `default`, `user` or `project` layer, if it denies.

A candidate from the `default` or `user` layer decides as it is: the person's own file is read
last-match-wins, as it always was. Where no rule matches, the call is asked about or allowed by
its class and the mode.

Several patterns in one call (a command line of several commands, several paths) are each
decided this way, and the strictest answer is the call's.

## 3. Making a rule

When a person makes a rule — an "always" answer, or one set in a menu:

- **Choosing the action already in force changes nothing**: no rule is added and nothing is
  written. (The action in force is what §2 gives for the new rule's own permission and pattern.)
- **A rule that could never take effect is refused**, naming the rule in its way: a `user` rule,
  or a written `deny` of any layer, that is stricter and takes in *all* of the new rule (the new
  rule is the same as it, or narrower). It is changed where it was written.
- Otherwise the rule is **made**: in force at once, and — where the implementation saves it (a
  trusted project's configuration) — saved as a `project` rule. Because §2 treats `made` and
  `project` alike, the session it was made in and the next start from the saved file decide
  every call the same way.
- **An "always" answer makes what the card asked about** (spec 3.15.0). A call asked about
  because it reaches outside the project (`external_directory`) is remembered with an
  `external_directory` rule for each such path besides the rule for the call's own permission —
  the latter alone left the next identical call asked. That path rule is made for the session
  and never saved to a project's file: a machine's paths are not the project's. Where the card
  offers no "always", none is made.
- The person is told what it did: where it holds, whether it was saved, and **which stricter
  rules still apply** — every rule of the `default`, `user` or `project` layer that is narrower
  than the new rule and stricter than it. (A rule set aside for every call it could decide is
  still listed: the list is of rules, not of calls.)

## 4. A command typed into the person's terminal (spec 3.12.0)

`terminal_run` (`acp.md`, *A terminal as the client*; the CLI's alone) types a command into the
person's own terminal pane. It is not `bash` — it has its own permission, `terminal_run` — but
no line may get into the person's shell that `bash` would have been refused. So, in order
(`conformance/terminal.json`, `kind: permission`):

1. **The line is judged as a `bash` call of that line** in the session's mode — the hardline,
   the rules for `bash` by §2 (a written deny, also by the line's plain spellings), the files the
   line names against the `read` rules and the protected paths, what lies outside the project,
   and plan mode's refusal — with the pane's working directory where `bash` has its own. **A
   deny there is this call's deny**, with the same reason.
2. **A rule for `terminal_run` that denies the line denies it** — matched as a `bash` rule is,
   per command of the line and by the plain spellings. Nothing else is read from rules written
   for `terminal_run`: an `allow` there allows nothing.
3. **In auto mode the answer is `bash`'s** from step 1: allow.
4. **In the terminal's display, in manual mode, it is placed** (spec 3.14.0; `acp.md`, *A command
   placed at the prompt*): the answer is *allow* — **to be typed at the person's prompt without
   Enter, nothing more**. No card is opened and no answer is kept: the person's own Enter runs
   the line, and that is the approval; they may change it first; Ctrl+C refuses it. Steps 1 and
   2 have already refused what must never be handed to them ready to run.
5. **Elsewhere — the CLI's own TUI, `lembas run` — in manual, edit and plan mode it is asked — every time.** Not by a rule: an `allow` for the
   line under `bash` (`git status *` in the defaults) does not lift it, no "always" is offered
   (the card offers once), and no answer is kept. Step 1 has already refused in plan mode what
   plan mode refuses to `bash`; what it would have let `bash` run is asked here.

`terminal_read` is an ordinary permission of class `read`, allowed by the defaults.


**In the terminal's display** (spec 3.13.0; `acp.md`, *The terminal's display*) the modes are
`manual` and `auto` only: a request for `edit` or `plan` is refused in words and the mode stays
(`conformance/terminal.json`, `kind: mode`). The same rule decides `terminal_run` — step 4 is
the display's — and the hardline is the floor. What is new there is before the permission, not
in place of it: **a command is never typed at a password prompt**, and not into a pane where a
command runs unless the call says the pane is at a prompt (`kind: ready`) — both after the
person allowed the call, so an allowed command can still be not typed, in words. A command to
be placed has one check more: **only at an empty prompt** (`kind: prompt`) — nothing is ever
added to what the person typed.

## 5. What a command touches (spec 3.15.0)

A command line is text; what runs is what the shell makes of it. A reader that judged a line by
its spelling let `cat .en{v,}`, `cat ~name/.ssh/key`, `cat $DIR/token`, `wc --files0-from=.env`
and `rg -f.env x` read what `cat .env` is asked about. So the reading is a rule, not a list
(`hardline.json` `commands` holds its data; `conformance/permission.json`):

**The rule: a command is known to be safe only when every word of it is known.** Each word
after the program's name resolves to *a definite path*, *a definite non-path*, or it is
**unresolved** — and a line with an unresolved word is never "allowed by rules": where the
rules would allow it, it is asked about (plan mode, which refuses what it cannot allow, refuses
it; auto mode asks nothing and runs it). The reader fails closed: what it does not model is
unresolved, never ignored.

**1. Words.** The line is split into simple commands (`conformance/split.json`), each into
shell words with their quoting kept: a character is *unquoted*, *double-quoted* (a `$` or a
backquote still expands) or *literal* (single-quoted, or after a backslash — inside double
quotes a backslash makes literal only `$`, a backquote, `"` and `\`). A subshell's own
parentheses are not part of a word. What a `$( … )` or backquote substitution runs, what a
shell's `-c` carries and what `env -S` carries are lines too, read the same way (four deep at
most; deeper is unresolved).

**2. Expansion, as far as it is modelled** — in the shell's order:

| In a word | Read as |
|---|---|
| an unquoted `{a,b}` (a comma at its own depth; nesting allowed) | each alternative, up to `brace_max` words — more is unresolved |
| an unquoted `{x..y}` | unresolved |
| any other brace (`HEAD@{1}`, quoted braces) | text |
| a leading unquoted `~` alone or before `/` | the home directory |
| a leading unquoted `~` before anything else (`~name`, `~+`) | unresolved |
| `$NAME` / `${NAME}`, not literal, `NAME` one of `known_variables` | its value: `HOME` the home directory, `PWD` the directory the command runs in |
| `$NAME` / `${NAME}` of any other name; `$(`, `${…}` of another shape, a backquote, `$?` `$$` `$!` `$@` `$*` `$#` `$-` `$0`–`$9`, not literal | unresolved |
| a `$` followed by anything else (`"foo$"`) | text |
| `*`, `?`, `[` — quoted or not | a glob over what exists, dotfiles included; over `glob_max` names is unresolved; no match is the word itself |

An implementation may expand a variable beyond `known_variables` only when it knows the value
the shell will have for certain; the cases use none.

**3. Which words name a path.** Every word after the program's name is a candidate — a word
that is not really a path resolves inside the working directory, harmlessly — with these
readings:

- **A redirection** whose operator is unquoted: `<file` and `N<file` are read; `>file`,
  `>>file`, `N>file`, `&>file`, `>|file`, `<>file` are **written**, the file glued to the
  operator or the next word. `>&N`, `N>&M`, `>&-` name no file; the word after `<<`/`<<<` is
  data.
- **An option** (a word beginning `-`; `-` and `--` alone name nothing): the text after its
  first `=` is a candidate (`--files0-from=PATH`), and for a short option every tail of it
  that begins after a run of letters and digits from its second character (`-fPATH`, `-rfPATH`:
  the tails `PATH`, `fPATH`…; in `-Lname:src/a.ts` nothing after the `:` begins a tail); a
  short option longer than 256 characters is unresolved. The option's own name is not a path.
- **An operand with `=`** (`if=PATH`): the whole word and the text after the first `=`.
- **A pattern-first program** (`pattern_first`): its first operand is the pattern, not a file —
  unless a `pattern_options` option, or any short option with `e` or `f` in it, gave the
  pattern. The pattern is still a word: an unresolved expansion in it is unresolved.
- The devices `/dev/null`, `zero`, `stdin`, `stdout`, `stderr`, `tty`, `random`, `urandom` are
  no file.

**4. Where.** A relative path is taken in the directory the command runs in. After a `cd` (the
programs in `cd`) to a resolved directory, later commands of the line are read there — when the
line is a plain sequence (`;`, `&&`, new lines). When it has a subshell, a group, a pipe, `||`
or a background job, the `cd` may not hold for what follows, and later paths are read in
**both** directories. `cd` with no operand goes home; a `cd` whose target is unresolved (`cd -`)
makes the line unresolved.

**5. What each path means.** Every path named, resolved through symbolic links:

- inside the project, is a **read** of it: the `read` rules apply (`*.env` asks);
- outside the project, falls under `external_directory`;
- **and a path the line may write that is a protected path is refused in every mode**, auto
  included (`modes.json` `floor`) — as the write tools are. A line *may write* a path when it
  is a redirection's target, or when it is named by a command whose program — after its
  wrappers (`hardline.json` `plain.wrappers`) — is not one of `readers`: programs that only
  read what they name. Reading a protected path is not refused by the floor; it is asked as
  everything outside the project is.

**6. Too long to read.** A line longer than `max_bytes` is not analysed: not by the floor, not
by the rules. It is asked about **in every mode, auto included** (plan mode refuses it; with
nobody to answer it is refused), with no "always". The floor's patterns and this reader are
then never run on unbounded input.

**What this does not see**, so that nobody takes it for more: a program that reads files it was
not given (`grep -r x .` reads every file under `.`; the search *tools* leave protected files
out — `filesystem.md`), what a script does once it runs, and in auto mode an unresolved word (a
variable holding a protected path is not known to be one).

## 6. A custom command's shell substitution (spec 3.15.0; the CLI's alone)

A custom command (a markdown file of the person's, or of a trusted project — an untrusted
project's commands do not exist) may hold `` !`line` ``, replaced by the line's output before
the prompt is sent. That line is the command file's code run with the person's rights, and the
prompt that triggers it may come from anywhere a prompt comes from — the keyboard, `lembas run`,
the link. So:

1. **It is judged as a `bash` call of that line, in the session's mode, by the session's rules**
   — the floor, the rules (§2), what the line touches (§5), the mode, and with them the device's
   remote limits, which clamp a remote session's mode (`acp.md`). **Only `allow` runs it.** A
   `deny` puts `[not run — {reason}]` in its place; an `ask` puts
   ``[not run — `{line}` needs the person's approval here; run it with bash if its output is needed]``
   — nothing is asked while a prompt is being put together; the model may make the call itself,
   which is then asked about as any call is.
2. **The arguments are never part of the line.** `$ARGUMENTS` and `$1`…`$9` are filled in the
   command's *text* (in one pass: a `$` inside the arguments is text). Inside a `` !`…` `` nothing
   is filled in: the line runs as written, with the arguments as the shell's positional
   parameters (`$1`…, `"$@"`) and `ARGUMENTS` in its environment — data the shell expands, not
   text it parses. By §5 a line with `$1` in it is unresolved, so outside auto mode it is not
   run.
3. **The floor is checked twice**: on the line as written and on the line with the arguments
   filled in as text.
4. It runs in the project root with the environment `bash` calls get, and is stopped after ten
   seconds.

