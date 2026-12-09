import { CONSENT_PURPOSES, type ConsentDecision, type RequiredConsent } from '@gp/types';
import { z } from './zod';

export const consentPurposeSchema = z.enum(CONSENT_PURPOSES);

/** ConsentDto / RecordConsentDto of the API. */
export const consentDecisionSchema = z.object({
  purpose: consentPurposeSchema,
  version: z.string().min(1).max(32),
  granted: z.boolean(),
});

/** At most 10 decisions per request, as the API allows. */
export const consentsSchema = z.array(consentDecisionSchema).max(10);

/**
 * The decisions to send after the person ticked "I accept" for the documents the API listed
 * (CONSENT_REQUIRED `details.required`, CONSENT_VERSION_OUTDATED `details.current` or
 * GET /public/legal/consents): exactly those purposes, at exactly those versions. Versions are
 * never chosen by the client.
 */
export function acceptConsents(required: readonly RequiredConsent[]): ConsentDecision[] {
  return required.map(({ purpose, version }) => ({ purpose, version, granted: true }));
}

export type ConsentDecisionInput = z.infer<typeof consentDecisionSchema>;
