import Link from 'next/link';

/** Product name only: no emblem or official branding until the Panchayat provides approved assets. */
export function Brand() {
  return (
    <Link href="/" className="flex min-h-10 items-center gap-2 rounded-field">
      <span
        aria-hidden="true"
        className="grid size-8 place-items-center rounded-field bg-primary-600 text-sm font-semibold text-white"
      >
        GP
      </span>
      <span className="text-sm leading-tight font-semibold text-fg">
        Gram Panchayat
        <span className="block text-xs font-normal text-fg-muted">Administration</span>
      </span>
    </Link>
  );
}
