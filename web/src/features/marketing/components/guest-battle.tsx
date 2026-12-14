import { useEffect, useId, useRef, useState } from 'react';

import { BattlesLeft } from '@/components/ui/battles-left';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { LazyMarkdown } from '@/features/arena';
import { FreeLimitDialog, useLimitPrompt, WAITLIST_URL } from '@/features/limit';
import { useApiClient } from '@/hooks/use-api-client';
import { useFeatures } from '@/hooks/use-features';
import { useQuota } from '@/hooks/use-quota';
import {
  type Battle,
  getUserMessage,
  GUEST_PROMPT_MAX_CHARS,
  isApiError,
  isApiErrorKind,
} from '@/lib/api';
import { savePromptDraft } from '@/lib/session/prompt-draft';
import { SIGNUP_PATH } from '@/lib/supabase';
import { renderTurnstile, type TurnstileHandle } from '@/lib/turnstile';

type Phase =
  | { kind: 'idle' }
  | { kind: 'running' }
  | { kind: 'done'; battle: Battle; prompt: string }
  | { kind: 'error'; message: string; usedUp?: boolean; retryAfterMs?: number };

export { WAITLIST_URL };

/** The codes of "no free battles left" (this address, this network, or the whole site for today). */
const USED_UP_CODES = new Set(['GUEST_LIMIT', 'GUEST_NETWORK_LIMIT', 'GUEST_CAPACITY']);

/** True when the API says the free battles are used up (per address, per network or site-wide). */
export function isUsedUp(error: unknown): boolean {
  return (
    (isApiError(error) && USED_UP_CODES.has(error.code)) || isApiErrorKind(error, 'rate_limited')
  );
}

/** What the visitor reads for a failed guest battle. */
export function guestBattleMessage(error: unknown): string {
  if (isApiError(error) && error.code === 'TURNSTILE_FAILED') {
    return 'The check did not pass. Try again.';
  }
  if (isUsedUp(error)) {
    return 'The free battles are used up for today. Come back tomorrow, or join the waitlist.';
  }
  if (isApiErrorKind(error, 'not_found')) {
    return 'The free battle is not available right now. Create an account to run battles.';
  }
  return getUserMessage(error);
}

/** The sign-up page, with the prompt kept for the arena (the draft is read once after sign-in). */
export const GUEST_SIGNUP_HREF = `${SIGNUP_PATH}?redirect=${encodeURIComponent('/')}`;

/** The way out once the free battles are used up (a plain link, no script). */
function WaitlistNote({ onOptions }: { onOptions: () => void }) {
  return (
    <p className="text-ui-sm text-fg" data-testid="guest-waitlist">
      <a className="font-medium underline underline-offset-2" href={WAITLIST_URL}>
        Join the waitlist
      </a>{' '}
      and we will tell you when the Arena opens.{' '}
      <button
        type="button"
        className="font-medium underline underline-offset-2"
        onClick={onOptions}
      >
        See your options
      </button>
    </p>
  );
}

/**
 * "Try DualMind without an account" (flag off by default). One prompt of up to 500 characters,
 * a Cloudflare Turnstile check, two anonymous answers. Voting is for accounts: after the answers
 * the page asks the visitor to sign up to run the prompt again as a rated battle (a guest battle has no owner, so it cannot be voted on). No model name is ever shown
 * here, even if the API sends one.
 */
