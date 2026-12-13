import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiProvider } from '@/components/layout/api-provider';
import { AuthProvider } from '@/components/layout/auth-provider';
import { LoginPage } from '@/features/auth';
import { createApiClient, createQueryClient } from '@/lib/api';
import { type AuthStore, createAuthStore } from '@/lib/supabase';

import { memoryStorage } from '../../lib/supabase/helpers';

// The sign-in page's launch polish: the value points, the offline notice, the "try it free" link
// (only while the guest flag is on) and the rate-limit cooldown.

const state = vi.hoisted(() => ({ guest: false, online: true }));
vi.mock('@/hooks/use-features', () => ({
  useFeatures: () => ({
    guestBattle: state.guest,
    privateArena: false,
    turnstileSiteKey: state.guest ? 'key' : null,
    loading: false,
  }),
}));
vi.mock('@/hooks/use-online-status', () => ({ useOnlineStatus: () => state.online }));

const CONFIG = {
  url: 'https://abcd.supabase.co',
  anonKey: 'anon',
  projectRef: 'abcd',
  storageKey: 'sb-abcd-auth-token',
};

function store(signInWithPassword = vi.fn()): AuthStore {
  const auth = {
    getSession: vi.fn(() => Promise.resolve({ data: { session: null }, error: null })),
    signOut: vi.fn(() => Promise.resolve({ error: null })),
    signInWithPassword,
    onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: () => {} } } })),
  };
  return createAuthStore({
    config: CONFIG,
    loadClient: () => Promise.resolve({ auth } as never),
    localStorage: memoryStorage(),
    sessionStorage: memoryStorage(),
    getLocation: () => ({ search: '', hash: '' }),
  });
}

function renderLogin(authStore: AuthStore, path = '/login/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ApiProvider client={createApiClient({ mock: true })} queryClient={createQueryClient()}>
        <AuthProvider store={authStore}>
          <LoginPage />
        </AuthProvider>
      </ApiProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  state.guest = false;
  state.online = true;
});

describe('LoginPage launch polish', () => {
  it('lists what an account gets, without promising more than the Arena does', () => {
    renderLogin(store());
    const lists = screen.getAllByRole('list', { name: 'What you get' });
    expect(lists.length).toBeGreaterThan(0);
    expect(lists[0]).toHaveTextContent('Two blind answers');
    expect(lists[0]).toHaveTextContent('Free during early access');
  });

  it('links privacy and terms', () => {
    renderLogin(store());
    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', '/privacy/');
    expect(screen.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', '/terms/');
  });

  it('offers no free-try link while the guest flag is off', () => {
    renderLogin(store());
    expect(screen.queryByTestId('guest-try-link')).toBeNull();
  });

  it('offers "Try it free without an account" when the guest flag is on, with no redirect', () => {
    state.guest = true;
    renderLogin(store(), '/login/?redirect=%2Fleaderboard%2F');
    const link = screen.getByRole('link', { name: 'Try it free without an account' });
    expect(link).toHaveAttribute('href', '/#try');
  });

  it('says when the browser is offline and holds the provider buttons', () => {
    state.online = false;
    renderLogin(store());
    expect(screen.getByTestId('offline-notice')).toHaveTextContent('You are offline');
    expect(screen.getByRole('button', { name: /Continue with Google/ })).toBeDisabled();
  });

  it('shows nothing about offline while online', () => {
    renderLogin(store());
    expect(screen.getByTestId('offline-notice')).toBeEmptyDOMElement();
  });

  it('after a rate-limit answer, shows the message and a short wait before another try', async () => {
    const signIn = vi.fn(() =>
      Promise.resolve({
        data: { session: null },
        error: { status: 429, code: 'over_request_rate_limit' },
      }),
    );
    renderLogin(store(signIn));
    await userEvent.type(await screen.findByLabelText('Email'), 'ada@example.com');
    await userEvent.type(
      screen.getByLabelText('Password', { selector: 'input' }),
      'correct horse battery',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText(/Too many attempts/)).toBeVisible();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Try again in \d+ s/ })).toBeDisabled(),
    );
  });
});
