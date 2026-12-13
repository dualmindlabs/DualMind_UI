/** Where the "limit reached" pop-up sends people. External pages, plain links. */
export const WAITLIST_URL = 'https://early.dualmindlab.tech/?ref=try';
export const PRICING_URL = 'https://dualmindlab.tech/pricing';
export const CONTACT_SALES_URL = 'https://dualmindlab.tech/contact-sales';

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

/**
 * When the free battles come back, in words, from a Retry-After in milliseconds. Null when the
 * server gave no usable time: the caller then says "tomorrow" and promises nothing exact.
 */
export function resetLabel(retryAfterMs: number | null | undefined): string | null {
  if (retryAfterMs === null || retryAfterMs === undefined) return null;
  if (!Number.isFinite(retryAfterMs) || retryAfterMs <= 0) return null;
  if (retryAfterMs < HOUR_MS) {
    const minutes = Math.max(1, Math.ceil(retryAfterMs / MINUTE_MS));
    return `in about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  }
  const hours = Math.round(retryAfterMs / HOUR_MS);
  return `in about ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}
