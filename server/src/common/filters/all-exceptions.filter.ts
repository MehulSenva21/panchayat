import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { type Request, type Response } from 'express';
import { Prisma } from '../../generated/prisma/client';
import { checkConstraintName, mapDbRuleMessage } from '../../modules/finance/finance-errors';
import { ErrorCode } from '../errors/error-codes';
import { safeError } from '../errors/safe-error';

interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}

/** Shape of `meta` on errors raised through the pg driver adapter (Prisma 7). */
interface DriverAdapterMeta {
  driverAdapterError?: {
    cause?: { originalCode?: string; originalMessage?: string; constraint?: { index?: string } };
  };
}

const STATUS_TO_CODE: Record<number, string> = {
  [HttpStatus.BAD_REQUEST]: ErrorCode.BAD_REQUEST,
  [HttpStatus.UNAUTHORIZED]: ErrorCode.UNAUTHENTICATED,
  [HttpStatus.FORBIDDEN]: ErrorCode.FORBIDDEN,
  [HttpStatus.NOT_FOUND]: ErrorCode.NOT_FOUND,
  [HttpStatus.CONFLICT]: ErrorCode.CONFLICT,
  [HttpStatus.PAYLOAD_TOO_LARGE]: ErrorCode.PAYLOAD_TOO_LARGE,
  [HttpStatus.TOO_MANY_REQUESTS]: ErrorCode.RATE_LIMITED,
  [HttpStatus.SERVICE_UNAVAILABLE]: ErrorCode.SERVICE_UNAVAILABLE,
};

/**
 * Converts every thrown error into the uniform envelope
 * `{ error: { code, message, details?, requestId } }`.
 * Internal details are logged in sanitised form (safe-error.ts), never returned.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request & { id?: string }>();
    const response = http.getResponse<Response>();

    const { status, body } = this.toEnvelope(exception);
    body.error.requestId = request.id === undefined ? undefined : String(request.id);

    // Rate-limit refusals that carry their wait (OTP limits) also state it in the standard header.
    const retryAfter = (body.error.details as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds;
    if (status === Number(HttpStatus.TOO_MANY_REQUESTS) && typeof retryAfter === 'number' && retryAfter > 0) {
      response.setHeader('Retry-After', String(Math.ceil(retryAfter)));
    }

    if (status >= 500) {
      // Never the raw error: database messages quote query values (phone numbers, names).
      this.logger.error({ err: safeError(exception), requestId: body.error.requestId }, 'Unhandled error');
    }

    response.status(status).json(body);
  }

  private toEnvelope(exception: unknown): { status: number; body: ErrorEnvelope } {
    // Express / body-parser errors: Nest 12 wraps them in an HttpException whose `cause` is the
    // original error; older paths pass them through raw. Never echo the parser's message.
    const parserError = exception instanceof HttpException ? exception.cause : exception;
    const parserFailure = this.describeParserError(parserError);
    if (parserFailure) {
      return {
        status: parserFailure.status,
        body: {
          error: {
            code: STATUS_TO_CODE[parserFailure.status] ?? ErrorCode.BAD_REQUEST,
            message: parserFailure.message,
          },
        },
      };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const payload = exception.getResponse();
      if (typeof payload === 'object' && payload !== null && 'code' in payload) {
        const { code, message, details } = payload as { code: string; message: string; details?: unknown };
        return { status, body: { error: { code, message, details } } };
      }
      const message =
        typeof payload === 'string'
          ? payload
          : (((payload as { message?: unknown }).message as string | undefined) ?? exception.message);
      return {
        status,
        body: {
          error: {
            code:
              STATUS_TO_CODE[status] ?? (status >= 500 ? ErrorCode.INTERNAL_ERROR : ErrorCode.BAD_REQUEST),
            message: Array.isArray(message) ? message.join('; ') : String(message),
          },
        },
      };
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        return {
          status: HttpStatus.CONFLICT,
          body: {
            error: {
              code: ErrorCode.CONFLICT,
              message: 'A record with the same unique value already exists',
              details: { fields: (exception.meta as { target?: unknown } | undefined)?.target },
            },
          },
        };
      }
      const cause = (exception.meta as DriverAdapterMeta | undefined)?.driverAdapterError?.cause;
      const sqlState = cause?.originalCode;
      if (exception.code === 'P2003' || sqlState === '23503') {
        return {
          status: HttpStatus.BAD_REQUEST,
          body: {
            error: {
              code: ErrorCode.INVALID_REFERENCE,
              message: 'A referenced record does not exist or belongs to another Panchayat',
              details: { constraint: cause?.constraint?.index },
            },
          },
        };
      }
      if (sqlState === '23514') {
        // CHECK constraint or rule trigger. The row ("detail") is never returned: it may contain personal data.
        // Finance rules ("CODE: text") become their own error code with parsed details, never the raw text.
        const rule = mapDbRuleMessage(cause?.originalMessage);
        if (rule) {
          return {
            status: rule.status,
            body: { error: { code: rule.code, message: rule.message, details: rule.details } },
          };
        }
        // A plain CHECK constraint: only its name. Other rule triggers: their (application-written) rule text.
        const constraint = checkConstraintName(cause?.originalMessage);
        return {
          status: HttpStatus.UNPROCESSABLE_ENTITY,
          body: {
            error: {
              code: ErrorCode.CONSTRAINT_VIOLATION,
              message: 'The change breaks a data rule',
              details: constraint ? { constraint } : { rule: cause?.originalMessage },
            },
          },
        };
      }
      if (exception.code === 'P2025') {
        return {
          status: HttpStatus.NOT_FOUND,
          body: { error: { code: ErrorCode.NOT_FOUND, message: 'Record not found' } },
        };
      }
    }

    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      body: { error: { code: ErrorCode.INTERNAL_ERROR, message: 'An unexpected error occurred' } },
    };
  }

  /** Recognises body-parser / URL decoding failures (4xx errors from http-errors). */
  private describeParserError(error: unknown): { status: number; message: string } | null {
    if (typeof error !== 'object' || error === null) return null;
    const { status, type } = error as { status?: unknown; type?: unknown };
    if (typeof status !== 'number' || status < 400 || status >= 500) return null;
    if (error instanceof URIError) return { status, message: 'Malformed URL encoding' };
    switch (type) {
      case 'entity.parse.failed':
        return { status, message: 'Malformed JSON body' };
      case 'entity.too.large':
        return { status, message: 'Request body too large' };
      case 'encoding.unsupported':
      case 'charset.unsupported':
        return { status, message: 'Unsupported content encoding' };
      default:
        return typeof type === 'string' ? { status, message: 'Bad request' } : null;
    }
  }
}
