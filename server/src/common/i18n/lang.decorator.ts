import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { type Request } from 'express';
import { negotiateLanguage, type LanguageCode } from './localized-text';

/** Injects the negotiated response language (`?lang=` or `Accept-Language`). */
export const Lang = createParamDecorator((_data: unknown, ctx: ExecutionContext): LanguageCode => {
  const request = ctx.switchToHttp().getRequest<Request>();
  return negotiateLanguage(request.query.lang, request.headers['accept-language']);
});
