import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { AppConfigService } from '../../config/app-config.service';
import { type ConsentPurpose } from '../../generated/prisma/enums';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { outstandingConsents, type ConsentDecision, type RequiredConsent } from './consent-rules';

/**
 * The legal documents every account must have accepted at their current versions (TERMS_VERSION and
 * PRIVACY_POLICY_VERSION), checked against the append-only consent ledger. Raising a version makes
 * everyone accept again at their next sign-in.
 */
@Injectable()
export class ConsentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
  ) {}

  required(): RequiredConsent[] {
    return [
      { purpose: 'TERMS_OF_SERVICE', version: this.config.get('TERMS_VERSION') },
      { purpose: 'PRIVACY_POLICY', version: this.config.get('PRIVACY_POLICY_VERSION') },
    ];
  }

  /** Required documents the person has not accepted at the current version (or later withdrew). */
  async outstanding(userId: string): Promise<RequiredConsent[]> {
    const required = this.required();
    const latest = await this.prisma.consent.findMany({
      where: { userId, purpose: { in: required.map((r) => r.purpose) } },
      orderBy: { createdAt: 'desc' },
      distinct: ['purpose'],
      select: { purpose: true, version: true, granted: true },
    });
    return outstandingConsents(required, latest);
  }

  /** Refuses acceptance of a required document at any version other than the current one. */
  assertCurrentVersions(decisions: ConsentDecision[] | undefined): void {
    const required = this.required();
    const stale = (decisions ?? []).filter((d) => {
      const current = required.find((r) => r.purpose === d.purpose);
      return d.granted && current !== undefined && d.version !== current.version;
    });
    if (stale.length > 0) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        ErrorCode.CONSENT_VERSION_OUTDATED,
        'This is not the current version of the document; please read and accept the current one',
        { current: required.filter((r) => stale.some((s) => s.purpose === r.purpose)) },
      );
    }
  }

  isRequired(purpose: ConsentPurpose): boolean {
    return this.required().some((r) => r.purpose === purpose);
  }
}
