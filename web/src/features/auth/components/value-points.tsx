import { Check } from 'lucide-react';

import { cn } from '@/lib/utils/cn';

import { VALUE_POINTS } from '../content/copy';

/** Why sign in: three short points, a list for screen readers. Used in the card (phones) and the brand panel. */
export function ValuePoints({ className }: { className?: string }) {
  return (
    <ul aria-label="What you get" className={cn('grid gap-3', className)}>
      {VALUE_POINTS.map(point => (
        <li key={point.title} className="flex items-start gap-3">
          <span
            aria-hidden="true"
            className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border border-mind-a/40 bg-mind-a/10 text-mind-a"
          >
            <Check className="size-3" strokeWidth={3} />
          </span>
          <span className="text-ui-sm text-fg-soft">
            <strong className="font-medium text-fg">{point.title}.</strong> {point.text}
          </span>
        </li>
      ))}
    </ul>
  );
}
