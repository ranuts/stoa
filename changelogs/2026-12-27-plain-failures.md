# Say what went wrong before anything is sent

## Failures

- **A message waits for its local model.** If the model cannot start, the message is not sent and the reason is shown. Two starts at once share one attempt.
- **If an automatic switch to another local model fails**, the one that was running is started again.
- **A model that cannot be reached** gives one plain sentence instead of a connection error.
- **Saving a provider key uses it at once** when no other model is usable.
- **Deleting a model stops the engine only if that model is running.**
- **macOS permissions list screen recording and accessibility.**
- **Phones have a storage and backup page**, limited to what is on the phone.

## Verification

- `nsh check`, `nsh test`, `scripts/verify-quality.ts` and `nsh build` pass. Real engine failures were not exercised.
