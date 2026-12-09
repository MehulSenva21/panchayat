import { HttpStatus, Injectable } from '@nestjs/common';
import { type Principal, type RequestMeta } from '../../common/auth/principal';
import { paginate } from '../../common/dto/pagination.dto';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { type LanguageCode, type LocalizedText, resolveLocalized } from '../../common/i18n/localized-text';
import { Prisma } from '../../generated/prisma/client';
import { type Tx } from '../../infrastructure/prisma/actor-transaction';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { type EffectivePermissions } from '../access/effective-permissions';
import { PermissionService } from '../access/permission.service';
import { type Place } from '../access/scope';
import { RecordImageService, type UploadedImage } from '../files/record-image.service';
import {
  type CreateDepartmentDto,
  type DepartmentLevel,
  type DepartmentListQueryDto,
  type DepartmentNameDto,
  type DepartmentOptionsQueryDto,
  type DepartmentTextDto,
  type UpdateDepartmentDto,
} from './dto/department.dto';

const PERMISSION = 'departments.manage';
const PLACE_REF = { select: { id: true, name: true } } as const;
const INCLUDE = {
  state: PLACE_REF,
  district: { select: { id: true, name: true, stateId: true } },
  taluka: { select: { id: true, name: true, stateId: true, districtId: true } },
  createdBy: { select: { id: true, fullName: true } },
  mergedInto: { select: { id: true, code: true, name: true } },
} as const;

type DepartmentRow = Prisma.DepartmentGetPayload<{ include: typeof INCLUDE }>;

function localized(input: DepartmentNameDto | DepartmentTextDto): LocalizedText {
  const out: LocalizedText = {};
  if (input.en) out.en = input.en;
  if (input.gu) out.gu = input.gu;
  return out;
}

function nameOf(input: DepartmentNameDto): LocalizedText {
  const name = localized(input);
  if (!name.en && !name.gu) {
    throw AppException.badRequest(
      'Enter the name in English or Gujarati',
      undefined,
      ErrorCode.VALIDATION_FAILED,
    );
  }
  return name;
}

/** undefined: unchanged; null or empty: cleared. */
function descriptionOf(input: DepartmentTextDto | null | undefined) {
  if (input === undefined) return undefined;
  if (input === null) return Prisma.DbNull;
  const text = localized(input);
  return Object.keys(text).length > 0 ? text : Prisma.DbNull;
}

/** The scope columns a department of this level uses (only its own level's column is set). */
function areaColumns(level: DepartmentLevel, scopeId: string | null) {
  return {
    stateId: level === 'STATE' ? scopeId : null,
    districtId: level === 'DISTRICT' ? scopeId : null,
    talukaId: level === 'TALUKA' ? scopeId : null,
  };
}

function scopeIdOf(d: {
  level: string;
  stateId: string | null;
  districtId: string | null;
  talukaId: string | null;
}) {
  return d.level === 'STATE'
    ? d.stateId
    : d.level === 'DISTRICT'
      ? d.districtId
      : d.level === 'TALUKA'
        ? d.talukaId
        : null;
}

function isUniqueViolation(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return true;
  return /23505|unique constraint/i.test(error instanceof Error ? error.message : '');
}

const outOfScope = () =>
  new AppException(
    HttpStatus.FORBIDDEN,
    ErrorCode.OUT_OF_SCOPE,
    'You cannot manage departments here: it is outside the area you administer',
  );

/** Fields shown in the change history (never file ids or internal columns). */
const HISTORY_FIELDS = [
  'name',
  'description',
  'phone',
  'email',
  'website',
  'isActive',
  'logoFileId',
] as const;

/**
 * Department Management for administrators: list, details, add, edit, (de)activate, logo, history.
 *
 * Authority: departments.manage at a scope covering the department's area (national departments
 * need a national scope; a state's departments its state, and so on). Changing the level or area
 * needs authority over both the old and the new area and a reason, which the database keeps in
 * department_reclassifications. Nothing is deleted: departments are deactivated. Legacy and
 * merged departments keep their history (database guards); merged ones cannot be edited here.
 */
