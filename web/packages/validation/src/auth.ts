import { z } from './zod';
import { consentsSchema } from './consent';

/**
 * Mobile number as typed by the user. Only a shape check: the API does the real check
 * (libphonenumber, Indian numbers may omit +91) and answers INVALID_PHONE if it fails.
 */
export const phoneSchema = z
  .string()
  .trim()
  .min(6)
  .max(20)
  .regex(/^\+?[\d\s()-]+$/, 'Enter a valid mobile number');

/** Six-digit one-time code (VerifyOtpDto.code). */
export const otpCodeSchema = z.string().regex(/^\d{6}$/, 'Code must be 6 digits');

export const requestOtpSchema = z.object({ phone: phoneSchema });
export const verifyOtpSchema = z.object({
  phone: phoneSchema,
  code: otpCodeSchema,
  /** Sent on the retry after CONSENT_REQUIRED (VerifyOtpDto.consents). */
  consents: consentsSchema.optional(),
});

export type RequestOtpInput = z.infer<typeof requestOtpSchema>;
export type VerifyOtpInput = z.infer<typeof verifyOtpSchema>;
