import { Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { type LanguageCode, resolveLocalized } from '../../common/i18n/localized-text';
import { NotificationType } from '../../generated/prisma/enums';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import {
  type CreateSubscriptionDto,
  type NotificationPreferenceDto,
  type NotificationSettingsDto,
} from './dto/notification-settings.dto';

const MAX_SUBSCRIPTIONS = 20;
/** Security and account notices cannot be switched off. */
const LOCKED_TYPES: NotificationType[] = [NotificationType.SYSTEM];

/**
 * A person's notification choices: master push switch and quiet hours, per-type opt-outs, and the
 * places they follow in addition to their home place. The fan-out worker (notifications stage)
 * applies these when delivering.
 */
@Injectable()
export class NotificationPreferencesService {
  constructor(private readonly prisma: PrismaService) {}

  async settings(userId: string) {
    const row = await this.prisma.notificationSettings.findUnique({ where: { userId } });
    return {
      pushEnabled: row?.pushEnabled ?? true,
      quietHoursStart: row?.quietHoursStart ?? null,
      quietHoursEnd: row?.quietHoursEnd ?? null,
    };
  }

  async updateSettings(userId: string, dto: NotificationSettingsDto) {
    if ((dto.quietHoursStart === null) !== (dto.quietHoursEnd === null)) {
      throw AppException.badRequest(
        'Set both quiet-hour times or neither',
        undefined,
        ErrorCode.VALIDATION_FAILED,
      );
    }
    if (dto.quietHoursStart !== null && dto.quietHoursStart === dto.quietHoursEnd) {
      throw AppException.badRequest(
        'Quiet hours must start and end at different times',
        undefined,
        ErrorCode.VALIDATION_FAILED,
      );
    }
    const data = {
      pushEnabled: dto.pushEnabled,
      quietHoursStart: dto.quietHoursStart,
      quietHoursEnd: dto.quietHoursEnd,
    };
    await this.prisma.notificationSettings.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
    });
    return this.settings(userId);
  }

  /** Every notification type with the person's choice (default: on). */
  async preferences(userId: string) {
    const rows = await this.prisma.notificationPreference.findMany({ where: { userId } });
    return Object.values(NotificationType).map((type) => {
      const row = rows.find((r) => r.type === type);
      return {
        type,
        pushEnabled: row?.pushEnabled ?? true,
        inAppEnabled: row?.inAppEnabled ?? true,
        locked: LOCKED_TYPES.includes(type),
      };
    });
  }

  async updatePreference(userId: string, type: NotificationType, dto: NotificationPreferenceDto) {
    const inAppEnabled = dto.inAppEnabled ?? true;
    if (LOCKED_TYPES.includes(type) && (!dto.pushEnabled || !inAppEnabled)) {
      throw AppException.badRequest('Security and account notices cannot be switched off');
    }
    await this.prisma.notificationPreference.upsert({
      where: { userId_type: { userId, type } },
      create: { userId, type, pushEnabled: dto.pushEnabled, inAppEnabled },
      update: { pushEnabled: dto.pushEnabled, inAppEnabled },
    });
    return (await this.preferences(userId)).find((p) => p.type === type);
  }

  async subscriptions(userId: string, lang: LanguageCode) {
    const rows = await this.prisma.notificationSubscription.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      include: {
        gramPanchayat: { select: { name: true } },
        village: { select: { name: true } },
        ward: { select: { number: true, name: true } },
        locality: { select: { name: true } },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      level: r.level,
      gramPanchayat: { id: r.gramPanchayatId, name: resolveLocalized(r.gramPanchayat.name, lang) },
      village: r.villageId ? { id: r.villageId, name: resolveLocalized(r.village?.name, lang) } : null,
      ward: r.wardId
        ? { id: r.wardId, number: r.ward?.number, name: resolveLocalized(r.ward?.name, lang) }
        : null,
      locality: r.localityId ? { id: r.localityId, name: resolveLocalized(r.locality?.name, lang) } : null,
      createdAt: r.createdAt,
    }));
  }

  async subscribe(userId: string, dto: CreateSubscriptionDto, lang: LanguageCode) {
    const target = await this.resolveTarget(dto);
    const count = await this.prisma.notificationSubscription.count({ where: { userId } });
    if (count >= MAX_SUBSCRIPTIONS)
      throw AppException.badRequest(`You can follow at most ${MAX_SUBSCRIPTIONS} places`);
    const targetKey = `${dto.level}:${dto.placeId}`;
    const existing = await this.prisma.notificationSubscription.findUnique({
      where: { userId_targetKey: { userId, targetKey } },
    });
    const id =
      existing?.id ??
      (
        await this.prisma.notificationSubscription.create({
          data: { userId, level: dto.level, targetKey, ...target },
        })
      ).id;
    return (await this.subscriptions(userId, lang)).find((s) => s.id === id);
  }

  async unsubscribe(userId: string, id: string): Promise<void> {
    const { count } = await this.prisma.notificationSubscription.deleteMany({ where: { id, userId } });
    if (count === 0) throw AppException.notFound('Subscription');
  }

  /** The place with its Panchayat, village and ward, as the database consistency rules expect. */
  private async resolveTarget(dto: CreateSubscriptionDto) {
    switch (dto.level) {
      case 'PANCHAYAT': {
        const gp = await this.prisma.gramPanchayat.findUnique({
          where: { id: dto.placeId },
          select: { id: true },
        });
        if (!gp) throw AppException.notFound('Gram Panchayat');
        return { gramPanchayatId: gp.id, villageId: null, wardId: null, localityId: null };
      }
      case 'VILLAGE': {
        const v = await this.prisma.village.findUnique({
          where: { id: dto.placeId },
          select: { id: true, gramPanchayatId: true },
        });
        if (!v) throw AppException.notFound('Village');
        // Notices are sent by a Panchayat: a village not yet linked to one has none to follow.
        if (!v.gramPanchayatId) throw AppException.notFound('Village');
        return { gramPanchayatId: v.gramPanchayatId, villageId: v.id, wardId: null, localityId: null };
      }
      case 'WARD': {
        const w = await this.prisma.ward.findUnique({
          where: { id: dto.placeId },
          select: { id: true, gramPanchayatId: true, villageId: true },
        });
        if (!w) throw AppException.notFound('Ward');
        return { gramPanchayatId: w.gramPanchayatId, villageId: w.villageId, wardId: w.id, localityId: null };
      }
      case 'LOCALITY': {
        const l = await this.prisma.locality.findUnique({
          where: { id: dto.placeId },
          select: { id: true, gramPanchayatId: true, villageId: true, wardId: true },
        });
        if (!l) throw AppException.notFound('Locality');
        return {
          gramPanchayatId: l.gramPanchayatId,
          villageId: l.villageId,
          wardId: l.wardId,
          localityId: l.id,
        };
      }
    }
  }
}
