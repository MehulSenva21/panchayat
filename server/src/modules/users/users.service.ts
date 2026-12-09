import { HttpStatus, Injectable } from '@nestjs/common';
import { type Principal, type RequestMeta } from '../../common/auth/principal';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { type LanguageCode, resolveLocalized } from '../../common/i18n/localized-text';
import { Prisma } from '../../generated/prisma/client';
import { withActor } from '../../infrastructure/prisma/actor-transaction';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { PermissionService } from '../access/permission.service';
import { AuditService } from '../audit/audit.service';
import { ConsentService } from '../auth/consent.service';
import { OtpService } from '../auth/otp.service';
import { normalizePhone } from '../auth/phone';
import { SessionService } from '../auth/session.service';
import { ProfilePhotoService } from './profile-photo.service';
import {
  type HomePlaceDto,
  type DeleteAccountDto,
  type RecordConsentDto,
  type RegisterDeviceDto,
  type UpdateDeviceDto,
  type UpdateProfileDto,
} from './dto/profile.dto';

const place = { select: { id: true, name: true } } as const;

/** The signed-in person's own account: profile, home place, consent, devices, erasure. */
@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly permissionService: PermissionService,
    private readonly otp: OtpService,
    private readonly consentService: ConsentService,
    private readonly photos: ProfilePhotoService,
  ) {}

  async profile(userId: string, lang: LanguageCode) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: {
        homePanchayat: {
          select: {
            id: true,
            name: true,
            taluka: place,
            district: place,
            state: { select: { id: true, name: true, country: place } },
          },
        },
        homeVillage: place,
        homeWard: { select: { id: true, number: true, name: true } },
        homeLocality: place,
        roleAssignments: {
          where: { revokedAt: null },
          select: {
            id: true,
            role: true,
            scopeLevel: true,
            scopeKey: true,
            departmentId: true,
            state: { select: { name: true } },
            district: { select: { name: true } },
            taluka: { select: { name: true } },
            gramPanchayat: { select: { name: true } },
          },
        },
        avatarFile: { select: { createdAt: true, scanStatus: true, deletedAt: true } },
      },
    });
    const named = (p: { id: string; name: unknown } | null) =>
      p ? { id: p.id, name: resolveLocalized(p.name, lang) } : null;
    return {
      id: user.id,
      phone: user.phone,
      fullName: user.fullName,
      email: user.email,
      gender: user.gender,
      preferredLanguageCode: user.preferredLanguageCode,
      home: {
        /** The address chain of the home place (from its Gram Panchayat); null without a home. */
        country: named(user.homePanchayat?.state.country ?? null),
        state: named(user.homePanchayat?.state ?? null),
        district: named(user.homePanchayat?.district ?? null),
        taluka: named(user.homePanchayat?.taluka ?? null),
        gramPanchayat: named(
          user.homePanchayat ? { id: user.homePanchayat.id, name: user.homePanchayat.name } : null,
        ),
        village: named(user.homeVillage),
        ward: user.homeWard
          ? {
              id: user.homeWard.id,
              number: user.homeWard.number,
              name: resolveLocalized(user.homeWard.name, lang),
            }
          : null,
        locality: named(user.homeLocality),
      },
      addressLine: user.addressLine,
      pinCode: user.pinCode,
      /** There is no email verification yet: an address is never treated as verified. */
      emailVerified: false,
      /** Present when there is a photo; fetch it from GET /citizen/me/photo (`updatedAt` changes with it). */
      photo:
        user.avatarFile && user.avatarFile.scanStatus === 'CLEAN' && !user.avatarFile.deletedAt
          ? { updatedAt: user.avatarFile.createdAt }
          : null,
      roles: user.roleAssignments.map(({ state, district, taluka, gramPanchayat, ...role }) => {
        const scope = gramPanchayat ?? taluka ?? district ?? state;
        return { ...role, scopeName: scope ? resolveLocalized(scope.name, lang) : null };
      }),
      createdAt: user.createdAt,
    };
  }

  async updateProfile(principal: Principal, dto: UpdateProfileDto, lang: LanguageCode, meta: RequestMeta) {
    const data: Prisma.UserUncheckedUpdateInput = {};
    if (dto.fullName !== undefined) data.fullName = dto.fullName;
    if (dto.email !== undefined) {
      data.email = dto.email?.trim().toLowerCase() ?? null;
      if (data.email) await this.requireEmailFree(data.email, principal.userId);
    }
    if (dto.addressLine !== undefined) data.addressLine = dto.addressLine;
    if (dto.pinCode !== undefined) data.pinCode = dto.pinCode;
    if (dto.gender !== undefined) data.gender = dto.gender;
    if (dto.preferredLanguageCode !== undefined) {
      const language = await this.prisma.language.findUnique({ where: { code: dto.preferredLanguageCode } });
      if (!language?.isEnabled) throw AppException.badRequest('This language is not available');
      data.preferredLanguageCode = language.code;
    }
    if (dto.home !== undefined) {
      const current = await this.prisma.user.findUnique({
        where: { id: principal.userId },
        select: { homeVillageId: true },
      });
      Object.assign(data, await this.homePlace(dto.home, current ?? undefined));
    }

    try {
      await this.prisma.user.update({ where: { id: principal.userId }, data });
    } catch (error) {
      // Two accounts claiming the same address at the same moment: the unique index decides.
      if (isUniqueViolation(error, 'email')) throw this.emailInUse();
      throw error;
    }
    if (dto.home !== undefined) await this.permissionService.invalidate(); // citizen state may change
    await this.audit.record(
      {
        actorId: principal.userId,
        action: 'users.profile-update',
        entityType: 'User',
        entityId: principal.userId,
        changes: { fields: Object.keys(data) },
      },
      meta,
    );
    return this.profile(principal.userId, lang);
  }

  private async requireEmailFree(email: string, userId: string): Promise<void> {
    const taken = await this.prisma.user.count({ where: { email, deletedAt: null, id: { not: userId } } });
    if (taken > 0) throw this.emailInUse();
  }

  private emailInUse(): AppException {
    return new AppException(
      HttpStatus.CONFLICT,
      ErrorCode.EMAIL_IN_USE,
      'This email address is already used by another account',
    );
  }

  /** Completes the home place from the most specific level given; the database checks consistency. */
  private async homePlace(
    home: HomePlaceDto,
    current?: { homeVillageId: string | null },
  ): Promise<Prisma.UserUncheckedUpdateInput> {
    if (home.gramPanchayatId === null) {
      return { homePanchayatId: null, homeVillageId: null, homeWardId: null, homeLocalityId: null };
    }
    // Chosen by village (Country → State → District → Taluka → Village): the home Panchayat is the
    // village's own; a village not yet linked to a Gram Panchayat cannot be a home place.
    let gramPanchayatId = home.gramPanchayatId;
    if (gramPanchayatId === undefined) {
      if (!home.villageId) {
        throw AppException.badRequest(
          'Choose your village or Gram Panchayat',
          undefined,
          ErrorCode.VALIDATION_FAILED,
        );
      }
      const village = await this.prisma.village.findUnique({
        where: { id: home.villageId },
        select: { gramPanchayatId: true },
      });
      if (!village?.gramPanchayatId) throw this.placeNotInPanchayat('Village');
      gramPanchayatId = village.gramPanchayatId;
    }
    // Only onboarded Panchayats (the whole chain active) can be a home place.
    const visible = await this.prisma.gramPanchayat.count({
      where: {
        id: gramPanchayatId,
        isActive: true,
        state: { isActive: true, country: { isActive: true } },
        district: { isActive: true },
        taluka: { isActive: true },
      },
    });
    if (visible === 0) throw this.placeNotInPanchayat('Gram Panchayat');
    let villageId = home.villageId ?? null;
    let wardId = home.wardId ?? null;
    if (villageId && villageId !== current?.homeVillageId) {
      // A newly chosen village must be active; a deactivated one already on the profile is kept.
      const active = await this.prisma.village.count({
        where: { id: villageId, gramPanchayatId: gramPanchayatId, isActive: true },
      });
      if (active === 0) throw this.placeNotInPanchayat('Village');
    }
    const localityId = home.localityId ?? null;
    if (localityId) {
      const locality = await this.prisma.locality.findFirst({
        where: { id: localityId, gramPanchayatId: gramPanchayatId, isActive: true },
        select: { villageId: true, wardId: true },
      });
      if (!locality) throw this.placeNotInPanchayat('Locality');
      villageId ??= locality.villageId;
      wardId ??= locality.wardId;
    }
    if (wardId && !villageId) {
      const ward = await this.prisma.ward.findFirst({
        where: { id: wardId, gramPanchayatId: gramPanchayatId },
        select: { villageId: true },
      });
      if (!ward) throw this.placeNotInPanchayat('Ward');
      villageId = ward.villageId;
    }
    return {
      homePanchayatId: gramPanchayatId,
      homeVillageId: villageId,
      homeWardId: wardId,
      homeLocalityId: localityId,
    };
  }

  private placeNotInPanchayat(what: string): AppException {
    return AppException.badRequest(
      what === 'Gram Panchayat'
        ? 'This Gram Panchayat is not available'
        : `${what} is not part of this Gram Panchayat`,
      undefined,
      ErrorCode.INVALID_REFERENCE,
    );
  }

  // ----- consent ----------------------------------------------------------------------

  /** Latest decision per purpose (the full ledger is kept). */
  async consents(userId: string) {
    const rows = await this.prisma.consent.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      distinct: ['purpose'],
      select: { purpose: true, version: true, granted: true, createdAt: true },
    });
    return rows;
  }

  /** Required legal documents this person still has to accept (new version, or withdrawn). */
  async outstandingConsents(userId: string) {
    return { outstanding: await this.consentService.outstanding(userId) };
  }

  async recordConsent(principal: Principal, dto: RecordConsentDto, meta: RequestMeta) {
    this.consentService.assertCurrentVersions([dto]);
    const consent = await this.prisma.$transaction(async (tx) => {
      const row = await tx.consent.create({
        data: {
          userId: principal.userId,
          purpose: dto.purpose,
          version: dto.version,
          granted: dto.granted,
          ipAddress: meta.ipAddress,
        },
        select: { purpose: true, version: true, granted: true, createdAt: true },
      });
      await this.audit.record(
        {
          actorId: principal.userId,
          action: dto.granted ? 'users.consent-grant' : 'users.consent-withdraw',
          entityType: 'User',
          entityId: principal.userId,
          changes: { purpose: dto.purpose, version: dto.version },
        },
        meta,
        tx,
      );
      if (dto.purpose === 'PUSH_NOTIFICATIONS' && !dto.granted) {
        await tx.notificationSettings.upsert({
          where: { userId: principal.userId },
          create: { userId: principal.userId, pushEnabled: false },
          update: { pushEnabled: false },
        });
      }
      return row;
    });
    return consent;
  }

  // ----- devices (FCM tokens) ---------------------------------------------------------

  async devices(userId: string) {
    const rows = await this.prisma.deviceToken.findMany({
      where: { userId, invalidatedAt: null },
      orderBy: { lastSeenAt: 'desc' },
      select: {
        id: true,
        token: true,
        platform: true,
        appVersion: true,
        languageCode: true,
        pushEnabled: true,
        lastSeenAt: true,
      },
    });
    // The token is a credential for sending pushes: show only its end.
    return rows.map(({ token, ...rest }) => ({ ...rest, tokenSuffix: token.slice(-8) }));
  }

  /** Registers (or re-registers) this app installation; a token moves with the person signed in. */
  async registerDevice(principal: Principal, dto: RegisterDeviceDto) {
    const languageCode =
      dto.languageCode ??
      (await this.prisma.user.findUniqueOrThrow({ where: { id: principal.userId } })).preferredLanguageCode;
    const values = {
      userId: principal.userId,
      sessionId: principal.sessionId,
      platform: dto.platform,
      appVersion: dto.appVersion ?? null,
      languageCode,
      pushEnabled: true,
      invalidatedAt: null,
      lastErrorCode: null,
      lastSeenAt: new Date(),
    };
    const device = await this.prisma.deviceToken.upsert({
      where: { token: dto.token },
      create: { token: dto.token, ...values },
      update: values,
      select: {
        id: true,
        platform: true,
        appVersion: true,
        languageCode: true,
        pushEnabled: true,
        lastSeenAt: true,
      },
    });
    return device;
  }

  async updateDevice(userId: string, id: string, dto: UpdateDeviceDto) {
    const device = await this.prisma.deviceToken.findFirst({ where: { id, userId } });
    if (!device) throw AppException.notFound('Device');
    return this.prisma.deviceToken.update({
      where: { id },
      data: {
        ...(dto.pushEnabled !== undefined && device.invalidatedAt === null
          ? { pushEnabled: dto.pushEnabled }
          : {}),
        ...(dto.languageCode !== undefined ? { languageCode: dto.languageCode } : {}),
      },
      select: {
        id: true,
        platform: true,
        appVersion: true,
        languageCode: true,
        pushEnabled: true,
        lastSeenAt: true,
      },
    });
  }

  async removeDevice(userId: string, id: string): Promise<void> {
    const { count } = await this.prisma.deviceToken.deleteMany({ where: { id, userId } });
    if (count === 0) throw AppException.notFound('Device');
  }

  // ----- erasure (DPDP Act right to erasure) ------------------------------------------

  /**
   * Anonymises the account: personal fields cleared, phone replaced by a tombstone (so the number
   * can register again as a new account), sign-ins, devices and notification settings removed,
   * roles revoked. Complaints and other records stay, linked to the anonymous account; the consent
   * ledger stays as evidence.
   */
  /** Sends a one-time code that only confirms deleting this account (not usable for sign-in). */
  async requestDeletionCode(principal: Principal, language: string, meta: RequestMeta) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: principal.userId } });
    const sent = await this.otp.request(user.phone, language, meta, 'account-deletion');
    await this.audit.record(
      { actorId: user.id, action: 'users.erase-code-sent', entityType: 'User', entityId: user.id },
      meta,
    );
    return sent;
  }

  async deleteAccount(principal: Principal, dto: DeleteAccountDto, meta: RequestMeta): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: principal.userId } });
    if (normalizePhone(dto.confirmPhone) !== user.phone) {
      throw AppException.badRequest('The mobile number does not match this account');
    }
    // Fresh proof of the phone: a stolen session alone cannot delete the account.
    await this.otp.verify(user.phone, dto.code, meta, 'account-deletion');
    await this.otp.consume(user.phone, 'account-deletion');
    const now = new Date();
    const photo = await withActor(
      this.prisma,
      { actorId: user.id, requestId: meta.requestId },
      async (tx) => {
        await tx.roleAssignment.updateMany({
          where: { userId: user.id, revokedAt: null },
          data: { revokedAt: now, revokedById: user.id, revokeReason: 'Account deleted by its owner' },
        });
        await tx.permissionGrant.updateMany({
          where: { userId: user.id, revokedAt: null },
          data: { revokedAt: now, revokedById: user.id },
        });
        await tx.deviceToken.deleteMany({ where: { userId: user.id } });
        await tx.session.updateMany({
          where: { userId: user.id, revokedAt: null },
          data: { revokedAt: now, revokedReason: 'account_deleted' },
        });
        await tx.notificationSubscription.deleteMany({ where: { userId: user.id } });
        await tx.notificationPreference.deleteMany({ where: { userId: user.id } });
        await tx.notificationSettings.deleteMany({ where: { userId: user.id } });
        const removedPhoto = await this.photos.detach(tx, user.id);
        await tx.user.update({
          where: { id: user.id },
          data: {
            phone: `erased:${user.id.replace(/-/g, '')}`,
            phoneVerifiedAt: null,
            fullName: null,
            email: null,
            gender: null,
            homePanchayatId: null,
            homeVillageId: null,
            homeWardId: null,
            homeLocalityId: null,
            addressLine: null,
            pinCode: null,
            status: 'DELETED',
            deletedAt: now,
          },
        });
        await this.audit.record(
          { actorId: user.id, action: 'users.erase', entityType: 'User', entityId: user.id },
          meta,
          tx,
        );
        return removedPhoto;
      },
    );
    if (photo) await this.photos.removeBytes(photo.storageKey);
    await this.permissionService.invalidate();
  }
}

/** A unique-index violation on `field` (Prisma P2002), however the driver adapter reports the target. */
function isUniqueViolation(error: unknown, field: string): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false;
  return JSON.stringify(error.meta ?? {}).includes(field);
}
