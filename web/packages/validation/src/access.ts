import { ROLES } from '@gp/types';
import { phoneSchema } from './auth';
import { z } from './zod';

const nfc = (value: string) => value.normalize('NFC').trim();

export const SCOPE_LEVELS = ['NATIONAL', 'STATE', 'DISTRICT', 'TALUKA', 'PANCHAYAT'] as const;

/** Find a person by mobile number (GET /admin/users?phone=). */
export const findPersonSchema = z.object({ phone: phoneSchema });

/**
 * AppointOfficialDto (POST /admin/officials). Shape only: the API decides who may appoint whom,
 * where, and whether a name is needed (only for a number with no account).
 */
export const appointOfficialSchema = z
  .object({
    phone: phoneSchema,
    fullName: z.string().transform(nfc).pipe(z.string().min(1, 'Enter the name').max(150)).optional(),
    role: z.enum(ROLES).exclude(['VILLAGER']),
    scopeLevel: z.enum(SCOPE_LEVELS),
    scopeId: z.uuid().optional(),
    departmentId: z.uuid().optional(),
  })
  .refine((v) => (v.scopeLevel === 'NATIONAL') === (v.scopeId === undefined), {
    message: 'Choose where the role applies',
    path: ['scopeId'],
  });

/** RevokeDto (POST /admin/role-assignments/:id/revoke). */
export const revokeRoleSchema = z.object({
  reason: z.string().transform(nfc).pipe(z.string().min(3, 'Give a reason (at least 3 characters)').max(300)),
});
