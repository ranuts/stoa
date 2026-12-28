# Automatic mode follows the CLI's own permission setting

- With Stoa on "Auto", Claude Code was switched to `acceptEdits` at every message, whatever its own settings said.
  Claude Code then sent Stoa a request for shell commands, and the ones Stoa rates high-risk asked the user, even
  for users who had set Claude Code to `auto`.
- Auto now uses the mode the agent is configured with. A resumed thread starts in the mode it was last used in, so
  Stoa opens and closes an empty session to read the configured mode, at most once a minute.
- "Ask" and "Read-only" are limits set in Stoa and still apply to every agent. They now also reach the agent when
  chosen during a turn, and if the agent refuses the limit, the turn is cancelled or, when it had not started, runs without the adapter in plan mode.
- When Claude Code really runs in `auto`, what it still asks about goes to the user; Stoa no longer approves it. If
  the model does not support `auto`, Claude Code runs another mode and Stoa approves as before.
- A turn waiting for the user's answer is no longer ended as stuck after five minutes. The limit of 30 minutes
  for a whole turn stays, and now also stops the agent.
- Without the ACP adapter, `claude -p` runs with its own settings, or in `acceptEdits` where they would only ask.
  That is judged by the user-level setting; a stricter setting in the folder applies and may refuse edits.

## Checks

- Tests for the mode choice on both paths.
- Checked in a real NSH app on macOS with Claude Code set to `auto`: a resumed thread, and changes between Ask and
  Auto, between turns and during one.
- Checked there with a simulated agent: a refused mode, a model without `auto`, and an answer slower than the idle limit
  (shortened for the test).
- Not tested: other agents, `claude -p` in a live turn, Windows and Linux.
