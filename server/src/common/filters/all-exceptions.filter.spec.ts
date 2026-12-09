import {
  type ArgumentsHost,
  BadRequestException,
  HttpStatus,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { Prisma } from '../../generated/prisma/client';
import { AppException } from '../errors/app.exception';
import { AllExceptionsFilter } from './all-exceptions.filter';

function run(exception: unknown) {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const setHeader = jest.fn();
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ id: 'req-123' }),
      getResponse: () => ({ status, setHeader }),
    }),
  } as unknown as ArgumentsHost;
  new AllExceptionsFilter().catch(exception, host);
  const result = { status: status.mock.calls[0][0] as number, body: json.mock.calls[0][0] };
  // Not enumerable, so existing toEqual checks on { status, body } stay exact.
  return Object.defineProperty(result, 'setHeader', {
    value: setHeader,
    enumerable: false,
  }) as typeof result & {
    setHeader: jest.Mock;
  };
}

describe('AllExceptionsFilter', () => {
  beforeAll(() => jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined));

  it('keeps the code and details of an AppException', () => {
    const { status, body } = run(AppException.conflict('Duplicate', { field: 'slug' }));
    expect(status).toBe(409);
    expect(body).toEqual({
      error: { code: 'CONFLICT', message: 'Duplicate', details: { field: 'slug' }, requestId: 'req-123' },
    });
  });

  it('maps plain Nest HTTP exceptions to a stable code', () => {
    expect(run(new NotFoundException('Cannot GET /x')).body.error).toMatchObject({
      code: 'NOT_FOUND',
      message: 'Cannot GET /x',
    });
    expect(run(new ThrottlerException()).body.error.code).toBe('RATE_LIMITED');
  });

  it('states the wait of a rate-limit refusal in the Retry-After header', () => {
    const limited = run(
      new AppException(HttpStatus.TOO_MANY_REQUESTS, 'RATE_LIMITED', 'Too many', { retryAfterSeconds: 41.2 }),
    );
    expect(limited.status).toBe(429);
    expect(limited.setHeader).toHaveBeenCalledWith('Retry-After', '42');
    expect(run(AppException.badRequest('x', { retryAfterSeconds: 5 })).setHeader).not.toHaveBeenCalled();
  });

  it('maps Prisma unique violations to 409 and missing records to 404', () => {
    const unique = new Prisma.PrismaClientKnownRequestError('dup', {
      code: 'P2002',
      clientVersion: 'test',
      meta: { target: ['phone'] },
    });
    expect(run(unique)).toMatchObject({ status: 409, body: { error: { details: { fields: ['phone'] } } } });

    const missing = new Prisma.PrismaClientKnownRequestError('missing', {
      code: 'P2025',
      clientVersion: 'test',
    });
    expect(run(missing).status).toBe(404);
  });

  it('maps finance DB rules to their own code without returning the database text', () => {
    const adapterError = (originalMessage: string) =>
      new Prisma.PrismaClientKnownRequestError('db', {
        code: 'P2010',
        clientVersion: 'test',
        meta: { driverAdapterError: { cause: { originalCode: '23514', originalMessage } } },
      });
    const scheme = run(
      adapterError(
        'SCHEME_FUNDS_EXCEEDED: scheme 0193a2b4-0000-7000-8000-000000000001 has 430500.00 available, requested 500000.00',
      ),
    );
    expect(scheme.status).toBe(422);
    expect(scheme.body.error.code).toBe('SCHEME_FUNDS_EXCEEDED');
    expect(JSON.stringify(scheme.body)).not.toContain('SCHEME_FUNDS_EXCEEDED: scheme');
    const check = run(
      adapterError('new row for relation "expenses" violates check constraint "expenses_adjustment_check"'),
    );
    expect(check.body.error).toMatchObject({
      code: 'CONSTRAINT_VIOLATION',
      details: { constraint: 'expenses_adjustment_check' },
    });
    expect(JSON.stringify(check.body)).not.toContain('new row for relation');
  });

  it('maps body-parser errors without leaking parser internals', () => {
    const parseError = Object.assign(new SyntaxError('Unexpected token } in JSON at position 9'), {
      status: 400,
      type: 'entity.parse.failed',
    });
    const expected = {
      status: 400,
      body: { error: { code: 'BAD_REQUEST', message: 'Malformed JSON body', requestId: 'req-123' } },
    };
    // Raw (older adapters) and wrapped by Nest 12's Express adapter (cause = original error).
    expect(run(parseError)).toEqual(expected);
    expect(run(new BadRequestException(parseError.message, { cause: parseError }))).toEqual(expected);
  });

  it('hides unknown errors behind a generic 500', () => {
    const { status, body } = run(new Error('connection string postgres://secret leaked'));
    expect(status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(body.error).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
      requestId: 'req-123',
    });
  });

  it('logs unexpected errors without the values a database message quotes', () => {
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const error = new Prisma.PrismaClientKnownRequestError(
        'Invalid value for phone "+919812345678" in users',
        { code: 'P2000', clientVersion: 'test' },
      );
      expect(run(error).status).toBe(500);
      const text = JSON.stringify(logged.mock.calls);
      expect(text).toContain('P2000');
      expect(text).not.toContain('9812345678');
    } finally {
      logged.mockRestore();
    }
  });
});
