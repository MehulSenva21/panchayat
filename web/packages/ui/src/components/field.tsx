'use client';

import { ChevronDown } from 'lucide-react';
import { type ComponentProps, type ReactNode, useId } from 'react';
import { cn } from '../lib/cn';

export interface FieldControlProps {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
  required?: boolean;
}

export interface FieldProps {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  id?: string;
  className?: string;
  children: (control: FieldControlProps) => ReactNode;
}

/** Label, control, hint and error, wired together with id, aria-describedby and aria-invalid. */
export function Field({ label, hint, error, required, id: idProp, className, children }: FieldProps) {
  const generatedId = useId();
  const id = idProp ?? generatedId;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-sm font-medium text-fg">
        {label}
        {required ? (
          <span aria-hidden="true" className="text-danger-700">
            {' '}
            *
          </span>
        ) : null}
      </label>
      {children({ id, 'aria-describedby': describedBy, 'aria-invalid': error ? true : undefined, required })}
      {hint ? (
        <p id={hintId} className="text-sm text-fg-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="text-sm font-medium text-danger-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}

const controlClasses =
  'w-full min-h-10 rounded-field border border-border-control bg-surface px-3 py-2 text-sm text-fg ' +
  'placeholder:text-fg-subtle hover:border-fg-subtle disabled:cursor-not-allowed disabled:bg-surface-muted ' +
  'disabled:text-fg-muted aria-invalid:border-danger-600';

interface FieldOwnProps {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  id?: string;
  /** Classes for the wrapper (label + control + messages); `className` styles the control. */
  containerClassName?: string;
}

export type InputProps = Omit<ComponentProps<'input'>, 'id'> & FieldOwnProps;

export function Input({
  label,
  hint,
  error,
  id,
  required,
  className,
  containerClassName,
  ...props
}: InputProps) {
  return (
    <Field label={label} hint={hint} error={error} required={required} id={id} className={containerClassName}>
      {(control) => <input {...props} {...control} className={cn(controlClasses, className)} />}
    </Field>
  );
}

export type TextareaProps = Omit<ComponentProps<'textarea'>, 'id'> & FieldOwnProps;

export function Textarea({
  label,
  hint,
  error,
  id,
  required,
  className,
  containerClassName,
  rows = 4,
  ...props
}: TextareaProps) {
  return (
    <Field label={label} hint={hint} error={error} required={required} id={id} className={containerClassName}>
      {(control) => (
        <textarea {...props} {...control} rows={rows} className={cn(controlClasses, 'resize-y', className)} />
      )}
    </Field>
  );
}

export type SelectProps = Omit<ComponentProps<'select'>, 'id'> & FieldOwnProps;

/** Native <select>: keyboard, screen-reader and mobile pickers work without extra code. */
export function Select({
  label,
  hint,
  error,
  id,
  required,
  className,
  containerClassName,
  children,
  ...props
}: SelectProps) {
  return (
    <Field label={label} hint={hint} error={error} required={required} id={id} className={containerClassName}>
      {(control) => (
        <div className="relative">
          <select {...props} {...control} className={cn(controlClasses, 'appearance-none pr-10', className)}>
            {children}
          </select>
          <ChevronDown
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-fg-muted"
          />
        </div>
      )}
    </Field>
  );
}
