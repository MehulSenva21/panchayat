/**
 * Response shapes of the Gram Panchayat API (server/src/common).
 * Keep these in step with the API; they are written by hand, not generated.
 */

/** A single resource: `{ data: T }`. */
export interface ApiResponse<T> {
  data: T;
}

/** Mirrors `PageMeta` in server/src/common/dto/pagination.dto.ts. */
export interface PageMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

/** A page of resources: `{ data: T[], meta }`. */
export interface Paginated<T> {
  data: T[];
  meta: PageMeta;
}

/** Query parameters accepted by every paginated list endpoint. */
export interface PaginationQuery {
  page?: number;
  pageSize?: number;
}

/** Mirrors the error envelope written by AllExceptionsFilter. */
export interface ApiErrorBody {
  code: string;
  message: string;
  details?: unknown;
  requestId?: string;
}

export interface ApiErrorEnvelope {
  error: ApiErrorBody;
}
