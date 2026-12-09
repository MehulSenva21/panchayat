import { GENDERS } from '@gp/types';
import { z } from './zod';
import { otpCodeSchema, phoneSchema } from './auth';

/** Same normalisation as the API: Unicode NFC, trimmed (Gujarati names compare equal). */
const nfc = (value: string) => value.normalize('NFC').trim();

/** HomePlaceDto: a Panchayat (or null to clear) and optionally a village, ward and locality in it. */
/**
 * The home place: a Gram Panchayat (null clears the home), or only a village, whose Gram Panchayat
 * then becomes the home Panchayat (the API derives it).
 */
export const homePlaceSchema = z
  .object({
    gramPanchayatId: z.uuid().nullable().optional(),
    villageId: z.uuid().optional(),
    wardId: z.uuid().optional(),
    localityId: z.uuid().optional(),
  })
  .refine((home) => home.gramPanchayatId !== undefined || home.villageId !== undefined, {
    message: 'Choose a village or a Gram Panchayat',
  });

/** UpdateProfileDto (PATCH /citizen/me). Every field is optional; null clears it. */
export const updateProfileSchema = z.object({
  fullName: z.string().transform(nfc).pipe(z.string().min(1, 'Enter your name').max(150)).optional(),
  email: z.email('Enter a valid email address').max(254).nullable().optional(),
  gender: z.enum(GENDERS).nullable().optional(),
  preferredLanguageCode: z
    .string()
    .regex(/^[a-z]{2,3}$/)
    .optional(),
  home: homePlaceSchema.optional(),
  addressLine: z
    .string()
    .transform(nfc)
    .pipe(z.string().min(1, 'Enter your address, or leave it empty').max(300))
    .nullable()
    .optional(),
  pinCode: z
    .string()
    .regex(/^[1-9][0-9]{5}$/, 'Enter a six-digit PIN code')
    .nullable()
    .optional(),
});

/** Profile photo upload (PUT /citizen/me/photo): the API reads the type from the content itself. */
export const PROFILE_PHOTO = {
  maxBytes: 5 * 1024 * 1024,
  types: ['image/jpeg', 'image/png', 'image/webp'],
  /** For <input accept>. */
  accept: 'image/jpeg,image/png,image/webp',
} as const;

/**
 * DELETE /citizen/me: the person retypes their number and enters the code sent by
 * POST /citizen/me/deletion-code (a sign-in code is refused by the API).
 */
export const deleteAccountSchema = z.object({
  confirmPhone: phoneSchema,
  code: otpCodeSchema,
});

export type HomePlaceInput = z.infer<typeof homePlaceSchema>;
export type UpdateProfileInput = z.input<typeof updateProfileSchema>;
export type UpdateProfileOutput = z.output<typeof updateProfileSchema>;
export type DeleteAccountInput = z.infer<typeof deleteAccountSchema>;
