import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { BattlesLeft } from '@/components/ui/battles-left';

describe('BattlesLeft', () => {
  it('is a polite live region, so a change after a battle is announced', () => {
    render(<BattlesLeft remaining={2} limit={3} noun="free battles" />);
    const counter = screen.getByTestId('battles-left');
    expect(counter).toHaveAttribute('role', 'status');
    expect(counter).toHaveAttribute('aria-live', 'polite');
    expect(counter).toHaveTextContent('2 of 3 free battles left today');
  });

  it('clamps the count to 0..limit', () => {
    render(<BattlesLeft remaining={9} limit={3} />);
    expect(screen.getByTestId('battles-left')).toHaveTextContent('3 of 3 battles left today');
  });

  it('says a battle comes back 24 hours after use, and names no clock time', () => {
    render(<BattlesLeft remaining={1} limit={3} />);
    const note = screen.getByTestId('battles-reset');
    expect(note).toHaveTextContent('each comes back 24 hours after you use it');
    expect(note).not.toHaveTextContent(/\d{1,2}:\d{2}/);
  });
});
