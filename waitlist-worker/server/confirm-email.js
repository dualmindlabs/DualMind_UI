/**
 * Waitlist confirmation email, sent through the Resend REST API. OFF by default: nothing is sent
 * unless ALL of these are set on the Worker:
 *   WAITLIST_CONFIRM_EMAIL  "true"
 *   RESEND_API_KEY          secret (never commit it)
 *   WAITLIST_EMAIL_FROM     a verified sender, e.g. "DualMind <hello@dualmindlab.tech>"
 * Only a NEW signup triggers a mail, so a known address gets nothing (no enumeration, no mail bombing).
 * A failing provider never fails the signup.
 */
export const RESEND_URL = 'https://api.resend.com/emails';

export function confirmEmailEnabled(env) {
  return (
    String(env?.WAITLIST_CONFIRM_EMAIL) === 'true' && Boolean(env?.RESEND_API_KEY) && Boolean(env?.WAITLIST_EMAIL_FROM)
  );
}

/** Returns true when a mail was handed to the provider, false when off or when it failed. */
export async function sendConfirmEmail(env, email, fetchImpl = fetch) {
  if (!confirmEmailEnabled(env)) return false;
  try {
    const response = await fetchImpl(RESEND_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.RESEND_API_KEY}` },
      body: JSON.stringify({
        from: env.WAITLIST_EMAIL_FROM,
        to: [email],
        subject: "You're on the DualMind waitlist",
        text: [
          "Thanks for joining the DualMind waitlist. You're on the list.",
          '',
          "We'll email you once when early access opens. We don't send anything else, and we never sell your address.",
          '',
          'To be removed, reply to this email or write to privacy@dualmindlab.tech.',
        ].join('\n'),
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`email provider answered ${response.status}`);
    return true;
  } catch (error) {
    console.error('waitlist confirmation email failed', error);
    return false;
  }
}
