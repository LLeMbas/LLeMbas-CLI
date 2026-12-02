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