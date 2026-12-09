import { HttpStatus, Injectable } from '@nestjs/common';
import { type Principal, type RequestMeta } from '../../common/auth/principal';
import { paginate } from '../../common/dto/pagination.dto';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { type LanguageCode, type LocalizedText, resolveLocalized } from '../../common/i18n/localized-text';
import { Prisma } from '../../generated/prisma/client';
import { withActor } from '../../infrastructure/prisma/actor-transaction';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { type EffectivePermissions } from '../access/effective-permissions';
import { type Place } from '../access/scope';
import {
  type CreateDistrictDto,
  type CreateCountryDto,
  type CreatePanchayatDto,
  type CreateStateDto,
  type CreateTalukaDto,
  type CreateVillageDto,
  type PlaceListQueryDto,
  type PlaceNameDto,
  type PlaceTextDto,
  type UpdateDistrictDto,
  type UpdateCountryDto,
  type UpdatePanchayatDto,
  type UpdateStateDto,
  type UpdateTalukaDto,
  type UpdateVillageDto,
} from './dto/admin-geography.dto';

const PERMISSION = 'geography.manage';

const CREATED_BY = { select: { id: true, fullName: true } } as const;

/** Only the languages present, trimmed; at least one is required for a name. */
function localized(input: PlaceNameDto | PlaceTextDto): LocalizedText {
  const out: LocalizedText = {};
  if (input.en) out.en = input.en;
  if (input.gu) out.gu = input.gu;
  return out;
}