@Injectable()
export class DepartmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scopes: PermissionService,
    private readonly images: RecordImageService,
  ) {}

  async list(permissions: EffectivePermissions, query: DepartmentListQueryDto, lang: LanguageCode) {
    const search = query.search;
    const where: Prisma.DepartmentWhereInput = {
      ...(query.status === 'all' ? {} : { isActive: query.status === 'active' }),
      ...(query.level ? { level: query.level } : {}),
      ...(query.stateId
        ? {
            OR: [
              { stateId: query.stateId },
              { district: { stateId: query.stateId } },
              { taluka: { stateId: query.stateId } },
            ],
          }
        : {}),
      ...(search
        ? {
            AND: [
              {
                OR: [
                  { name: { path: ['en'], string_contains: search, mode: 'insensitive' as const } },
                  { name: { path: ['gu'], string_contains: search } },
                  { code: { contains: search, mode: 'insensitive' as const } },
                ],
              },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.department.findMany({
        where,
        orderBy: [{ level: 'asc' }, { code: 'asc' }],
        skip: query.skip,
        take: query.take,
        include: INCLUDE,
      }),
      this.prisma.department.count({ where }),
    ]);
    const officers = await this.officerCounts(rows.map((r) => r.id));
    return paginate(
      rows.map((r) =>
        this.view(r, lang, permissions, officers.get(r.id) ?? { officers: 0, officerAccounts: 0 }),
      ),
      total,
      query,
    );
  }

  async get(permissions: EffectivePermissions, id: string, lang: LanguageCode) {
    const r = await this.prisma.department.findUnique({ where: { id }, include: INCLUDE });
    if (!r) throw AppException.notFound('Department');
    const officers = await this.officerCounts([id]);
    return this.view(r, lang, permissions, officers.get(id) ?? { officers: 0, officerAccounts: 0 });
  }

  async create(
    actor: Principal,
    permissions: EffectivePermissions,
    dto: CreateDepartmentDto,
    meta: RequestMeta,
  ) {
    const scopeId = dto.level === 'NATIONAL' ? null : (dto.scopeId ?? null);
    await this.authorise(permissions, dto.level, scopeId);
    const created = await this.write(actor, meta, null, (tx) =>
      tx.department.create({
        data: {
          code: dto.code,
          level: dto.level,
          ...areaColumns(dto.level, scopeId),
          name: nameOf(dto.name),
          description: descriptionOf(dto.description),
          phone: dto.phone ?? null,
          email: dto.email ?? null,
          website: dto.website ?? null,
          createdById: actor.userId,
        },
        select: { id: true },
      }),
    );
    return this.get(permissions, created.id, 'en');
  }

  async update(
    actor: Principal,
    permissions: EffectivePermissions,
    id: string,
    dto: UpdateDepartmentDto,
    meta: RequestMeta,
  ) {
    const current = await this.prisma.department.findUnique({
      where: { id },
      select: { level: true, stateId: true, districtId: true, talukaId: true, reviewStatus: true },
    });
    if (!current) throw AppException.notFound('Department');
    const currentScopeId = scopeIdOf(current);
    await this.authorise(permissions, current.level as DepartmentLevel, currentScopeId);
    if (current.reviewStatus === 'MERGED') {
      throw AppException.conflict('This department was merged into another; edit that one instead');
    }

    const level = dto.level ?? (current.level as DepartmentLevel);
    const scopeId = level === 'NATIONAL' ? null : (dto.scopeId ?? (dto.level ? null : currentScopeId));
    const moved = level !== current.level || scopeId !== currentScopeId;
    if (moved) {
      if (level !== 'NATIONAL' && !scopeId) {
        throw AppException.badRequest(
          'Choose the area for this level',
          undefined,
          ErrorCode.VALIDATION_FAILED,
        );
      }
      if (!dto.reason) {
        throw AppException.badRequest(
          'Give a reason for changing the level or area (it is kept in the history)',
          undefined,
          ErrorCode.VALIDATION_FAILED,
        );
      }
      await this.authorise(permissions, level, scopeId);
    }

    await this.write(actor, meta, moved ? (dto.reason ?? null) : null, (tx) =>
      tx.department.update({
        where: { id },
        data: {
          name: dto.name ? nameOf(dto.name) : undefined,
          description: descriptionOf(dto.description),
          phone: dto.phone,
          email: dto.email,
          website: dto.website,
          isActive: dto.isActive,
          ...(moved ? { level, ...areaColumns(level, scopeId) } : {}),
        },
        select: { id: true },
      }),
    );
    return this.get(permissions, id, 'en');
  }

  // ----- logo --------------------------------------------------------------------------------

  async putLogo(
    actor: Principal,
    permissions: EffectivePermissions,
    id: string,
    file: UploadedImage | undefined,
    meta: RequestMeta,
  ) {
    await this.authoriseExisting(permissions, id);
    await this.images.replace(actor.userId, 'department-logo', id, file, meta);
    return this.get(permissions, id, 'en');
  }

  async deleteLogo(actor: Principal, permissions: EffectivePermissions, id: string, meta: RequestMeta) {
    await this.authoriseExisting(permissions, id);
    await this.images.remove(actor.userId, 'department-logo', id, meta);
    return this.get(permissions, id, 'en');
  }

  readLogo(id: string) {
    return this.images.read('department-logo', id);
  }

  // ----- history -----------------------------------------------------------------------------

  /** Level and area changes (with their reasons) and edits, newest first. */
  async history(id: string) {
    const exists = await this.prisma.department.findUnique({ where: { id }, select: { id: true } });
    if (!exists) throw AppException.notFound('Department');
    const [moves, logs] = await Promise.all([
      this.prisma.departmentReclassification.findMany({
        where: { departmentId: id },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: { actor: { select: { id: true, fullName: true } } },
      }),
      this.prisma.auditLog.findMany({
        where: { entityId: id, entityType: { in: ['departments', 'Department'] } },
        orderBy: { createdAt: 'desc' },
        take: 200,
        select: { id: true, action: true, actorId: true, changes: true, createdAt: true },
      }),
    ]);
    const actorIds = [...new Set(logs.map((l) => l.actorId).filter((a): a is string => a !== null))];
    const actors = new Map(
      (
        await this.prisma.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, fullName: true },
        })
      ).map((u) => [u.id, u]),
    );

    const entries = [
      ...moves.map((m) => ({
        kind: 'reclassification' as const,
        action: m.action,
        at: m.createdAt,
        by: m.actor,
        reason: m.reason,
        before: this.areaOf(m.before),
        after: this.areaOf(m.after),
        fields: [] as string[],
      })),
      ...logs
        .map((l) => {
          const changes = (l.changes ?? {}) as {
            before?: Record<string, unknown> | null;
            after?: Record<string, unknown> | null;
          };
          const logo = l.action.startsWith('departments.logo-');
          const fields = logo
            ? ['logo']
            : HISTORY_FIELDS.filter(
                (f) =>
                  JSON.stringify(changes.before?.[f] ?? null) !== JSON.stringify(changes.after?.[f] ?? null),
              ).map((f) => (f === 'logoFileId' ? 'logo' : f));
          return {
            kind: logo
              ? ('logo' as const)
              : l.action.endsWith('.insert')
                ? ('created' as const)
                : ('updated' as const),
            action: l.action,
            at: l.createdAt,
            by: l.actorId ? (actors.get(l.actorId) ?? { id: l.actorId, fullName: null }) : null,
            reason: null as string | null,
            before: null,
            after: null,
            fields,
          };
        })
        // The row trigger also records logo changes; keep the explicit logo entry instead.
        .filter((e) => e.kind !== 'updated' || e.fields.some((f) => f !== 'logo')),
    ].sort((a, b) => b.at.getTime() - a.at.getTime());
    return entries;
  }

  // ----- options for forms -------------------------------------------------------------------

  /** Active, confirmed departments that may work at a place (national, its state, district or taluka). */
  async options(query: DepartmentOptionsQueryDto, lang: LanguageCode) {
    const covering: Prisma.DepartmentWhereInput[] = [{ level: 'NATIONAL' }];
    if (query.stateId) covering.push({ level: 'STATE', stateId: query.stateId });
    if (query.districtId) covering.push({ level: 'DISTRICT', districtId: query.districtId });
    if (query.talukaId) covering.push({ level: 'TALUKA', talukaId: query.talukaId });
    const anyPlace = !query.stateId && !query.districtId && !query.talukaId;
    const rows = await this.prisma.department.findMany({
      where: { isActive: true, reviewStatus: 'CONFIRMED', ...(anyPlace ? {} : { OR: covering }) },
      orderBy: [{ level: 'asc' }, { code: 'asc' }],
      take: 500,
      select: { id: true, code: true, level: true, name: true },
    });
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      level: r.level,
      displayName: resolveLocalized(r.name, lang),
    }));
  }

  // ----- helpers -----------------------------------------------------------------------------

  private async placeOf(level: DepartmentLevel, scopeId: string | null): Promise<Place> {
    try {
      return await this.scopes.placeOfScope(level, scopeId);
    } catch (error) {
      if (error instanceof AppException && error.getStatus() === 404) {
        throw AppException.badRequest(
          'The chosen area does not exist',
          undefined,
          ErrorCode.INVALID_REFERENCE,
        );
      }
      throw error;
    }
  }

  private async authorise(permissions: EffectivePermissions, level: DepartmentLevel, scopeId: string | null) {
    const place = await this.placeOf(level, scopeId);
    if (!permissions.covers(PERMISSION, place)) throw outOfScope();
  }

  private async authoriseExisting(permissions: EffectivePermissions, id: string) {
    const d = await this.prisma.department.findUnique({
      where: { id },
      select: { level: true, stateId: true, districtId: true, talukaId: true },
    });
    if (!d) throw AppException.notFound('Department');
    await this.authorise(permissions, d.level as DepartmentLevel, scopeIdOf(d));
  }

  /** Runs as the actor (audit trigger); a level or area change also carries its reason. */
  private async write<T>(
    actor: Principal,
    meta: RequestMeta,
    reason: string | null,
    work: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.actor_id', ${actor.userId}, true),
                                  set_config('app.request_id', ${meta.requestId ?? ''}, true),
                                  set_config('app.change_reason', ${reason ?? ''}, true)`;
        return work(tx);
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw AppException.conflict(
          'A department with this code, or this name in the same area, already exists',
        );
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw AppException.notFound('Department');
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
        throw AppException.badRequest(
          'A referenced record does not exist',
          undefined,
          ErrorCode.INVALID_REFERENCE,
        );
      }
      throw error;
    }
  }

  /** Officer profiles (active or on leave) and active DEPARTMENT_OFFICER sign-in roles per department. */
  private async officerCounts(
    ids: string[],
  ): Promise<Map<string, { officers: number; officerAccounts: number }>> {
    if (ids.length === 0) return new Map();
    const [profiles, roles] = await Promise.all([
      this.prisma.departmentOfficer.groupBy({
        by: ['departmentId'],
        where: { departmentId: { in: ids }, status: { in: ['ACTIVE', 'ON_LEAVE'] } },
        _count: { _all: true },
      }),
      this.prisma.roleAssignment.groupBy({
        by: ['departmentId'],
        where: { departmentId: { in: ids }, role: 'DEPARTMENT_OFFICER', revokedAt: null },
        _count: { _all: true },
      }),
    ]);
    const counts = new Map(ids.map((id) => [id, { officers: 0, officerAccounts: 0 }]));
    for (const p of profiles) counts.get(p.departmentId)!.officers = p._count._all;
    for (const r of roles) if (r.departmentId) counts.get(r.departmentId)!.officerAccounts = r._count._all;
    return counts;
  }

  private areaOf(snapshot: unknown) {
    const s = (snapshot ?? {}) as Record<string, unknown>;
    return {
      level: (s.level as string | undefined) ?? null,
      scopeId: (s.talukaId ?? s.districtId ?? s.stateId ?? null) as string | null,
    };
  }

  private view(
    r: DepartmentRow,
    lang: LanguageCode,
    permissions: EffectivePermissions,
    counts: { officers: number; officerAccounts: number },
  ) {
    const area = r.taluka ?? r.district ?? r.state;
    const place: Place = r.taluka
      ? { stateId: r.taluka.stateId, districtId: r.taluka.districtId, talukaId: r.taluka.id }
      : r.district
        ? { stateId: r.district.stateId, districtId: r.district.id }
        : r.state
          ? { stateId: r.state.id }
          : {};
    return {
      id: r.id,
      code: r.code,
      level: r.level,
      /** The state, district or taluka it works in (null for national departments). */
      area: area ? { id: area.id, name: resolveLocalized(area.name, lang) } : null,
      /** The area with its ancestors (state, district, taluka ids), for pickers. */
      place,
      name: r.name as LocalizedText,
      displayName: resolveLocalized(r.name, lang),
      description: r.description ?? null,
      phone: r.phone,
      email: r.email,
      website: r.website,
      hasLogo: r.logoFileId !== null,
      isActive: r.isActive,
      reviewStatus: r.reviewStatus,
      legacyName: r.legacyName,
      mergedInto: r.mergedInto
        ? { id: r.mergedInto.id, code: r.mergedInto.code, name: resolveLocalized(r.mergedInto.name, lang) }
        : null,
      /** Officer profiles (active or on leave) and officers with sign-in access. */
      counts,
      createdBy: r.createdBy,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      /** Whether the caller may edit it (the API checks again, with the full area, on every write). */
      canManage: r.reviewStatus !== 'MERGED' && permissions.covers(PERMISSION, place),
    };
  }
}
