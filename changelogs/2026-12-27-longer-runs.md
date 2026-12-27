# Longer runs and current models

## What Was Missing

- The built-in Claude models no longer exist, and current ones refuse the sampling settings that were sent.
- A run stopped after 8 steps, a command after 60 seconds, both without keeping what was done.
- Every tool round paid for the whole conversation again.
- A wrong key sent the next message to another company's model.

## What Changed

- **Current models for every provider, and all models a provider offers.** Short lists show eight per provider, the one in use first.
- **Claude requests use prompt caching**, and attached documents stand at a fixed place so that the cache holds.
- **Claude shows a summary of its thinking** while it works, and **reasoning is sent back unchanged between tool rounds**, as Claude, DeepSeek and Gemini ask. A setting a model refuses is left out once and remembered.
- **40 steps on cloud models, 8 on local ones**, which lose track in longer runs. At the limit the reply says so and Continue goes on from the steps already taken, also after a Continue that failed.
- **A command may run for 2 minutes, or up to 10 when the model asks**, and keeps its output when it is stopped.
- **Only failures another provider can solve switch providers.** A wrong key says so.
- **The permission mode is read at every tool call**, so read-only takes effect during a run.
- Removed: search by embeddings, the estimated cloud cost and settings nobody used.

## Verification

- `nsh check`, `nsh test`, the gateway end-to-end script on Bun and Node, `scripts/verify-quality.ts` and `nsh build` pass. No request was sent to a real provider.
