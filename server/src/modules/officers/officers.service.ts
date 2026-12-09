import { HttpStatus, Injectable } from '@nestjs/common';
import { type Principal, type RequestMeta } from '../../common/auth/principal';
import { paginate } from '../../common/dto/pagination.dto';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { type LanguageCode, type LocalizedText, resolveLocalized } from '../../common/i18n/localized-text';
import { Prisma } from '../../generated/prisma/client';
import { type Tx } from '../../infrastructure/prisma/actor-transaction';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { AccessService } from '../access/access.service';
import { type AppointOfficialDto } from '../access/dto/access.dto';
import { type EffectivePermissions } from '../access/effective-permissions';
import { PermissionService } from '../access/permission.service';
import { type Place, type ScopeRef, scopeColumns, scopeKey } from '../access/scope';
import { AuditService } from '../audit/audit.service';
import { maskPhone, normalizePhone } from '../auth/phone';
import { RecordImageService, type UploadedImage } from '../files/record-image.service';
import {
  type CreateOfficerDto,
  type CreateOfficerTypeDto,
  type GiveAccountDto,
  type JurisdictionLevel,
  type LongTextDto,
  type OfficerListQueryDto,
  type OfficerTypeListQueryDto,
  type RemoveAccountDto,
  type ShortTextDto,
  type TransferOfficerDto,
  type UpdateOfficerDto,
  type UpdateOfficerTypeDto,
} from './dto/officer.dto';

const PERMISSION = 'departments.manage';
const ROLE = 'DEPARTMENT_OFFICER' as const;
const REF = { select: { id: true, name: true } } as const;
const INCLUDE = {
  department: { select: { id: true, code: true, name: true, isActive: true } },
  officerType: { select: { id: true, code: true, name: true } },
  state: REF,
  district: { select: { id: true, name: true, stateId: true } },
  taluka: { select: { id: true, name: true, stateId: true, districtId: true } },
  gramPanchayat: { select: { id: true, name: true, stateId: true, districtId: true, talukaId: true } },
  // Only what an administrator needs to recognise the account: never tokens, secrets or the full number.
  user: { select: { id: true, fullName: true, phone: true, status: true } },
  createdBy: { select: { id: true, fullName: true } },
} as const;
type OfficerRow = Prisma.DepartmentOfficerGetPayload<{ include: typeof INCLUDE }>;

function localized(input: ShortTextDto | LongTextDto): LocalizedText {
  const out: LocalizedText = {};
  if (input.en) out.en = input.en;
  if (input.gu) out.gu = input.gu;
  return out;
}

function required(input: ShortTextDto, what: string): LocalizedText {
  const text = localized(input);
  if (!text.en && !text.gu) {
    throw AppException.badRequest(
      `Enter the ${what} in English or Gujarati`,
      undefined,
      ErrorCode.VALIDATION_FAILED,
    );
  }
  return text;
}

/** undefined: unchanged; null or empty: cleared. */
function optionalText(input: LongTextDto | null | undefined) {
  if (input === undefined) return undefined;
  if (input === null) return Prisma.DbNull;
  const text = localized(input);
  return Object.keys(text).length > 0 ? text : Prisma.DbNull;
}

function dateOf(value: string | null | undefined) {
  if (value === undefined) return undefined;
  return value === null ? null : new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
}

function postingColumns(level: JurisdictionLevel, scopeId: string | null) {
  const { stateId, districtId, talukaId, gramPanchayatId } = scopeColumns(level, scopeId);
  return { jurisdictionLevel: level, stateId, districtId, talukaId, gramPanchayatId };
}

function scopeIdOf(o: {
  jurisdictionLevel: string;
  stateId: string | null;
  districtId: string | null;
  talukaId: string | null;
  gramPanchayatId: string | null;
}): string | null {
  return o.stateId ?? o.districtId ?? o.talukaId ?? o.gramPanchayatId ?? null;
}

/** Officers posted at or below a place of the hierarchy. */
function within(level: string, id: string): Prisma.DepartmentOfficerWhereInput[] {
  switch (level) {
    case 'STATE':
      return [
        { stateId: id },
        { district: { stateId: id } },
        { taluka: { stateId: id } },
        { gramPanchayat: { stateId: id } },
      ];
    case 'DISTRICT':
      return [{ districtId: id }, { taluka: { districtId: id } }, { gramPanchayat: { districtId: id } }];
    case 'TALUKA':
      return [{ talukaId: id }, { gramPanchayat: { talukaId: id } }];
    case 'PANCHAYAT':
      return [{ gramPanchayatId: id }];
    default:
      return [];
  }
}

