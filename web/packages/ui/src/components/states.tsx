import { CircleAlert, LoaderCircle } from 'lucide-react';
import { type ReactNode } from 'react';
import { cn } from '../lib/cn';

/** Announced politely to screen readers; the spinner itself is decorative. */
export function LoadingState({ label = 'Loading…', className }: { label?: string; className?: string }) {
  return (
    <div
      role="status"
      className={cn('flex items-center justify-center gap-3 py-12 text-sm text-fg-muted', className)}
    >
      <LoaderCircle aria-hidden="true" className="size-5 animate-spin text-primary-600" />
      <span>{label}</span>
    </div>
  );
}

export interface EmptyStateProps {
  title: ReactNode;
  description?: ReactNode;
  /** Decorative icon element, e.g. <Inbox />. */
  icon?: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ title, description, icon, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center rounded-card border border-dashed border-border-strong bg-surface px-6 py-12 text-center',
        className,
      )}
    >
      {icon ? (
        <div
          aria-hidden="true"
          className="mb-4 rounded-full bg-surface-muted p-3 text-fg-muted [&_svg]:size-6"
        >
          {icon}
        </div>
      ) : null}
      <h2 className="text-base font-semibold text-fg">{title}</h2>
      {description ? <p className="mt-1 max-w-prose text-sm text-fg-muted">{description}</p> : null}
      {action ? <div className="mt-6">{action}</div> : null}
    </div>
  );
}

export interface ErrorStateProps {
  title?: ReactNode;
  description?: ReactNode;
  /** For example a "Try again" button. */
  action?: ReactNode;
  className?: string;
}

/** Announced immediately (role="alert"). Never put stack traces or server messages here. */
export function ErrorState({
  title = 'Something went wrong',
  description,
  action,
  className,
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-col items-center rounded-card border border-danger-200 bg-danger-50 px-6 py-12 text-center',
        className,
      )}
    >
      <CircleAlert aria-hidden="true" className="mb-4 size-8 text-danger-600" />
      <h2 className="text-base font-semibold text-danger-800">{title}</h2>
      {description ? <p className="mt-1 max-w-prose text-sm text-danger-800">{description}</p> : null}
      {action ? <div className="mt-6">{action}</div> : null}
    </div>
  );
}
