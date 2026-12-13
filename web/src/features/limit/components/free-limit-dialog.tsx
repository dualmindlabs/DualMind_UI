import { ArrowUpRight } from 'lucide-react';

import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

import type { LimitAudience } from '../hooks/use-limit-prompt';
import { CONTACT_SALES_URL, PRICING_URL, resetLabel, WAITLIST_URL } from '../lib/links';

export interface FreeLimitDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Guests have no account; account holders hit the signed-in quota. */
  audience: LimitAudience;
  /** How many free battles a day there are, when the quota endpoint told us. */
  limit?: number | null;
  /** Server hint (Retry-After, in ms) for when the battles come back. */
  retryAfterMs?: number | null;
  /** Is sign-up open? Defaults to true; false swaps "Create a free account" for the waitlist. */
  signUpOpen?: boolean;
  /** Guests: leave for sign-up (the caller keeps the prompt for after). */
  onSignUp?: () => void;
}

const LINK = buttonVariants({ variant: 'secondary' });
const LINK_QUIET = buttonVariants({ variant: 'ghost' });

/**
 * "You have used today's free battles". A modal dialog (focus trapped, Esc and the close button
 * dismiss it, focus returns to what opened it): the answer already on the page stays where it is,
 * the dialog only adds the next steps. Honest copy, no countdown pressure, no dark patterns.
 */
export function FreeLimitDialog({
  open,
  onOpenChange,
  audience,
  limit = null,
  retryAfterMs = null,
  signUpOpen = true,
  onSignUp,
}: FreeLimitDialogProps) {
  const reset = resetLabel(retryAfterMs);
  const noun = audience === 'guest' ? 'free battles' : 'private battles';
  const got =
    limit !== null && limit > 0
      ? `You ran ${limit} ${limit === 1 ? 'battle' : 'battles'} today, the most ${
          audience === 'guest' ? 'free visitors get' : 'a free account gets'
        } in a day.`
      : `You have used today's ${noun}.`;
  const showSignUp = audience === 'guest' && signUpOpen && onSignUp !== undefined;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="free-limit-dialog">
        <DialogHeader>
          <DialogTitle>You have used today&rsquo;s {noun}</DialogTitle>
          <DialogDescription>
            {got} Everything on the page stays where it is, so keep reading.{' '}
            {reset ? `Your battles come back ${reset}.` : 'Come back tomorrow for more.'}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
          {showSignUp ? (
            <Button
              onClick={() => {
                onOpenChange(false);
                onSignUp();
              }}
            >
              Create a free account
            </Button>
          ) : null}
          {audience === 'guest' ? (
            <a
              className={showSignUp ? LINK : buttonVariants({ variant: 'primary' })}
              href={WAITLIST_URL}
            >
              Join the waitlist
              <ArrowUpRight aria-hidden="true" />
            </a>
          ) : null}
          <a className={LINK} href={PRICING_URL}>
            See pricing
            <ArrowUpRight aria-hidden="true" />
          </a>
          <a className={LINK_QUIET} href={CONTACT_SALES_URL}>
            Contact us for enterprise
            <ArrowUpRight aria-hidden="true" />
          </a>
        </div>

        <p className="text-caption text-muted">Free during early access. More plans coming.</p>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Not now
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
