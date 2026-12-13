import { useCallback, useState } from 'react';

export type LimitAudience = 'guest' | 'account';

const KEY = (audience: LimitAudience) => `dm.limitPrompt.v1.${audience}`;

function storage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function today(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Opens the "limit reached" pop-up by itself at most once per audience, per tab and per day, so
 * it never loops. After it was dismissed the page shows a quiet "See your options" button that
 * calls `show()` (an explicit choice always opens it). Blocked storage: it opens once per page view.
 */
export function useLimitPrompt(audience: LimitAudience, now: () => Date = () => new Date()) {
  const [open, setOpen] = useState(false);

  /** Called when the limit is hit: opens the pop-up unless it already opened today. */
  const prompt = useCallback(() => {
    const store = storage();
    const stamp = today(now());
    try {
      if (store?.getItem(KEY(audience)) === stamp) return;
      store?.setItem(KEY(audience), stamp);
    } catch {
      // Blocked storage: show it this once.
    }
    setOpen(true);
  }, [audience, now]);

  const show = useCallback(() => setOpen(true), []);
  return { open, setOpen, prompt, show };
}
