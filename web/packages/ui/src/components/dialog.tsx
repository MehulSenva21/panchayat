'use client';

import { X } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef } from 'react';
import { cn } from '../lib/cn';
import { Button } from './button';

export type DialogPlacement = 'center' | 'left' | 'right';
export type DialogSize = 'sm' | 'md' | 'lg';

export interface DialogProps {
  open: boolean;
  /** Called on Escape, backdrop click and the close button. The caller owns the `open` state. */
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  /** `left` / `right` turn the dialog into a full-height drawer (e.g. mobile navigation). */
  placement?: DialogPlacement;
  size?: DialogSize;
  closeLabel?: string;
  className?: string;
}

const placementClasses: Record<DialogPlacement, string> = {
  center: 'm-auto w-[calc(100%-2rem)] rounded-card',
  left: 'my-0 mr-auto ml-0 h-full max-h-full w-[min(20rem,calc(100%-3rem))] max-w-none',
  right: 'my-0 mr-0 ml-auto h-full max-h-full w-[min(20rem,calc(100%-3rem))] max-w-none',
};

const sizeClasses: Record<DialogSize, string> = {
  sm: 'max-w-sm',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
};

/**
 * Modal dialog on the native <dialog> element: the browser traps focus, makes the rest of the page
 * inert, closes on Escape and returns focus to the element that opened it.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  placement = 'center',
  size = 'md',
  closeLabel = 'Close',
  className,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    // Escape: keep React state as the single source of truth instead of letting the browser close it.
    const onCancel = (event: Event) => {
      event.preventDefault();
      onClose();
    };
    // The content fills the dialog box, so a click whose target is the <dialog> itself hit the backdrop.
    const onClick = (event: MouseEvent) => {
      if (event.target === dialog) onClose();
    };
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('click', onClick);
    return () => {
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('click', onClick);
    };
  }, [onClose]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      className={cn(
        'bg-surface p-0 text-fg shadow-overlay backdrop:bg-fg/40',
        placementClasses[placement],
        placement === 'center' && sizeClasses[size],
        className,
      )}
    >
      <div className="flex h-full flex-col">
        <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h2 id={titleId} className="text-lg font-semibold text-fg">
              {title}
            </h2>
            {description ? (
              <p id={descriptionId} className="mt-1 text-sm text-fg-muted">
                {description}
              </p>
            ) : null}
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label={closeLabel}
            className="-mt-1 -mr-2"
          >
            <X aria-hidden="true" className="size-5" />
          </Button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer ? (
          <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-4">{footer}</div>
        ) : null}
      </div>
    </dialog>
  );
}