export function GuestBattle({
  navigate = href => window.location.assign(href),
}: {
  /** Leaves for the sign-up page with a full page load; a test passes a spy. */
  navigate?: (href: string) => void;
}) {
  const features = useFeatures();
  const api = useApiClient();
  const [prompt, setPrompt] = useState('');
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [armed, setArmed] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const widget = useRef<HTMLDivElement>(null);
  const handle = useRef<TurnstileHandle | null>(null);
  const inputId = useId();
  const statusId = useId();
  const siteKey = features.turnstileSiteKey;
  const quota = useQuota(features.guestBattle);
  const limitPrompt = useLimitPrompt('guest');

  // The check loads only once the visitor shows interest (focus), and only when the feature is on.
  useEffect(() => {
    if (!features.guestBattle || !armed || !siteKey || !widget.current) return undefined;
    let cancelled = false;
    void renderTurnstile(widget.current, siteKey, setToken)
      .then(created => {
        if (cancelled) created.remove();
        else handle.current = created;
      })
      .catch(() =>
        setPhase({
          kind: 'error',
          message: 'The check could not load. Allow challenges.cloudflare.com, or sign up instead.',
        }),
      );
    return () => {
      cancelled = true;
      handle.current?.remove();
      handle.current = null;
    };
  }, [features.guestBattle, armed, siteKey]);

  if (!features.guestBattle) return null;

  const trimmed = prompt.trim();
  const running = phase.kind === 'running';
  // The counter is a display aid: only a count of zero (or a "used up" answer) stops the form.
  const usedUp =
    (quota.guest !== null && quota.guest.remaining <= 0) ||
    (phase.kind === 'error' && phase.usedUp === true);
  const canRun = trimmed !== '' && token !== null && !running && !usedUp;

  const run = async () => {
    if (!canRun || token === null) return;
    setPhase({ kind: 'running' });
    try {
      const battle = await api.startGuestBattle({ prompt: trimmed, turnstileToken: token });
      setPhase({ kind: 'done', battle, prompt: trimmed });
    } catch (error) {
      const used = isUsedUp(error);
      setPhase({
        kind: 'error',
        message: guestBattleMessage(error),
        usedUp: used,
        ...(isApiError(error) && error.retryAfterMs !== undefined
          ? { retryAfterMs: error.retryAfterMs }
          : {}),
      });
      if (used) limitPrompt.prompt();
    } finally {
      // A Turnstile token works once.
      setToken(null);
      quota.refresh();
      handle.current?.reset();
    }
  };

  const another = () => {
    setPrompt('');
    setPhase({ kind: 'idle' });
  };

  const signUp = () => {
    // From the answers it is the prompt that was run; from the limit pop-up it is what was typed.
    savePromptDraft(phase.kind === 'done' ? phase.prompt : trimmed);
    navigate(GUEST_SIGNUP_HREF);
  };

  return (
    <section
      id="try"
      aria-labelledby={`${inputId}-title`}
      data-testid="guest-battle"
      className="mx-auto max-w-page scroll-mt-20 px-4 py-16 sm:px-6"
    >
      <div className="surface-duel mx-auto grid max-w-3xl gap-5 p-6 sm:p-8">
        <div className="grid gap-1.5">
          <h2 id={`${inputId}-title`} className="text-h3 text-fg">
            Try DualMind, no account
          </h2>
          <p className="text-ui-sm text-fg-soft">
            Ask a question and read two anonymous answers from two AI models. You get a few free
            tries a day. Voting and the reveal of the models are for accounts.
          </p>
        </div>

        {phase.kind === 'done' ? (
          <div className="grid gap-4" data-testid="guest-battle-result">
            <p className="text-ui-sm text-muted">
              Your prompt: <span dir="auto">“{phase.prompt}”</span>
            </p>
            <div className="grid gap-4 md:grid-cols-2">
              {(
                [
                  ['A', phase.battle.agent1.text],
                  ['B', phase.battle.agent2.text],
                ] as const
              ).map(([label, text]) => (
                <article
                  key={label}
                  aria-label={`Answer ${label}`}
                  className="grid content-start gap-2 rounded-lg border border-line bg-surface p-4"
                >
                  <h3 className="text-caption font-semibold text-fg-soft">Answer {label}</h3>
                  <LazyMarkdown className="answer-prose text-ui-sm text-fg">{text}</LazyMarkdown>
                  <p
                    data-testid="ai-label"
                    className="text-caption text-muted"
                    title="This answer was written by an AI model (EU AI Act, Article 50)."
                  >
                    AI-generated
                  </p>
                </article>
              ))}
            </div>
            <div className="grid gap-3 rounded-lg border border-human/40 bg-human-tint p-4">
              <p className="text-ui-sm text-fg">
                This answer pair is not saved to an account, so it cannot be voted on. Create a free
                account to run your prompt again as a rated battle, then vote and see which models
                wrote the answers.
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <Button className="w-fit" onClick={signUp}>
                  Sign up to run it as a rated battle
                </Button>
                {usedUp ? null : (
                  <Button variant="secondary" className="w-fit" onClick={another}>
                    Try another question
                  </Button>
                )}
                {quota.guest ? (
                  <BattlesLeft
                    remaining={quota.guest.remaining}
                    limit={quota.guest.limit}
                    noun="free battles"
                  />
                ) : null}
              </div>
              {usedUp ? <WaitlistNote onOptions={limitPrompt.show} /> : null}
            </div>
          </div>
        ) : (
          <form
            noValidate
            onSubmit={event => {
              event.preventDefault();
              void run();
            }}
            className="grid gap-4"
          >
            <label htmlFor={inputId} className="sr-only">
              Your prompt for the free battle
            </label>
            <Textarea
              id={inputId}
              rows={3}
              maxLength={GUEST_PROMPT_MAX_CHARS}
              value={prompt}
              disabled={running || usedUp}
              placeholder="Ask anything, in up to 500 characters"
              aria-describedby={statusId}
              onFocus={() => setArmed(true)}
              onChange={event => setPrompt(event.target.value)}
            />
            <div ref={widget} data-testid="guest-turnstile" />
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" loading={running} disabled={!canRun}>
                Run the battle
              </Button>
              <span className="text-caption text-muted" aria-hidden="true">
                {prompt.length} / {GUEST_PROMPT_MAX_CHARS}
              </span>
              {quota.guest ? (
                <BattlesLeft
                  remaining={quota.guest.remaining}
                  limit={quota.guest.limit}
                  noun="free battles"
                />
              ) : null}
            </div>
            <p
              id={statusId}
              role="status"
              data-testid="guest-battle-status"
              className="min-h-5 text-ui-sm text-fg-soft"
            >
              {usedUp
                ? 'The free battles are used up for today. Come back tomorrow, or join the waitlist.'
                : phase.kind === 'error'
                  ? phase.message
                  : running
                    ? 'Asking two models.'
                    : 'No models are named until you have an account and vote.'}
            </p>
            {usedUp ? <WaitlistNote onOptions={limitPrompt.show} /> : null}
            <p className="text-caption text-muted">
              Answers are written by AI and can be wrong. Your question is sent to the model
              providers and stored without an account or user id.{' '}
              <a className="underline underline-offset-2" href="/privacy/">
                Privacy
              </a>
            </p>
          </form>
        )}
      </div>
      <FreeLimitDialog
        open={limitPrompt.open}
        onOpenChange={limitPrompt.setOpen}
        audience="guest"
        limit={quota.guest?.limit ?? null}
        retryAfterMs={phase.kind === 'error' ? (phase.retryAfterMs ?? null) : null}
        onSignUp={signUp}
      />
    </section>
  );
}
