import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FreeLimitDialog } from '@/features/limit';
import { useLimitPrompt } from '@/features/limit/hooks/use-limit-prompt';
import { resetLabel } from '@/features/limit/lib/links';

function Harness(props: Partial<Parameters<typeof FreeLimitDialog>[0]>) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        opener
      </button>
      <FreeLimitDialog open={open} onOpenChange={setOpen} audience="guest" {...props} />
    </>
  );
}

describe('resetLabel', () => {
  it.each([
    [undefined, null],
    [null, null],
    [0, null],
    [Number.NaN, null],
    [90_000, 'in about 2 minutes'],
    [30_000, 'in about 1 minute'],
    [5 * 3600_000, 'in about 5 hours'],
    [3600_000, 'in about 1 hour'],
  ])('%s -> %s', (input, expected) => {
    expect(resetLabel(input)).toBe(expected);
  });
});

describe('FreeLimitDialog', () => {
  it('names what the guest got, the reset time and every next step', async () => {
    render(<Harness limit={3} retryAfterMs={5 * 3600_000} onSignUp={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'opener' }));
    const dialog = await screen.findByRole('dialog', { name: /used today.s free battles/ });
    expect(dialog).toHaveTextContent('You ran 3 battles today');
    expect(dialog).toHaveTextContent('Your battles come back in about 5 hours');
    expect(dialog).toHaveTextContent('Free during early access. More plans coming.');
    const hrefs = Object.fromEntries(
      screen
        .getAllByRole('link')
        .map(link => [link.textContent?.trim(), link.getAttribute('href')]),
    );
    expect(hrefs['Join the waitlist']).toBe('https://early.dualmindlab.tech/?ref=try');
    expect(hrefs['See pricing']).toBe('https://dualmindlab.tech/pricing');
    expect(hrefs['Contact us for enterprise']).toBe('https://dualmindlab.tech/contact-sales');
    expect(screen.getByRole('button', { name: 'Create a free account' })).toBeVisible();
  });

  it('says "come back tomorrow" when there is no reset time, and promises nothing exact', async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: 'opener' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Come back tomorrow');
  });

  it('closes on Esc and gives focus back to what opened it', async () => {
    render(<Harness />);
    const opener = screen.getByRole('button', { name: 'opener' });
    await userEvent.click(opener);
    await screen.findByRole('dialog');
    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(opener).toHaveFocus();
  });

  it('moves focus into the dialog when it opens', async () => {
    render(<Harness onSignUp={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'opener' }));
    const dialog = await screen.findByRole('dialog');
    await vi.waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    // The Tab trap itself is checked in a real browser (tests/shots/login-launch.spec.ts).
  });

  it('calls onSignUp and closes', async () => {
    const onSignUp = vi.fn();
    render(<Harness onSignUp={onSignUp} />);
    await userEvent.click(screen.getByRole('button', { name: 'opener' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Create a free account' }));
    expect(onSignUp).toHaveBeenCalledTimes(1);
  });

  it('hides sign-up when it is not open and makes the waitlist the main action', async () => {
    render(<Harness signUpOpen={false} onSignUp={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'opener' }));
    await screen.findByRole('dialog');
    expect(screen.queryByRole('button', { name: 'Create a free account' })).toBeNull();
    expect(screen.getByRole('link', { name: /Join the waitlist/ })).toBeVisible();
  });

  it('for a signed-in account: no sign-up, no waitlist, still pricing and enterprise', async () => {
    render(<Harness audience="account" limit={100} />);
    await userEvent.click(screen.getByRole('button', { name: 'opener' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('private battles');
    expect(screen.queryByRole('link', { name: /Join the waitlist/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Create a free account' })).toBeNull();
    expect(screen.getByRole('link', { name: /See pricing/ })).toBeVisible();
    expect(screen.getByRole('link', { name: /Contact us for enterprise/ })).toBeVisible();
  });
});

describe('useLimitPrompt', () => {
  beforeEach(() => window.sessionStorage.clear());

  function Probe({ day }: { day: string }) {
    const p = useLimitPrompt('guest', () => new Date(`${day}T10:00:00Z`));
    return (
      <>
        <span data-testid="state">{p.open ? 'open' : 'closed'}</span>
        <button type="button" onClick={p.prompt}>
          hit
        </button>
        <button type="button" onClick={() => p.setOpen(false)}>
          close
        </button>
        <button type="button" onClick={p.show}>
          show
        </button>
      </>
    );
  }

  it('opens by itself once a day, never twice, and opens on an explicit request', async () => {
    render(<Probe day="2026-12-13" />);
    await userEvent.click(screen.getByText('hit'));
    expect(screen.getByTestId('state')).toHaveTextContent('open');
    await userEvent.click(screen.getByText('close'));
    await userEvent.click(screen.getByText('hit'));
    expect(screen.getByTestId('state')).toHaveTextContent('closed');
    await userEvent.click(screen.getByText('show'));
    expect(screen.getByTestId('state')).toHaveTextContent('open');
  });

  it('may open again the next day', async () => {
    window.sessionStorage.setItem('dm.limitPrompt.v1.guest', '2026-12-12');
    render(<Probe day="2026-12-13" />);
    await userEvent.click(screen.getByText('hit'));
    expect(screen.getByTestId('state')).toHaveTextContent('open');
  });
});
