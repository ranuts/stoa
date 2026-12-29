# Keep a running command inside the window

**Date:** 2026-12-29

## Problem

While Claude Code or another ACP program runs a command, the command itself is the title of the step. The list
of running steps never shrank a title and did not limit its lines, so a long or multi-line command ran over the
right edge of the window until it finished.

## Change

- The title of a running tool step takes one line and is cut off at the edge of the list.
- A long step of a plan wraps instead, because its title is the only place that says what it does.

## Verification

- `task-workbench.test.ts` measures both rows in a narrow window; both tests fail with the earlier layout.
