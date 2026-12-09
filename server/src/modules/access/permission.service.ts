import { Inject, Injectable } from '@nestjs/common';
import type Redis from 'ioredis';
import { AppException } from '../../common/errors/app.exception';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { REDIS } from '../../infrastructure/redis/redis.module';
import {
  computeEffectivePermissions,
  EffectivePermissions,
  type EffectivePermissionsData,
} from './effective-permissions';
import { type Place, placeOfScopeNode, type ScopeLevel, type ScopeRef } from './scope';

const CACHE_TTL_SECONDS = 60;
const VERSION_KEY = 'rbac:version';

/**
 * Resolves a user's effective permissions from role_assignments, role_permissions (platform
 * defaults + state overrides) and permission_grants. Results are cached in Redis for a minute;
 * every RBAC change bumps a version so the cache is never stale after a change made here.
 */
@Injectable()
export class PermissionService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async forUser(userId: string): Promise<EffectivePermissions> {
    const version = (await this.redis.get(VERSION_KEY)) ?? '0';
    const cacheKey = `rbac:perm:${version}:${userId}`;
    const cached = await this.redis.get(cacheKey);
    if (cached) return new EffectivePermissions(JSON.parse(cached) as EffectivePermissionsData);

    const data = await this.load(userId);
    await this.redis.set(cacheKey, JSON.stringify(data), 'EX', CACHE_TTL_SECONDS);
    return new EffectivePermissions(data);
  }

  /** Call after any change to roles, grants or role permissions. */
  async invalidate(): Promise<void> {
    await this.redis.incr(VERSION_KEY);
  }

  private async load(userId: string): Promise<EffectivePermissionsData> {
    const now = new Date();
    const [user, assignments, grants] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { homePanchayat: { select: { stateId: true } } },
      }),
      this.prisma.roleAssignment.findMany({
        where: { userId, revokedAt: null },
        select: {
          role: true,
          scopeLevel: true,
          stateId: true,
          districtId: true,
          talukaId: true,
          gramPanchayatId: true,
          departmentId: true,
          district: { select: { stateId: true } },
          taluka: { select: { stateId: true } },
          gramPanchayat: { select: { stateId: true } },
        },
      }),
      this.prisma.permissionGrant.findMany({
        where: { userId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        select: {
          permission: true,
          scopeLevel: true,
          stateId: true,
          districtId: true,
          talukaId: true,
          gramPanchayatId: true,
        },
      }),
    ]);
    const villagerStateId = user?.homePanchayat?.stateId ?? null;

    const assignmentInputs = assignments.map((a) => ({
      role: a.role,
      scope: {
        level: a.scopeLevel,
        id: a.stateId ?? a.districtId ?? a.talukaId ?? a.gramPanchayatId ?? null,
        ...(a.departmentId ? { departmentId: a.departmentId } : {}),
      } satisfies ScopeRef,
      stateId: a.stateId ?? a.district?.stateId ?? a.taluka?.stateId ?? a.gramPanchayat?.stateId ?? null,
    }));
    const states = [
      ...new Set(
        [villagerStateId, ...assignmentInputs.map((a) => a.stateId)].filter((s): s is string => s !== null),
      ),
    ];
    const rolePermissions = await this.prisma.rolePermission.findMany({
      where: {
        role: { in: [...new Set([...assignments.map((a) => a.role), 'VILLAGER' as const])] },
        OR: [{ stateId: null }, { stateId: { in: states } }],
      },
      select: { role: true, permissionKey: true, stateId: true, effect: true },
    });

    return computeEffectivePermissions(
      assignmentInputs,
      villagerStateId,
      rolePermissions,
      grants.map((g) => ({
        permission: g.permission,
        scope: {
          level: g.scopeLevel,
          id: g.stateId ?? g.districtId ?? g.talukaId ?? g.gramPanchayatId ?? null,
        },
      })),
    );
  }

  /** Ancestry of a scope node (404 when it does not exist). */
  async placeOfScope(level: ScopeLevel, id: string | null): Promise<Place> {
    switch (level) {
      case 'NATIONAL':
        return {};
      case 'STATE': {
        const state = await this.prisma.state.findUnique({ where: { id: id ?? '' }, select: { id: true } });
        if (!state) throw AppException.notFound('State');
        return placeOfScopeNode(level, id, {});
      }
      case 'DISTRICT': {
        const d = await this.prisma.district.findUnique({
          where: { id: id ?? '' },
          select: { stateId: true },
        });
        if (!d) throw AppException.notFound('District');
        return placeOfScopeNode(level, id, d);
      }
      case 'TALUKA': {
        const t = await this.prisma.taluka.findUnique({
          where: { id: id ?? '' },
          select: { stateId: true, districtId: true },
        });
        if (!t) throw AppException.notFound('Taluka');
        return placeOfScopeNode(level, id, t);
      }
      case 'PANCHAYAT':
        return this.placeOfPanchayat(id ?? '');
    }
  }

  async placeOfPanchayat(gramPanchayatId: string): Promise<Place> {
    const gp = await this.prisma.gramPanchayat.findUnique({
      where: { id: gramPanchayatId },
      select: { id: true, stateId: true, districtId: true, talukaId: true },
    });
    if (!gp) throw AppException.notFound('Gram Panchayat');
    return { stateId: gp.stateId, districtId: gp.districtId, talukaId: gp.talukaId, gramPanchayatId: gp.id };
  }
}
