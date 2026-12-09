import { HttpStatus, Injectable } from '@nestjs/common';
import { type RequestMeta } from '../../common/auth/principal';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { type RequiredConsent } from '../auth/consent-rules';
import { ConsentService } from '../auth/consent.service';
import { type StaffVerifyOtpDto } from '../auth/dto/auth.dto';
import { OtpService } from '../auth/otp.service';
import { maskPhone, normalizePhone } from '../auth/phone';
import { type IssuedTokens, SessionService } from '../auth/session.service';
import { PermissionService } from './permission.service';

export interface StaffSignInResult extends Omit<IssuedTokens, 'sessionId'> {
  user: { id: string; phone: string; fullName: string | null; preferredLanguageCode: string };
  /**
   * Legal documents this official has not accepted at their current version. Until they are
   * accepted (POST /citizen/me/consents, as this signed-in person), /admin endpoints answer 403
   * CONSENT_REQUIRED.
   */
  consentsRequired: RequiredConsent[];
}

/**
 * Sign-in for the administration website. Unlike POST /auth/otp/verify it never creates an
 * account and takes no consents: only an existing, active account holding a permission above its
 * own records gets a session. Everyone else (unknown number, suspended, citizen) receives the same
 * 403 NO_ADMIN_ACCESS. The code is used up either way, so it cannot then register the number
 * through the citizen sign-in.
 */
@Injectable()
export class StaffSignInService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly sessions: SessionService,
    private readonly consents: ConsentService,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
  ) {}

  async verify(dto: StaffVerifyOtpDto, meta: RequestMeta): Promise<StaffSignInResult> {
    const phone = normalizePhone(dto.phone);
    if (!phone) {
      throw AppException.badRequest('Enter a valid mobile number', undefined, ErrorCode.INVALID_PHONE);
    }
    await this.otp.verify(phone, dto.code, meta);
    await this.otp.consume(phone);

    const user = await this.prisma.user.findUnique({ where: { phone } });
    const staff =
      user !== null && user.status === 'ACTIVE' && (await this.permissions.forUser(user.id)).isStaff();
    if (!user || !staff) {
      await this.audit.record(
        {
          actorId: null,
          action: 'auth.staff-sign-in-refused',
          entityType: 'User',
          entityId: user?.id ?? null,
          changes: { phone: maskPhone(phone) },
        },
        meta,
      );
      throw new AppException(
        HttpStatus.FORBIDDEN,
        ErrorCode.NO_ADMIN_ACCESS,
        'This number has no administrative access',
      );
    }

    const now = new Date();
    await this.prisma.user.update({
      where: { id: user.id },
      data: { phoneVerifiedAt: now, lastLoginAt: now },
    });
    await this.audit.record(
      {
        actorId: user.id,
        action: 'auth.staff-sign-in',
        entityType: 'User',
        entityId: user.id,
        changes: { phone: maskPhone(phone) },
      },
      meta,
    );
    const { sessionId: _sessionId, ...tokens } = await this.sessions.start(
      user.id,
      'STAFF_OTP',
      dto.device ?? {},
      meta,
    );
    return {
      ...tokens,
      user: {
        id: user.id,
        phone: user.phone,
        fullName: user.fullName,
        preferredLanguageCode: user.preferredLanguageCode,
      },
      consentsRequired: await this.consents.outstanding(user.id),
    };
  }
}
