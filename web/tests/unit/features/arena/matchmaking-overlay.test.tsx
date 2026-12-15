import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MatchmakingOverlay, SLOW_HINT_MS } from '@/features/arena/components/matchmaking-overlay';

// The matchmaking beat covers the stage only while the first prompt of a battle is submitting. It
// is decoration (hidden from assistive technology) and goes away at once where nothing can fade.

describe('MatchmakingOverlay', () => {
  it('shows "Finding two models" while active, hidden from screen readers', () => {
    render(<MatchmakingOverlay active mode="battle" />);
    const overlay = screen.getByTestId('matchmaking');
    expect(overlay).toHaveAttribute('aria-hidden', 'true');
    expect(overlay).toHaveTextContent('Finding two models');
    expect(overlay).toHaveTextContent('Drawing two names from the pool');
  });

  it('says what happens in Side by side', () => {
    render(<MatchmakingOverlay active mode="side" />);
    expect(screen.getByTestId('matchmaking')).toHaveTextContent(
      'Calling the two models you picked',
    );
  });

  it('is not there when inactive, and leaves when the turn moves on', () => {
    const { rerender } = render(<MatchmakingOverlay active={false} mode="battle" />);
    expect(screen.queryByTestId('matchmaking')).toBeNull();
    rerender(<MatchmakingOverlay active mode="battle" />);
    expect(screen.getByTestId('matchmaking')).toBeInTheDocument();
    rerender(<MatchmakingOverlay active={false} mode="battle" />);
    expect(screen.queryByTestId('matchmaking')).toBeNull();
  });

  it('after a long wait says so and offers Stop', () => {
    vi.useFakeTimers();
    const onStop = vi.fn();
    render(<MatchmakingOverlay active mode="battle" onStop={onStop} />);
    expect(screen.queryByTestId('matchmaking-slow')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(SLOW_HINT_MS + 10);
    });
    expect(screen.getByTestId('matchmaking-slow')).toHaveTextContent('taking longer than usual');
    fireEvent.click(screen.getByRole('button', { name: 'Stop and try again' }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });
});

afterEach(() => vi.useRealTimers());
