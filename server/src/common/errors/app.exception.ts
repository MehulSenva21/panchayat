import { HttpException, HttpStatus } from '@nestjs/common';
import { ErrorCode } from './error-codes';

export interface AppErrorBody {
  code: string;
  message: string;
  details?: unknown;
}

/**
 * Application exception carrying a stable error code. Throw this (or a helper below)
 * from services instead of the bare Nest exceptions so clients get a predictable `code`.
 */
export class AppException extends HttpException {
  constructor(status: HttpStatus, code: string, message: string, details?: unknown) {
    super({ code, message, details } satisfies AppErrorBody, status);
  }

  static notFound(entity: string, details?: unknown): AppException {
    return new AppException(HttpStatus.NOT_FOUND, ErrorCode.NOT_FOUND, `${entity} not found`, details);
  }

  static forbidden(message = 'You do not have permission to perform this action'): AppException {
    return new AppException(HttpStatus.FORBIDDEN, ErrorCode.FORBIDDEN, message);
  }

  static conflict(message: string, details?: unknown): AppException {
    return new AppException(HttpStatus.CONFLICT, ErrorCode.CONFLICT, message, details);
  }

  static badRequest(message: string, details?: unknown, code: string = ErrorCode.BAD_REQUEST): AppException {
    return new AppException(HttpStatus.BAD_REQUEST, code, message, details);
  }
}
