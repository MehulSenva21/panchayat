import { ImageIcon } from 'lucide-react';

/**
 * Stand-in for the Panchayat's approved logo. Deliberately plain: no emblem, seal or
 * government symbol is used until the Panchayat supplies its own artwork.
 */
export function LogoPlaceholder() {
  return (
    <span
      aria-hidden="true"
      className="grid size-11 shrink-0 place-items-center rounded-field border-2 border-dashed border-border-strong text-fg-subtle"
    >
      <ImageIcon className="size-5" />
    </span>
  );
}
