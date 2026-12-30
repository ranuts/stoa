const MAX_CARD_DRAFTS = 20;

/**
 * What was typed into a card but not sent, by the id of the card, which is never used twice. An answer
 * stays until newer ones push it out: a phone shows the card again when sending it fails.
 */
export function createCardDrafts<T>() {
  const kept = new Map<string, T>();
  return {
    of: (id: string | undefined): T | undefined => (id ? kept.get(id) : undefined),
    set(id: string, draft: T): void {
      kept.delete(id);
      kept.set(id, draft);
      const [oldest] = kept.keys();
      if (kept.size > MAX_CARD_DRAFTS && oldest !== undefined) kept.delete(oldest);
    },
  };
}

/** Answers to questions, by question: opening another conversation unmounts the card. */
export const answerDrafts = createCardDrafts<string>();
