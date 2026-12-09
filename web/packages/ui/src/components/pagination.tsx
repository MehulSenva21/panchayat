import { Button } from './button';

export interface PaginationProps {
  page: number;
  totalPages: number;
  total: number;
  onPage: (page: number) => void;
  /** e.g. "districts" in "42 districts". */
  noun?: string;
  disabled?: boolean;
}

/** Previous / next page controls for a paginated list (the API's `meta`). */
export function Pagination({ page, totalPages, total, onPage, noun = 'items', disabled }: PaginationProps) {
  if (total === 0) return null;
  return (
    <nav
      aria-label="Pages"
      className="flex flex-wrap items-center justify-between gap-3 text-sm text-fg-muted"
    >
      <span>
        {total} {noun} · page {page} of {Math.max(totalPages, 1)}
      </span>
      <span className="flex gap-2">
        <Button variant="outline" size="sm" disabled={disabled || page <= 1} onClick={() => onPage(page - 1)}>
          Previous
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled || page >= totalPages}
          onClick={() => onPage(page + 1)}
        >
          Next
        </Button>
      </span>
    </nav>
  );
}