function nameOf(input: PlaceNameDto): LocalizedText {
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
function descriptionOf(input: PlaceTextDto | null | undefined) {
  if (input === undefined) return undefined;
  if (input === null) return Prisma.DbNull;
  const text = localized(input);
  return Object.keys(text).length > 0 ? text : Prisma.DbNull;
}

function statusFilter(status: PlaceListQueryDto['status']) {
  return status === 'all' ? {} : { isActive: status === 'active' };
}

/** Name (English or Gujarati, any case) or code containing the search text. */
function searchFilter(search: string | undefined, withCode: boolean) {
  if (!search) return {};
  return {
    OR: [
      { name: { path: ['en'], string_contains: search, mode: 'insensitive' as const } },
      { name: { path: ['gu'], string_contains: search } },
      ...(withCode ? [{ code: { contains: search, mode: 'insensitive' as const } }] : []),
    ],
  };
}

const outOfScope = () =>
  new AppException(
    HttpStatus.FORBIDDEN,
    ErrorCode.OUT_OF_SCOPE,
    'You cannot manage places here: it is outside the area you administer',
  );

/**
 * Geographic Management (Country → State → District → Taluka → Gram Panchayat → Village) for
 * administrators. A village belongs to its taluka; its Gram Panchayat is optional.
 *
 * Authority: a place is managed by whoever holds geography.manage at a scope covering its parent
 * (national for countries and states, the state for its districts, … the Panchayat for its villages). Parents are
 * fixed once created (moving a place would strand the records that use it). Nothing is deleted:
 * places are deactivated. Every write runs as the actor, so the database audit trigger records it.
 * The database also enforces the hierarchy, unique names and codes under one parent, and formats.
 */
@Injectable()
export class AdminGeographyService {
  constructor(private readonly prisma: PrismaService) {}

  // ----- countries ---------------------------------------------------------------------------

  async listCountries(permissions: EffectivePermissions, query: PlaceListQueryDto, lang: LanguageCode) {
    const where: Prisma.CountryWhereInput = {
      ...statusFilter(query.status),
      ...searchFilter(query.search, true),
    };
    const [rows, total] = await Promise.all([
      this.prisma.country.findMany({
        where,
        orderBy: { code: 'asc' },
        skip: query.skip,
        take: query.take,
        include: { _count: { select: { states: true } }, createdBy: CREATED_BY },
      }),
      this.prisma.country.count({ where }),
    ]);
    const canManage = permissions.covers(PERMISSION, {});
    return paginate(
      rows.map((r) => ({
        ...this.common(r, lang, canManage),
        code: r.code,
        counts: { states: r._count.states },
      })),
      total,
      query,
    );
  }

  async country(permissions: EffectivePermissions, id: string, lang: LanguageCode) {
    const r = await this.prisma.country.findUnique({
      where: { id },
      include: { _count: { select: { states: true } }, createdBy: CREATED_BY },
    });
    if (!r) throw AppException.notFound('Country');
    return {
      ...this.common(r, lang, permissions.covers(PERMISSION, {})),
      code: r.code,
      counts: { states: r._count.states },
    };
  }

  async createCountry(
    actor: Principal,
    permissions: EffectivePermissions,
    dto: CreateCountryDto,
    meta: RequestMeta,
  ) {
    this.authorise(permissions, {});
    const created = await this.write(actor, meta, 'country', (tx) =>
      tx.country.create({
        data: {
          code: dto.code,
          name: nameOf(dto.name),
          description: descriptionOf(dto.description),
          createdById: actor.userId,
        },
        select: { id: true },
      }),
    );
    return this.country(permissions, created.id, 'en');
  }

  async updateCountry(
    actor: Principal,
    permissions: EffectivePermissions,
    id: string,
    dto: UpdateCountryDto,
    meta: RequestMeta,
  ) {
    this.authorise(permissions, {});
    await this.write(actor, meta, 'country', (tx) =>
      tx.country.update({
        where: { id },
        data: {
          code: dto.code,
          name: dto.name ? nameOf(dto.name) : undefined,
          description: descriptionOf(dto.description),
          isActive: dto.isActive,
        },
        select: { id: true },
      }),
    );
    return this.country(permissions, id, 'en');
  }

  /** The named country, or the only one while just one exists (as before countries were added). */
  private async countryFor(countryId: string | undefined): Promise<string> {
    if (countryId) {
      const found = await this.prisma.country.count({ where: { id: countryId } });
      if (found === 0) throw this.missingParent('Country');
      return countryId;
    }
    const all = await this.prisma.country.findMany({ select: { id: true }, take: 2 });
    if (all.length !== 1) {
      throw AppException.badRequest('Choose the country', undefined, ErrorCode.VALIDATION_FAILED);
    }
    return all[0].id;
  }

  // ----- states ------------------------------------------------------------------------------

  async listStates(permissions: EffectivePermissions, query: PlaceListQueryDto, lang: LanguageCode) {
    const where: Prisma.StateWhereInput = {
      ...statusFilter(query.status),
      ...searchFilter(query.search, true),
      ...(query.countryId ? { countryId: query.countryId } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.state.findMany({
        where,
        orderBy: { code: 'asc' },
        skip: query.skip,
        take: query.take,
        include: {
          country: { select: { id: true, name: true } },
          _count: { select: { districts: true } },
          createdBy: CREATED_BY,
        },
      }),
      this.prisma.state.count({ where }),
    ]);
    const canManage = permissions.covers(PERMISSION, {});
    return paginate(
      rows.map((r) => ({
        ...this.common(r, lang, canManage),
        code: r.code,
        defaultLanguageCode: r.defaultLanguageCode,
        country: this.ref(r.country, lang),
        counts: { districts: r._count.districts },
      })),
      total,
      query,
    );
  }

  async state(permissions: EffectivePermissions, id: string, lang: LanguageCode) {
    const r = await this.prisma.state.findUnique({
      where: { id },
      include: {
        country: { select: { id: true, name: true } },
        _count: { select: { districts: true, talukas: true, gramPanchayats: true } },
        createdBy: CREATED_BY,
      },
    });
    if (!r) throw AppException.notFound('State');
    return {
      ...this.common(r, lang, permissions.covers(PERMISSION, {})),
      code: r.code,
      defaultLanguageCode: r.defaultLanguageCode,
      country: this.ref(r.country, lang),
      counts: {
        districts: r._count.districts,
        talukas: r._count.talukas,
        panchayats: r._count.gramPanchayats,
      },
    };
  }

  async createState(
    actor: Principal,
    permissions: EffectivePermissions,
    dto: CreateStateDto,
    meta: RequestMeta,
  ) {
    this.authorise(permissions, {});
    const countryId = await this.countryFor(dto.countryId);
    const created = await this.write(actor, meta, 'state', (tx) =>
      tx.state.create({
        data: {
          countryId,
          code: dto.code,
          name: nameOf(dto.name),
          description: descriptionOf(dto.description),
          defaultLanguageCode: dto.defaultLanguageCode ?? 'gu',
          createdById: actor.userId,
        },
        select: { id: true },
      }),
    );
    return this.state(permissions, created.id, 'en');
  }

  async updateState(
    actor: Principal,
    permissions: EffectivePermissions,
    id: string,
    dto: UpdateStateDto,
    meta: RequestMeta,
  ) {
    this.authorise(permissions, {});
    await this.write(actor, meta, 'state', (tx) =>
      tx.state.update({
        where: { id },
        data: {
          code: dto.code,
          name: dto.name ? nameOf(dto.name) : undefined,
          description: descriptionOf(dto.description),
          defaultLanguageCode: dto.defaultLanguageCode,
          isActive: dto.isActive,
        },
        select: { id: true },
      }),
    );
    return this.state(permissions, id, 'en');
  }

  // ----- districts ---------------------------------------------------------------------------

  async listDistricts(permissions: EffectivePermissions, query: PlaceListQueryDto, lang: LanguageCode) {
    const where: Prisma.DistrictWhereInput = {
      ...statusFilter(query.status),
      ...searchFilter(query.search, true),
      ...(query.stateId ? { stateId: query.stateId } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.district.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        skip: query.skip,
        take: query.take,
        include: {
          state: { select: { id: true, name: true } },
          _count: { select: { talukas: true } },
          createdBy: CREATED_BY,
        },
      }),
      this.prisma.district.count({ where }),
    ]);
    return paginate(
      rows.map((r) => ({
        ...this.common(r, lang, permissions.covers(PERMISSION, { stateId: r.stateId })),
        code: r.code,
        state: this.ref(r.state, lang),
        counts: { talukas: r._count.talukas },
      })),
      total,
      query,
    );
  }

  async district(permissions: EffectivePermissions, id: string, lang: LanguageCode) {
    const r = await this.prisma.district.findUnique({
      where: { id },
      include: {
        state: { select: { id: true, name: true } },
        _count: { select: { talukas: true, gramPanchayats: true } },
        createdBy: CREATED_BY,
      },
    });
    if (!r) throw AppException.notFound('District');
    return {
      ...this.common(r, lang, permissions.covers(PERMISSION, { stateId: r.stateId })),
      code: r.code,
      state: this.ref(r.state, lang),
      counts: { talukas: r._count.talukas, panchayats: r._count.gramPanchayats },
    };
  }

  async createDistrict(
    actor: Principal,
    permissions: EffectivePermissions,
    dto: CreateDistrictDto,
    meta: RequestMeta,
  ) {
    const state = await this.prisma.state.findUnique({ where: { id: dto.stateId }, select: { id: true } });
    if (!state) throw this.missingParent('State');
    this.authorise(permissions, { stateId: state.id });
    const created = await this.write(actor, meta, 'district', (tx) =>
      tx.district.create({
        data: {
          stateId: state.id,
          code: dto.code,
          name: nameOf(dto.name),
          description: descriptionOf(dto.description),
          createdById: actor.userId,
        },
        select: { id: true },
      }),
    );
    return this.district(permissions, created.id, 'en');
  }

  async updateDistrict(
    actor: Principal,
    permissions: EffectivePermissions,
    id: string,
    dto: UpdateDistrictDto,
    meta: RequestMeta,
  ) {
    const current = await this.prisma.district.findUnique({ where: { id }, select: { stateId: true } });
    if (!current) throw AppException.notFound('District');
    this.authorise(permissions, { stateId: current.stateId });
    await this.write(actor, meta, 'district', (tx) =>
      tx.district.update({
        where: { id },
        data: {
          code: dto.code,
          name: dto.name ? nameOf(dto.name) : undefined,
          description: descriptionOf(dto.description),
          isActive: dto.isActive,
        },
        select: { id: true },
      }),
    );
    return this.district(permissions, id, 'en');
  }

  // ----- talukas -------------------------------------------------------------------------------

  async listTalukas(permissions: EffectivePermissions, query: PlaceListQueryDto, lang: LanguageCode) {
    const where: Prisma.TalukaWhereInput = {
      ...statusFilter(query.status),
      ...searchFilter(query.search, true),
      ...(query.stateId ? { stateId: query.stateId } : {}),
      ...(query.districtId ? { districtId: query.districtId } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.taluka.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        skip: query.skip,
        take: query.take,
        include: {
          state: { select: { id: true, name: true } },
          district: { select: { id: true, name: true } },
          _count: { select: { gramPanchayats: true } },
          createdBy: CREATED_BY,
        },
      }),
      this.prisma.taluka.count({ where }),
    ]);
    return paginate(
      rows.map((r) => ({
        ...this.common(
          r,
          lang,
          permissions.covers(PERMISSION, { stateId: r.stateId, districtId: r.districtId }),
        ),
        code: r.code,
        state: this.ref(r.state, lang),
        district: this.ref(r.district, lang),
        counts: { panchayats: r._count.gramPanchayats },
      })),
      total,
      query,
    );
  }

  async taluka(permissions: EffectivePermissions, id: string, lang: LanguageCode) {
    const r = await this.prisma.taluka.findUnique({
      where: { id },
      include: {
        state: { select: { id: true, name: true } },
        district: { select: { id: true, name: true } },
        _count: { select: { gramPanchayats: true } },
        createdBy: CREATED_BY,
      },
    });
    if (!r) throw AppException.notFound('Taluka');
    const villages = await this.prisma.village.count({ where: { talukaId: id } });
    return {
      ...this.common(
        r,
        lang,
        permissions.covers(PERMISSION, { stateId: r.stateId, districtId: r.districtId }),
      ),
      code: r.code,
      state: this.ref(r.state, lang),
      district: this.ref(r.district, lang),
      counts: { panchayats: r._count.gramPanchayats, villages },
    };
  }

  async createTaluka(
    actor: Principal,
    permissions: EffectivePermissions,
    dto: CreateTalukaDto,
    meta: RequestMeta,
  ) {
    const district = await this.prisma.district.findUnique({
      where: { id: dto.districtId },
      select: { id: true, stateId: true },
    });
    if (!district) throw this.missingParent('District');
    this.authorise(permissions, { stateId: district.stateId, districtId: district.id });
    const created = await this.write(actor, meta, 'taluka', (tx) =>
      tx.taluka.create({
        data: {
          districtId: district.id,
          stateId: district.stateId,
          code: dto.code,
          name: nameOf(dto.name),
          description: descriptionOf(dto.description),
          createdById: actor.userId,
        },
        select: { id: true },
      }),
    );
    return this.taluka(permissions, created.id, 'en');
  }

  async updateTaluka(
    actor: Principal,
    permissions: EffectivePermissions,
    id: string,
    dto: UpdateTalukaDto,
    meta: RequestMeta,
  ) {
    const current = await this.prisma.taluka.findUnique({
      where: { id },
      select: { stateId: true, districtId: true },
    });
    if (!current) throw AppException.notFound('Taluka');
    this.authorise(permissions, current);
    await this.write(actor, meta, 'taluka', (tx) =>
      tx.taluka.update({
        where: { id },
        data: {
          code: dto.code,
          name: dto.name ? nameOf(dto.name) : undefined,
          description: descriptionOf(dto.description),
          isActive: dto.isActive,
        },
        select: { id: true },
      }),
    );
    return this.taluka(permissions, id, 'en');
  }

  // ----- Gram Panchayats ---------------------------------------------------------------------

  async listPanchayats(permissions: EffectivePermissions, query: PlaceListQueryDto, lang: LanguageCode) {
    const where: Prisma.GramPanchayatWhereInput = {
      ...statusFilter(query.status),
      ...(query.search
        ? {
            OR: [
              ...searchFilter(query.search, false).OR!,
              { slug: { contains: query.search.toLowerCase() } },
            ],
          }
        : {}),
      ...(query.stateId ? { stateId: query.stateId } : {}),
      ...(query.districtId ? { districtId: query.districtId } : {}),
      ...(query.talukaId ? { talukaId: query.talukaId } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.gramPanchayat.findMany({
        where,
        orderBy: { slug: 'asc' },
        skip: query.skip,
        take: query.take,
        include: {
          state: { select: { id: true, name: true } },
          district: { select: { id: true, name: true } },
          taluka: { select: { id: true, name: true } },
          _count: { select: { villages: true } },
          createdBy: CREATED_BY,
        },
      }),
      this.prisma.gramPanchayat.count({ where }),
    ]);
    return paginate(
      rows.map((r) => this.panchayatView(r, permissions, lang)),
      total,
      query,
    );
  }

  async panchayat(permissions: EffectivePermissions, id: string, lang: LanguageCode) {
    const r = await this.prisma.gramPanchayat.findUnique({
      where: { id },
      include: {
        state: { select: { id: true, name: true } },
        district: { select: { id: true, name: true } },
        taluka: { select: { id: true, name: true } },
        _count: { select: { villages: true } },
        createdBy: CREATED_BY,
      },
    });
    if (!r) throw AppException.notFound('Gram Panchayat');
    return this.panchayatView(r, permissions, lang);
  }

  async createPanchayat(
    actor: Principal,
    permissions: EffectivePermissions,
    dto: CreatePanchayatDto,
    meta: RequestMeta,
  ) {
    const taluka = await this.prisma.taluka.findUnique({
      where: { id: dto.talukaId },
      select: { id: true, districtId: true, stateId: true },
    });
    if (!taluka) throw this.missingParent('Taluka');
    this.authorise(permissions, {
      stateId: taluka.stateId,
      districtId: taluka.districtId,
      talukaId: taluka.id,
    });
    const created = await this.write(actor, meta, 'Gram Panchayat', (tx) =>
      tx.gramPanchayat.create({
        data: {
          talukaId: taluka.id,
          districtId: taluka.districtId,
          stateId: taluka.stateId,
          name: nameOf(dto.name),
          slug: dto.slug,
          lgdCode: dto.lgdCode,
          isGroupPanchayat: dto.isGroupPanchayat ?? false,
          createdById: actor.userId,
        },
        select: { id: true },
      }),
    );
    return this.panchayat(permissions, created.id, 'en');
  }

  async updatePanchayat(
    actor: Principal,
    permissions: EffectivePermissions,
    id: string,
    dto: UpdatePanchayatDto,
    meta: RequestMeta,
  ) {
    const current = await this.prisma.gramPanchayat.findUnique({
      where: { id },
      select: { stateId: true, districtId: true, talukaId: true },
    });
    if (!current) throw AppException.notFound('Gram Panchayat');
    this.authorise(permissions, current);
    await this.write(actor, meta, 'Gram Panchayat', (tx) =>
      tx.gramPanchayat.update({
        where: { id },
        data: {
          name: dto.name ? nameOf(dto.name) : undefined,
          slug: dto.slug,
          isGroupPanchayat: dto.isGroupPanchayat,
          isActive: dto.isActive,
        },
        select: { id: true },
      }),
    );
    return this.panchayat(permissions, id, 'en');
  }

  // ----- villages ------------------------------------------------------------------------------
  // A village belongs to a taluka; its Gram Panchayat is optional and can be set once, later.

  async listVillages(permissions: EffectivePermissions, query: PlaceListQueryDto, lang: LanguageCode) {
    const where: Prisma.VillageWhereInput = {
      ...statusFilter(query.status),
      ...searchFilter(query.search, true),
      ...(query.stateId ? { stateId: query.stateId } : {}),
      ...(query.districtId ? { districtId: query.districtId } : {}),
      ...(query.talukaId ? { talukaId: query.talukaId } : {}),
      ...(query.gramPanchayatId ? { gramPanchayatId: query.gramPanchayatId } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.village.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        skip: query.skip,
        take: query.take,
        include: VILLAGE_INCLUDE,
      }),
      this.prisma.village.count({ where }),
    ]);
    return paginate(
      rows.map((r) => this.villageView(r, permissions, lang)),
      total,
      query,
    );
  }

  async village(permissions: EffectivePermissions, id: string, lang: LanguageCode) {
    const r = await this.prisma.village.findUnique({ where: { id }, include: VILLAGE_INCLUDE });
    if (!r) throw AppException.notFound('Village');
    return this.villageView(r, permissions, lang);
  }

  async createVillage(
    actor: Principal,
    permissions: EffectivePermissions,
    dto: CreateVillageDto,
    meta: RequestMeta,
  ) {
    // Either may be given; with only the Gram Panchayat (as before), the taluka is its taluka.
    const gp = dto.gramPanchayatId ? await this.panchayatPlace(dto.gramPanchayatId) : null;
    const talukaId = dto.talukaId ?? gp?.talukaId;
    if (!talukaId) {
      throw AppException.badRequest('Choose the taluka', undefined, ErrorCode.VALIDATION_FAILED);
    }
    const taluka = await this.prisma.taluka.findUnique({
      where: { id: talukaId },
      select: { id: true, districtId: true, stateId: true },
    });
    if (!taluka) throw this.missingParent('Taluka');
    if (gp && gp.talukaId !== taluka.id) throw this.panchayatElsewhere();
    const place = {
      stateId: taluka.stateId,
      districtId: taluka.districtId,
      talukaId: taluka.id,
      gramPanchayatId: gp?.id ?? null,
    };
    this.authorise(permissions, place);
    const created = await this.write(actor, meta, 'village', (tx) =>
      tx.village.create({
        data: {
          talukaId: taluka.id,
          districtId: taluka.districtId,
          stateId: taluka.stateId,
          gramPanchayatId: gp?.id ?? null,
          code: dto.code,
          pincode: dto.pincode,
          lgdCode: dto.lgdCode,
          name: nameOf(dto.name),
          description: descriptionOf(dto.description),
          createdById: actor.userId,
        },
        select: { id: true },
      }),
    );
    return this.village(permissions, created.id, 'en');
  }

  async updateVillage(
    actor: Principal,
    permissions: EffectivePermissions,
    id: string,
    dto: UpdateVillageDto,
    meta: RequestMeta,
  ) {
    const current = await this.prisma.village.findUnique({
      where: { id },
      select: { stateId: true, districtId: true, talukaId: true, gramPanchayatId: true },
    });
    if (!current) throw AppException.notFound('Village');
    this.authorise(permissions, current);
    let link: string | undefined;
    if (dto.gramPanchayatId !== undefined && dto.gramPanchayatId !== current.gramPanchayatId) {
      if (current.gramPanchayatId) {
        throw AppException.conflict(
          'The Gram Panchayat of a village cannot be changed: its residents and records belong to it',
        );
      }
      const gp = await this.panchayatPlace(dto.gramPanchayatId);
      if (gp.talukaId !== current.talukaId) throw this.panchayatElsewhere();
      link = gp.id;
    }
    await this.write(actor, meta, 'village', (tx) =>
      tx.village.update({
        where: { id },
        data: {
          gramPanchayatId: link,
          code: dto.code,
          pincode: dto.pincode,
          name: dto.name ? nameOf(dto.name) : undefined,
          description: descriptionOf(dto.description),
          isActive: dto.isActive,
        },
        select: { id: true },
      }),
    );
    return this.village(permissions, id, 'en');
  }

  private async panchayatPlace(id: string) {
    const gp = await this.prisma.gramPanchayat.findUnique({
      where: { id },
      select: { id: true, stateId: true, districtId: true, talukaId: true },
    });
    if (!gp) throw this.missingParent('Gram Panchayat');
    return gp;
  }

  private panchayatElsewhere(): AppException {
    return AppException.badRequest(
      "The Gram Panchayat must be in the village's taluka",
      undefined,
      ErrorCode.VALIDATION_FAILED,
    );
  }

  // ----- helpers -------------------------------------------------------------------------------

  private authorise(permissions: EffectivePermissions, parent: Place): void {
    if (!permissions.covers(PERMISSION, parent)) throw outOfScope();
  }

  private missingParent(what: string): AppException {
    return AppException.badRequest(`${what} not found`, undefined, ErrorCode.INVALID_REFERENCE);
  }

  /** Runs a write as the actor (audited by the database); a repeated name or code is a 409. */
  private async write<T>(
    actor: Principal,
    meta: RequestMeta,
    what: string,
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    try {
      return await withActor(this.prisma, { actorId: actor.userId, requestId: meta.requestId }, work);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw AppException.conflict(`A ${what} with this name or code already exists here`);
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw AppException.notFound(what.charAt(0).toUpperCase() + what.slice(1));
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

  private common(
    r: {
      id: string;
      name: unknown;
      description?: unknown;
      isActive: boolean;
      createdAt: Date;
      updatedAt: Date;
      createdBy: { id: string; fullName: string | null } | null;
    },
    lang: LanguageCode,
    canManage: boolean,
  ) {
    return {
      id: r.id,
      /** Every language, for editing. */
      name: r.name as LocalizedText,
      /** In the request language (falls back to another). */
      displayName: resolveLocalized(r.name, lang),
      description: r.description ?? null,
      isActive: r.isActive,
      createdBy: r.createdBy,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      /** Whether the caller may edit or deactivate it (the API checks again on every write). */
      canManage,
    };
  }

  private ref(node: { id: string; name: unknown }, lang: LanguageCode) {
    return { id: node.id, name: resolveLocalized(node.name, lang) };
  }

  private panchayatView(
    r: Prisma.GramPanchayatGetPayload<{
      include: {
        state: { select: { id: true; name: true } };
        district: { select: { id: true; name: true } };
        taluka: { select: { id: true; name: true } };
        _count: { select: { villages: true } };
        createdBy: typeof CREATED_BY;
      };
    }>,
    permissions: EffectivePermissions,
    lang: LanguageCode,
  ) {
    const place = { stateId: r.stateId, districtId: r.districtId, talukaId: r.talukaId };
    return {
      ...this.common(r, lang, permissions.covers(PERMISSION, place)),
      slug: r.slug,
      lgdCode: r.lgdCode,
      isGroupPanchayat: r.isGroupPanchayat,
      state: this.ref(r.state, lang),
      district: this.ref(r.district, lang),
      taluka: this.ref(r.taluka, lang),
      counts: { villages: r._count.villages },
    };
  }

  private villageView(
    r: Prisma.VillageGetPayload<{ include: typeof VILLAGE_INCLUDE }>,
    permissions: EffectivePermissions,
    lang: LanguageCode,
  ) {
    const place = {
      stateId: r.stateId,
      districtId: r.districtId,
      talukaId: r.talukaId,
      gramPanchayatId: r.gramPanchayatId,
    };
    return {
      ...this.common(r, lang, permissions.covers(PERMISSION, place)),
      code: r.code,
      pincode: r.pincode,
      lgdCode: r.lgdCode,
      state: this.ref(r.taluka.state, lang),
      district: this.ref(r.taluka.district, lang),
      taluka: this.ref(r.taluka, lang),
      /** null: not yet linked to a Gram Panchayat. */
      gramPanchayat: r.gramPanchayat ? this.ref(r.gramPanchayat, lang) : null,
    };
  }
}

const VILLAGE_INCLUDE = {
  taluka: {
    select: {
      id: true,
      name: true,
      state: { select: { id: true, name: true } },
      district: { select: { id: true, name: true } },
    },
  },
  gramPanchayat: { select: { id: true, name: true } },
  createdBy: { select: { id: true, fullName: true } },
} as const;

/** A unique index refused the row (Prisma's P2002, or the raw PostgreSQL code for expression indexes). */
function isUniqueViolation(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return true;
  return /23505|unique constraint/i.test(error instanceof Error ? error.message : '');
}
