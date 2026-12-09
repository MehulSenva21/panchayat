/** First focusable element on every page: lets keyboard users jump past the navigation. */
export function SkipLink({
  href = '#main-content',
  label = 'Skip to main content',
}: {
  href?: string;
  label?: string;
}) {
  return (
    <a
      href={href}
      className="sr-only rounded-field bg-surface px-4 py-2 text-sm font-medium text-primary-800 shadow-overlay focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50"
    >
      {label}
    </a>
  );
}
