#!/usr/bin/env bash
# The terminal's tests once more, spelled as a terminal released before the rename spells them
# (LLEMBAS_TTY…, llembas-tty-status=1, llembas-tty-input=1): the CLI reads both families of names
# (harness/acp.md, *The names before the rename*), so every one of them passes unchanged.
set -euo pipefail
cd "$(dirname "$0")/.."
LEMBAS_TEST_TERMINAL_NAMES=before exec bun test --timeout 20000 \
  tests/terminal.test.ts tests/terminal-display.test.ts tests/terminal-contract3.test.ts \
  tests/tui/terminal.test.tsx tests/tui/terminal-display.test.tsx
