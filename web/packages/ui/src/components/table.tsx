import { type ComponentProps } from 'react';
import { cn } from '../lib/cn';

/**
 * Table foundation. Wide tables scroll horizontally inside the card; give `label` so the
 * scrollable region has a name and can be scrolled with the keyboard.
 */
export function Table({ label, className, ...props }: ComponentProps<'table'> & { label?: string }) {
  return (
    <div
      className="overflow-x-auto rounded-card border border-border bg-surface shadow-card"
      {...(label ? { role: 'region', 'aria-label': label, tabIndex: 0 } : {})}
    >
      <table className={cn('w-full border-collapse text-left text-sm', className)} {...props} />
    </div>
  );
}

export function TableCaption({ className, ...props }: ComponentProps<'caption'>) {
  return (
    <caption className={cn('caption-top px-4 py-3 text-left text-sm text-fg-muted', className)} {...props} />
  );
}

export function TableHeader({ className, ...props }: ComponentProps<'thead'>) {
  return (
    <thead className={cn('border-b border-border bg-surface-muted text-fg-muted', className)} {...props} />
  );
}

export function TableBody({ className, ...props }: ComponentProps<'tbody'>) {
  return <tbody className={cn('divide-y divide-border', className)} {...props} />;
}

export function TableRow({ className, ...props }: ComponentProps<'tr'>) {
  return <tr className={cn('hover:bg-surface-muted/60', className)} {...props} />;
}

export function TableHead({ className, scope = 'col', ...props }: ComponentProps<'th'>) {
  return (
    <th scope={scope} className={cn('px-4 py-3 font-semibold whitespace-nowrap', className)} {...props} />
  );
}

export function TableCell({ className, ...props }: ComponentProps<'td'>) {
  return <td className={cn('px-4 py-3 align-top text-fg', className)} {...props} />;
}
