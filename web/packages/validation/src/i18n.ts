import { SUPPORTED_LANGUAGES } from '@gp/types';
import { z } from './zod';

export const languageCodeSchema = z.enum(SUPPORTED_LANGUAGES);

/** `{ en?: string, gu?: string }` with at least one non-empty translation. */
export const localizedTextSchema = z
  .object({ en: z.string().trim().optional(), gu: z.string().trim().optional() })
  .refine((value) => Object.values(value).some((text) => text !== undefined && text !== ''), {
    message: 'Enter the text in at least one language',
  });
