import { useFeatures } from '@/hooks/use-features';

/**
 * "Try it free without an account": only while the guest battle is on (build flag, backend flag
 * and a Turnstile key). A plain link to the landing page's try-it section; it carries no
 * redirect and no data.
 */
export function GuestTryLink() {
  const { guestBattle } = useFeatures();
  if (!guestBattle) return null;
  return (
    <p className="text-ui-sm text-fg-soft" data-testid="guest-try-link">
      Just looking?{' '}
      <a
        href="/#try"
        className="font-medium text-mind-a underline decoration-mind-a/40 underline-offset-4 hover:decoration-current"
      >
        Try it free without an account
      </a>
    </p>
  );
}