/** Officers whose posting the caller's departments.manage scopes cover. */
function visibleTo(scopes: ScopeRef[]): Prisma.DepartmentOfficerWhereInput {
  if (scopes.some((s) => s.level === 'NATIONAL')) return {};
  const ors = scopes.flatMap((s) => (s.id ? within(s.level, s.id) : []));
  return ors.length > 0 ? { OR: ors } : { id: { in: [] } };
}

function isUniqueViolation(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return true;
  return /23505|unique constraint/i.test(error instanceof Error ? error.message : '');
}

const outOfScope = () =>
  new AppException(
    HttpStatus.FORBIDDEN,
    ErrorCode.OUT_OF_SCOPE,
    'You cannot manage officers here: it is outside the area you administer',
  );

/**
 * Officer types and department officers for administrators.
 *
 * Authority: departments.manage at a scope covering the officer's posting (a transfer: both
 * postings); officer types are a national list (national scope). The database keeps the posting
 * within the department's area, writes the assignment history (a transfer needs a reason) and
 * audits every change. A profile never creates a sign-in account: giving access is a separate
 * step that uses the existing appointment of the DEPARTMENT_OFFICER role (roles.assign).
 */
@Injectable()
export class OfficersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scopes: PermissionService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly images: RecordImageService,
  ) {}

  // ----- officer types -----------------------------------------------------------------------

  async listTypes(permissions: EffectivePermissions, query: OfficerTypeListQueryDto, lang: LanguageCode) {
    const rows = await this.prisma.officerType.findMany({
      where: query.status === 'all' ? {} : { isActive: query.status === 'active' },
      orderBy: { code: 'asc' },
      include: {
        _count: { select: { officers: true } },
        createdBy: { select: { id: true, fullName: true } },
      },
      take: 500,
    });
    const canManage = permissions.covers(PERMISSION, {});
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name as LocalizedText,
      displayName: resolveLocalized(r.name, lang),
      description: r.description ?? null,
      isActive: r.isActive,
      counts: { officers: r._count.officers },
      createdBy: r.createdBy,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      canManage,
    }));
  }

  async createType(
    actor: Principal,
    permissions: EffectivePermissions,
    dto: CreateOfficerTypeDto,
    meta: RequestMeta,
  ) {
    if (!permissions.covers(PERMISSION, {})) throw outOfScope();
    const created = await this.write(actor, meta, {}, (tx) =>
      tx.officerType.create({
        data: {
          code: dto.code,
          name: required(dto.name, 'name'),
          description: optionalText(dto.description),
          createdById: actor.userId,
        },
        select: { id: true },
      }),
    );
    return (await this.listTypes(permissions, { status: 'all' }, 'en')).find((t) => t.id === created.id);
  }

  async updateType(
    actor: Principal,
    permissions: EffectivePermissions,
    id: string,
    dto: UpdateOfficerTypeDto,
    meta: RequestMeta,
  ) {
    if (!permissions.covers(PERMISSION, {})) throw outOfScope();
    await this.write(actor, meta, {}, (tx) =>
      tx.officerType.update({
        where: { id },
        data: {
          name: dto.name ? required(dto.name, 'name') : undefined,
          description: optionalText(dto.description),
          isActive: dto.isActive,
        },
        select: { id: true },
      }),
    );
    return (await this.listTypes(permissions, { status: 'all' }, 'en')).find((t) => t.id === id);
  }

  // ----- officers ----------------------------------------------------------------------------

  async list(permissions: EffectivePermissions, query: OfficerListQueryDto, lang: LanguageCode) {
    const and: Prisma.DepartmentOfficerWhereInput[] = [visibleTo(permissions.scopes(PERMISSION))];
    if (query.status !== 'all') and.push({ status: query.status });
    if (query.departmentId) and.push({ departmentId: query.departmentId });
    if (query.officerTypeId) and.push({ officerTypeId: query.officerTypeId });
    const place: [string, string | undefined][] = [
      ['PANCHAYAT', query.gramPanchayatId],
      ['TALUKA', query.talukaId],
      ['DISTRICT', query.districtId],
      ['STATE', query.stateId],
    ];
    const deepest = place.find(([, id]) => id);
    if (deepest?.[1]) and.push({ OR: within(deepest[0], deepest[1]) });
    if (query.search) {
      and.push({
        OR: [
          { name: { path: ['en'], string_contains: query.search, mode: 'insensitive' } },
          { name: { path: ['gu'], string_contains: query.search } },
          { employeeId: { contains: query.search, mode: 'insensitive' } },
        ],
      });
    }
    const where: Prisma.DepartmentOfficerWhereInput = { AND: and };
    const [rows, total] = await Promise.all([
      this.prisma.departmentOfficer.findMany({
        where,
        orderBy: [{ employeeId: 'asc' }],
        skip: query.skip,
        take: query.take,
        include: INCLUDE,
      }),
      this.prisma.departmentOfficer.count({ where }),
    ]);
    const roles = await this.activeRoles(rows);
    return paginate(
      rows.map((r) => this.view(r, lang, permissions, roles.has(r.id))),
      total,
      query,
    );
  }

  async get(permissions: EffectivePermissions, id: string, lang: LanguageCode) {
    const r = await this.prisma.departmentOfficer.findUnique({ where: { id }, include: INCLUDE });
    if (!r) throw AppException.notFound('Officer');
    if (!permissions.covers(PERMISSION, this.placeOfRow(r))) throw outOfScope();
    const roles = await this.activeRoles([r]);
    return this.view(r, lang, permissions, roles.has(r.id));
  }

  async create(
    actor: Principal,
    permissions: EffectivePermissions,
    dto: CreateOfficerDto,
    meta: RequestMeta,
  ) {
    const scopeId = dto.jurisdictionLevel === 'NATIONAL' ? null : (dto.scopeId ?? null);
    const place = await this.placeOf(dto.jurisdictionLevel, scopeId);
    if (!permissions.covers(PERMISSION, place)) throw outOfScope();
    await this.requireActiveType(dto.officerTypeId);
    const created = await this.write(actor, meta, {}, (tx) =>
      tx.departmentOfficer.create({
        data: {
          employeeId: dto.employeeId,
          name: required(dto.name, 'name'),
          departmentId: dto.departmentId,
          officerTypeId: dto.officerTypeId,
          designation: required(dto.designation, 'designation'),
          ...postingColumns(dto.jurisdictionLevel, scopeId),
          officePhone: dto.officePhone ?? null,
          officeEmail: dto.officeEmail ?? null,
          officeAddress: optionalText(dto.officeAddress),
          responsibilities: optionalText(dto.responsibilities),
          joiningDate: dateOf(dto.joiningDate),
          employmentType: dto.employmentType,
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
    dto: UpdateOfficerDto,
    meta: RequestMeta,
  ) {
    const current = await this.load(permissions, id);
    if (dto.officerTypeId && dto.officerTypeId !== current.officerTypeId)
      await this.requireActiveType(dto.officerTypeId);
    if (dto.status && ['INACTIVE', 'RETIRED'].includes(dto.status) && current.userId) {
      throw AppException.conflict(
        'Remove the officer’s sign-in access before marking them inactive or retired',
      );
    }
    await this.write(actor, meta, {}, (tx) =>
      tx.departmentOfficer.update({
        where: { id },
        data: {
          name: dto.name ? required(dto.name, 'name') : undefined,
          officerTypeId: dto.officerTypeId,
          designation: dto.designation ? required(dto.designation, 'designation') : undefined,
          status: dto.status,
          officePhone: dto.officePhone,
          officeEmail: dto.officeEmail,
          officeAddress: optionalText(dto.officeAddress),
          responsibilities: optionalText(dto.responsibilities),
          joiningDate: dateOf(dto.joiningDate),
          employmentType: dto.employmentType,
        },
        select: { id: true },
      }),
    );
    return this.get(permissions, id, 'en');
  }

  /**
   * Moves an officer to another department and/or posting (with a reason; kept in the history).
   * An officer with sign-in access keeps it, moved with them in the same transaction: their
   * DEPARTMENT_OFFICER role for the old department is revoked and one for the new posting is
   * assigned, which needs authority to assign that role at both places.
   */
  async transfer(
    actor: Principal,
    permissions: EffectivePermissions,
    id: string,
    dto: TransferOfficerDto,
    meta: RequestMeta,
  ) {
    const current = await this.load(permissions, id);
    if (current.status === 'INACTIVE' || current.status === 'RETIRED') {
      throw AppException.conflict('Only active officers (or officers on leave) can be transferred');
    }
    const departmentId = dto.departmentId ?? current.departmentId;
    const scopeId = dto.jurisdictionLevel === 'NATIONAL' ? null : (dto.scopeId ?? null);
    if (
      departmentId === current.departmentId &&
      dto.jurisdictionLevel === current.jurisdictionLevel &&
      scopeId === scopeIdOf(current)
    ) {
      throw AppException.badRequest(
        'Choose another department or posting',
        undefined,
        ErrorCode.VALIDATION_FAILED,
      );
    }
    const oldPlace = this.placeOfRow(current);
    const newPlace = await this.placeOf(dto.jurisdictionLevel, scopeId);
    if (!permissions.covers(PERMISSION, newPlace)) throw outOfScope();
    const userId = current.userId;
    if (userId) {
      if (dto.jurisdictionLevel === 'NATIONAL') {
        throw AppException.badRequest(
          'An officer with sign-in access cannot be posted nationally; remove the access first',
        );
      }
      if (userId === actor.userId) throw AppException.forbidden('You cannot change your own roles');
      this.access.checkAssignAuthority(permissions, oldPlace, ROLE);
      this.access.checkAssignAuthority(permissions, newPlace, ROLE);
    }

    await this.write(
      actor,
      meta,
      { reason: dto.reason, effectiveFrom: dto.effectiveFrom?.slice(0, 10) },
      async (tx) => {
        await tx.departmentOfficer.update({
          where: { id },
          data: {
            departmentId,
            ...postingColumns(dto.jurisdictionLevel, scopeId),
            designation: dto.designation ? required(dto.designation, 'designation') : undefined,
          },
          select: { id: true },
        });
        if (!userId) return;
        await tx.roleAssignment.updateMany({
          where: { userId, role: ROLE, departmentId: current.departmentId, revokedAt: null },
          data: {
            revokedAt: new Date(),
            revokedById: actor.userId,
            revokeReason: `Transferred: ${dto.reason}`.slice(0, 300),
          },
        });
        await tx.roleAssignment.create({
          data: {
            userId,
            role: ROLE,
            ...scopeColumns(dto.jurisdictionLevel, scopeId),
            scopeKey: scopeKey(dto.jurisdictionLevel, scopeId),
            departmentId,
            grantedById: actor.userId,
          },
        });
      },
    );
    if (userId) await this.scopes.invalidate();
    return this.get(permissions, id, 'en');
  }

  async history(permissions: EffectivePermissions, id: string, lang: LanguageCode) {
    await this.load(permissions, id);
    const rows = await this.prisma.officerAssignment.findMany({
      where: { officerId: id },
      orderBy: { id: 'desc' },
      take: 200,
      include: { actor: { select: { id: true, fullName: true } } },
    });
    type Snapshot = Record<string, string | null | Record<string, string>>;
    const snapshots = rows.flatMap((r) => [r.before, r.after]).filter(Boolean) as Snapshot[];
    const ids = (key: string) => [
      ...new Set(snapshots.map((s) => s[key]).filter((v): v is string => typeof v === 'string')),
    ];
    const names = async (
      find: (ids: string[]) => Promise<{ id: string; name: unknown }[]>,
      key: string,
    ): Promise<Map<string, string | null>> =>
      new Map((await find(ids(key))).map((n) => [n.id, resolveLocalized(n.name, lang)]));
    const [departments, types, states, districts, talukas, panchayats] = await Promise.all([
      names(
        (i) => this.prisma.department.findMany({ where: { id: { in: i } }, select: REF.select }),
        'departmentId',
      ),
      names(
        (i) => this.prisma.officerType.findMany({ where: { id: { in: i } }, select: REF.select }),
        'officerTypeId',
      ),
      names((i) => this.prisma.state.findMany({ where: { id: { in: i } }, select: REF.select }), 'stateId'),
      names(
        (i) => this.prisma.district.findMany({ where: { id: { in: i } }, select: REF.select }),
        'districtId',
      ),
      names((i) => this.prisma.taluka.findMany({ where: { id: { in: i } }, select: REF.select }), 'talukaId'),
      names(
        (i) => this.prisma.gramPanchayat.findMany({ where: { id: { in: i } }, select: REF.select }),
        'gramPanchayatId',
      ),
    ]);
    const describe = (s: Snapshot | null) => {
      if (!s) return null;
      const str = (k: string) => (typeof s[k] === 'string' ? s[k] : null);
      const placeId = str('gramPanchayatId') ?? str('talukaId') ?? str('districtId') ?? str('stateId');
      const placeName = placeId
        ? (panchayats.get(placeId) ??
          talukas.get(placeId) ??
          districts.get(placeId) ??
          states.get(placeId) ??
          null)
        : null;
      return {
        department: str('departmentId') ? (departments.get(str('departmentId') as string) ?? null) : null,
        officerType: str('officerTypeId') ? (types.get(str('officerTypeId') as string) ?? null) : null,
        designation: resolveLocalized(s.designation, lang),
        jurisdiction: { level: str('jurisdictionLevel'), name: placeName },
        status: str('status'),
      };
    };
    return rows.map((r) => ({
      id: r.id.toString(),
      action: r.action,
      at: r.createdAt,
      effectiveFrom: r.effectiveFrom.toISOString().slice(0, 10),
      by: r.actor,
      reason: r.reason,
      before: describe(r.before as Snapshot | null),
      after: describe(r.after as Snapshot),
    }));
  }

  // ----- photo -------------------------------------------------------------------------------

  async putPhoto(
    actor: Principal,
    permissions: EffectivePermissions,
    id: string,
    file: UploadedImage | undefined,
    meta: RequestMeta,
  ) {
    await this.load(permissions, id);
    await this.images.replace(actor.userId, 'officer-photo', id, file, meta);
    return this.get(permissions, id, 'en');
  }

  async deletePhoto(actor: Principal, permissions: EffectivePermissions, id: string, meta: RequestMeta) {
    await this.load(permissions, id);
    await this.images.remove(actor.userId, 'officer-photo', id, meta);
    return this.get(permissions, id, 'en');
  }

  async readPhoto(permissions: EffectivePermissions, id: string) {
    await this.load(permissions, id);
    return this.images.read('officer-photo', id);
  }

  // ----- sign-in access ----------------------------------------------------------------------

  /**
   * Gives an officer sign-in access: the existing appointment (POST /admin/officials rules) of
   * the DEPARTMENT_OFFICER role for the officer's department and posting, by mobile number, then
   * the profile is linked to that account. If the person already holds exactly that role, the
   * profile is only linked (the authority to assign it is still required).
   */
  async giveAccount(
    actor: Principal,
    permissions: EffectivePermissions,
    id: string,
    dto: GiveAccountDto,
    meta: RequestMeta,
  ) {
    const officer = await this.load(permissions, id);
    if (officer.userId) throw AppException.conflict('This officer already has sign-in access');
    if (officer.status !== 'ACTIVE')
      throw AppException.conflict('Only active officers can be given sign-in access');
    if (officer.jurisdictionLevel === 'NATIONAL') {
      throw AppException.badRequest('Officers posted nationally cannot be given the officer sign-in role');
    }
    const phone = normalizePhone(dto.phone);
    if (!phone)
      throw AppException.badRequest('Enter a valid mobile number', undefined, ErrorCode.INVALID_PHONE);
    const level = officer.jurisdictionLevel;
    const scopeId = scopeIdOf(officer);
    const place = this.placeOfRow(officer);
    this.access.checkAssignAuthority(permissions, place, ROLE);

    const existing = await this.prisma.user.findUnique({ where: { phone }, select: { id: true } });
    if (existing) {
      const linked = await this.prisma.departmentOfficer.findUnique({
        where: { userId: existing.id },
        select: { id: true },
      });
      if (linked) throw AppException.conflict('This account is already linked to another officer profile');
    }
    const held = existing
      ? await this.prisma.roleAssignment.findFirst({
          where: { userId: existing.id, role: ROLE, scopeKey: scopeKey(level, scopeId), revokedAt: null },
          select: { departmentId: true },
        })
      : null;
    if (held && held.departmentId !== officer.departmentId) {
      throw AppException.conflict('This person is already an officer of another department for this area');
    }
    let userId = existing?.id ?? null;
    if (!held) {
      const name = officer.name as LocalizedText;
      const appointment: AppointOfficialDto = {
        phone: dto.phone,
        fullName: (name.en ?? name.gu ?? '').slice(0, 150) || undefined,
        role: ROLE,
        scopeLevel: level,
        scopeId: scopeId ?? undefined,
        departmentId: officer.departmentId,
      };
      userId = (await this.access.appointOfficial(actor, permissions, appointment, meta)).user.id;
    }
    await this.write(actor, meta, {}, async (tx) => {
      await tx.departmentOfficer.update({ where: { id }, data: { userId }, select: { id: true } });
      await this.audit.record(
        {
          actorId: actor.userId,
          action: 'department-officers.account-link',
          entityType: 'DepartmentOfficer',
          entityId: id,
          changes: { userId, roleAssigned: !held },
        },
        meta,
        tx,
      );
    });
    return this.get(permissions, id, 'en');
  }

  /** Removes sign-in access: revokes the officer roles for this department and unlinks the account. */
  async removeAccount(
    actor: Principal,
    permissions: EffectivePermissions,
    id: string,
    dto: RemoveAccountDto,
    meta: RequestMeta,
  ) {
    const officer = await this.load(permissions, id);
    const userId = officer.userId;
    if (!userId) throw AppException.conflict('This officer has no sign-in access');
    if (userId === actor.userId) throw AppException.forbidden('You cannot revoke your own roles');
    const assignments = await this.prisma.roleAssignment.findMany({
      where: { userId, role: ROLE, departmentId: officer.departmentId, revokedAt: null },
    });
    for (const a of assignments) {
      const place = await this.scopes.placeOfScope(
        a.scopeLevel,
        a.stateId ?? a.districtId ?? a.talukaId ?? a.gramPanchayatId,
      );
      this.access.checkAssignAuthority(permissions, place, ROLE);
    }
    if (assignments.length === 0)
      this.access.checkAssignAuthority(permissions, this.placeOfRow(officer), ROLE);
    await this.write(actor, meta, {}, async (tx) => {
      await tx.roleAssignment.updateMany({
        where: { id: { in: assignments.map((a) => a.id) } },
        data: { revokedAt: new Date(), revokedById: actor.userId, revokeReason: dto.reason },
      });
      await tx.departmentOfficer.update({ where: { id }, data: { userId: null }, select: { id: true } });
      await this.audit.record(
        {
          actorId: actor.userId,
          action: 'department-officers.account-unlink',
          entityType: 'DepartmentOfficer',
          entityId: id,
          changes: { userId, revokedAssignments: assignments.map((a) => a.id), reason: dto.reason },
        },
        meta,
        tx,
      );
    });
    await this.scopes.invalidate();
    return this.get(permissions, id, 'en');
  }

  // ----- helpers -----------------------------------------------------------------------------

  /** The officer, if the caller may manage officers at their posting. */
  private async load(permissions: EffectivePermissions, id: string) {
    const r = await this.prisma.departmentOfficer.findUnique({ where: { id }, include: INCLUDE });
    if (!r) throw AppException.notFound('Officer');
    if (!permissions.covers(PERMISSION, this.placeOfRow(r))) throw outOfScope();
    return r;
  }

  private async placeOf(level: JurisdictionLevel, scopeId: string | null): Promise<Place> {
    try {
      return await this.scopes.placeOfScope(level, scopeId);
    } catch (error) {
      if (error instanceof AppException && error.getStatus() === 404) {
        throw AppException.badRequest(
          'The chosen posting does not exist',
          undefined,
          ErrorCode.INVALID_REFERENCE,
        );
      }
      throw error;
    }
  }

  private placeOfRow(r: Pick<OfficerRow, 'state' | 'district' | 'taluka' | 'gramPanchayat'>): Place {
    if (r.gramPanchayat) {
      const g = r.gramPanchayat;
      return { stateId: g.stateId, districtId: g.districtId, talukaId: g.talukaId, gramPanchayatId: g.id };
    }
    if (r.taluka)
      return { stateId: r.taluka.stateId, districtId: r.taluka.districtId, talukaId: r.taluka.id };
    if (r.district) return { stateId: r.district.stateId, districtId: r.district.id };
    if (r.state) return { stateId: r.state.id };
    return {};
  }

  private async requireActiveType(id: string) {
    const type = await this.prisma.officerType.findUnique({ where: { id }, select: { isActive: true } });
    if (!type?.isActive) {
      throw AppException.badRequest('Choose an active officer type', undefined, ErrorCode.INVALID_REFERENCE);
    }
  }

  /** Profiles whose linked account holds a DEPARTMENT_OFFICER role for the officer's department. */
  private async activeRoles(rows: OfficerRow[]): Promise<Set<string>> {
    const linked = rows.filter((r) => r.userId);
    if (linked.length === 0) return new Set();
    const roles = await this.prisma.roleAssignment.findMany({
      where: { role: ROLE, revokedAt: null, userId: { in: linked.map((r) => r.userId as string) } },
      select: { userId: true, departmentId: true },
    });
    return new Set(
      linked
        .filter((r) => roles.some((a) => a.userId === r.userId && a.departmentId === r.departmentId))
        .map((r) => r.id),
    );
  }

  /**
   * Runs as the actor (audit and history triggers); a transfer also carries its reason and the
   * date it takes effect.
   */
  private async write<T>(
    actor: Principal,
    meta: RequestMeta,
    context: { reason?: string; effectiveFrom?: string },
    work: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.actor_id', ${actor.userId}, true),
                                  set_config('app.request_id', ${meta.requestId ?? ''}, true),
                                  set_config('app.change_reason', ${context.reason ?? ''}, true),
                                  set_config('app.effective_from', ${context.effectiveFrom ?? ''}, true)`;
        return work(tx);
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (/outside the department's area/.test(message)) {
        throw AppException.badRequest(
          "The posting must be within the department's area",
          undefined,
          ErrorCode.VALIDATION_FAILED,
        );
      }
      if (/must be active and confirmed/.test(message)) {
        throw AppException.badRequest('Choose an active department', undefined, ErrorCode.INVALID_REFERENCE);
      }
      if (isUniqueViolation(error)) {
        throw AppException.conflict(
          /role_assignments/.test(message)
            ? 'This person already holds the officer role for that area'
            : 'This employee ID, code or name is already used',
        );
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw AppException.notFound('Record');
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

  private view(r: OfficerRow, lang: LanguageCode, permissions: EffectivePermissions, roleActive: boolean) {
    const posting = r.gramPanchayat ?? r.taluka ?? r.district ?? r.state;
    const place = this.placeOfRow(r);
    return {
      id: r.id,
      employeeId: r.employeeId,
      name: r.name as LocalizedText,
      displayName: resolveLocalized(r.name, lang),
      department: {
        id: r.department.id,
        code: r.department.code,
        name: resolveLocalized(r.department.name, lang),
        isActive: r.department.isActive,
      },
      officerType: {
        id: r.officerType.id,
        code: r.officerType.code,
        name: resolveLocalized(r.officerType.name, lang),
      },
      designation: r.designation as LocalizedText,
      displayDesignation: resolveLocalized(r.designation, lang),
      jurisdiction: {
        level: r.jurisdictionLevel,
        id: posting?.id ?? null,
        name: posting ? resolveLocalized(posting.name, lang) : null,
      },
      /** The posting with its ancestors, for pickers. */
      place,
      officePhone: r.officePhone,
      officeEmail: r.officeEmail,
      officeAddress: r.officeAddress ?? null,
      responsibilities: r.responsibilities ?? null,
      joiningDate: r.joiningDate ? r.joiningDate.toISOString().slice(0, 10) : null,
      employmentType: r.employmentType,
      status: r.status,
      hasPhoto: r.photoFileId !== null,
      /** The linked sign-in account (never its tokens, sessions or full number), or null. */
      account: r.user
        ? {
            id: r.user.id,
            fullName: r.user.fullName,
            phone: maskPhone(r.user.phone),
            status: r.user.status,
            officerRoleActive: roleActive,
          }
        : null,
      createdBy: r.createdBy,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      canManage: permissions.covers(PERMISSION, place),
      canManageAccess: permissions.covers('roles.assign', place),
    };
  }
}
