'use client';

import Link from 'next/link';
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { cn } from '../lib/cn';
import { buttonClasses } from './button';

type Align = 'start' | 'end';

/** Closes an open floating panel on Escape (returning focus to its trigger) or a pointer press outside it. */
function useDismiss(
  open: boolean,
  close: (returnFocus: boolean) => void,
  containerRef: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) close(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') close(true);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, close, containerRef]);
}

const panelClasses =
  'absolute top-full z-40 mt-2 rounded-card border border-border bg-surface text-fg shadow-overlay';

interface TriggerProps {
  /** Visible trigger content, usually an icon. */
  trigger: ReactNode;
  /** Accessible name of the trigger button (required when the trigger is only an icon). */
  triggerLabel: string;
  triggerClassName?: string;
  align?: Align;
}

/**
 * Disclosure panel (button + panel) for non-menu content such as a notification list.
 * Escape or a click outside closes it.
 */
export function Popover({
  trigger,
  triggerLabel,
  triggerClassName,
  align = 'end',
  className,
  children,
}: TriggerProps & { className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  }, []);
  useDismiss(open, close, containerRef);

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-label={triggerLabel}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className={triggerClassName ?? buttonClasses({ variant: 'ghost', size: 'icon' })}
      >
        {trigger}
      </button>
      <div
        id={panelId}
        role="region"
        aria-label={triggerLabel}
        hidden={!open}
        className={cn(
          panelClasses,
          'w-80 max-w-[calc(100vw-2rem)] p-4',
          align === 'end' ? 'right-0' : 'left-0',
          className,
        )}
      >
        {children}
      </div>
    </div>
  );
}

interface MenuContextValue {
  close: (returnFocus: boolean) => void;
}

const MenuContext = createContext<MenuContextValue | null>(null);

/**
 * Menu button (WAI-ARIA APG pattern): Enter/Space/ArrowDown open it and focus the first item,
 * arrow keys / Home / End move between items, Escape closes and returns focus, Tab closes.
 */
export function DropdownMenu({
  trigger,
  triggerLabel,
  triggerClassName,
  align = 'end',
  className,
  children,
}: TriggerProps & { className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerId = useId();
  const menuId = useId();

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  }, []);
  useDismiss(open, close, containerRef);

  const menuItems = () =>
    Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);

  useEffect(() => {
    if (open) menuItems()[0]?.focus();
  }, [open]);

  const onTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
    }
  };

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = menuItems();
    if (items.length === 0) return;
    const index = items.indexOf(document.activeElement as HTMLElement);
    const focusAt = (next: number) => items[(next + items.length) % items.length]?.focus();
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        focusAt(index + 1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        focusAt(index - 1);
        break;
      case 'Home':
        event.preventDefault();
        focusAt(0);
        break;
      case 'End':
        event.preventDefault();
        focusAt(items.length - 1);
        break;
      case 'Tab':
        close(false);
        break;
    }
  };

  return (
    <MenuContext.Provider value={{ close }}>
      <div ref={containerRef} className="relative">
        <button
          ref={triggerRef}
          id={triggerId}
          type="button"
          aria-label={triggerLabel}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={menuId}
          onClick={() => setOpen((value) => !value)}
          onKeyDown={onTriggerKeyDown}
          className={triggerClassName ?? buttonClasses({ variant: 'ghost', size: 'icon' })}
        >
          {trigger}
        </button>
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-labelledby={triggerId}
          hidden={!open}
          onKeyDown={onMenuKeyDown}
          className={cn(
            panelClasses,
            'w-64 max-w-[calc(100vw-2rem)] p-1',
            align === 'end' ? 'right-0' : 'left-0',
            className,
          )}
        >
          {children}
        </div>
      </div>
    </MenuContext.Provider>
  );
}

const itemClasses =
  'flex w-full items-center gap-2 rounded-field px-3 py-2 text-left text-sm text-fg hover:bg-surface-muted ' +
  'focus-visible:bg-surface-muted aria-disabled:cursor-not-allowed aria-disabled:text-fg-subtle ' +
  'aria-disabled:hover:bg-transparent [&_svg]:size-4 [&_svg]:shrink-0';

export interface DropdownMenuItemProps {
  children: ReactNode;
  /** Decorative icon element. */
  icon?: ReactNode;
  onSelect?: () => void;
  /** Navigates with next/link instead of running onSelect. */
  href?: string;
  /** Disabled items stay focusable (so they are discoverable) but do nothing. */
  disabled?: boolean;
}

export function DropdownMenuItem({
  children,
  icon,
  onSelect,
  href,
  disabled = false,
}: DropdownMenuItemProps) {
  const menu = useContext(MenuContext);
  const content = (
    <>
      {icon ? <span aria-hidden="true">{icon}</span> : null}
      <span className="min-w-0 flex-1">{children}</span>
    </>
  );

  if (href && !disabled) {
    return (
      <Link
        role="menuitem"
        tabIndex={-1}
        href={href}
        onClick={() => menu?.close(false)}
        className={itemClasses}
      >
        {content}
      </Link>
    );
  }
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      aria-disabled={disabled || undefined}
      onClick={() => {
        if (disabled) return;
        onSelect?.();
        menu?.close(true);
      }}
      className={itemClasses}
    >
      {content}
    </button>
  );
}

/** Non-interactive text inside a menu, e.g. who is signed in. */
export function DropdownMenuLabel({ children }: { children: ReactNode }) {
  return (
    <div role="none" className="px-3 py-2 text-xs text-fg-muted">
      {children}
    </div>
  );
}

export function DropdownMenuSeparator() {
  return <div role="separator" className="my-1 h-px bg-border" />;
}
