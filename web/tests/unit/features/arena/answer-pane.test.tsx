import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { AnswerPane } from '@/features/arena/components/answer-pane';

describe('AnswerPane landmark name', () => {
  it('is just "Answer A" without a prompt number', () => {
    render(<AnswerPane side="a" text="Hello" modelLabel={null} />);
    expect(screen.getByRole('region', { name: /^Answer A(?!.*prompt)/ })).toBeInTheDocument();
  });

  it('adds the prompt number after the words, so two turns do not share a name', () => {
    render(
      <>
        <AnswerPane side="a" text="One" modelLabel={null} promptNumber={1} />
        <AnswerPane side="a" text="Two" modelLabel={null} promptNumber={2} />
      </>,
    );
    expect(screen.getByRole('region', { name: /^Answer A.*\(prompt 1\)$/ })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: /^Answer A.*\(prompt 2\)$/ })).toBeInTheDocument();
  });
});
