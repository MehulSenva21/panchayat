import { type ConsentPurpose } from '../../generated/prisma/enums';

export interface RequiredConsent {
  purpose: ConsentPurpose;
  version: string;
}

export interface ConsentDecision {
  purpose: ConsentPurpose;
  version: string;
  granted: boolean;
}

/**
 * Required documents not covered: no decision, the latest decision is a withdrawal, or it accepted
 * another version. `latest` holds the most recent decision per purpose; `offered` (optional) are
 * acceptances sent with the current request, which count as given.
 */
export function outstandingConsents(
  required: RequiredConsent[],
  latest: ConsentDecision[],
  offered: ConsentDecision[] = [],
): RequiredConsent[] {
  const accepted = (r: RequiredConsent, d: ConsentDecision | undefined) =>
    d !== undefined && d.granted && d.version === r.version;
  return required.filter(
    (r) =>
      !accepted(
        r,
        latest.find((d) => d.purpose === r.purpose),
      ) && !offered.some((d) => d.purpose === r.purpose && accepted(r, d)),
  );
}
