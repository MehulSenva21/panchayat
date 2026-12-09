import { Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception';
import { paginate, type PaginationQueryDto } from '../../common/dto/pagination.dto';
import { type LanguageCode, resolveLocalized } from '../../common/i18n/localized-text';
import { type Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { type EffectivePermissions } from '../access/effective-permissions';
import { type ScopePanchayatsQueryDto } from './dto/geography.dto';
import { panchayatFilters } from './scope-filter';

/** Public visibility: the node and all its ancestors are onboarded (active). */
const VISIBLE_COUNTRY = { isActive: true } satisfies Prisma.CountryWhereInput;
const VISIBLE_STATE = { isActive: true, country: VISIBLE_COUNTRY } satisfies Prisma.StateWhereInput;
const VISIBLE_DISTRICT = { isActive: true, state: VISIBLE_STATE } satisfies Prisma.DistrictWhereInput;
const VISIBLE_TALUKA = { isActive: true, district: VISIBLE_DISTRICT } satisfies Prisma.TalukaWhereInput;
const VISIBLE_PANCHAYAT = {
  isActive: true,
  state: VISIBLE_STATE,
  district: VISIBLE_DISTRICT,
  taluka: VISIBLE_TALUKA,
} satisfies Prisma.GramPanchayatWhereInput;

const byName = <T extends { name: string | null }>(a: T, b: T) => (a.name ?? '').localeCompare(b.name ?? '');

/**
 * Public geography (for choosing a home place) and the administrator's own Panchayat list.
 * Public answers contain only onboarded places and only names and ids; anything hidden or unknown
 * is 404. The administrator list is derived from the caller's own permission scopes; query filters
 * can only narrow it.
 */
@Injectable()
export class GeographyService {
  constructor(private readonly prisma: PrismaService) {}

  async countries(lang: LanguageCode) {
    const rows = await this.prisma.country.findMany({
      where: VISIBLE_COUNTRY,
      select: { id: true, code: true, name: true },
    });
    return rows.map((r) => ({ id: r.id, code: r.code, name: resolveLocalized(r.name, lang) })).sort(byName);
  }

  /** Onboarded states, of one country when countryId is given. */
  async states(lang: LanguageCode, countryId?: string) {
    if (countryId) {
      await this.require(
        this.prisma.country.count({ where: { id: countryId, ...VISIBLE_COUNTRY } }),
        'Country',
      );
    }
    const rows = await this.prisma.state.findMany({
      where: { ...VISIBLE_STATE, ...(countryId ? { countryId } : {}) },
      select: { id: true, code: true, name: true },
    });
    return rows.map((r) => ({ id: r.id, code: r.code, name: resolveLocalized(r.name, lang) })).sort(byName);
  }

  async districts(stateId: string, lang: LanguageCode) {
    await this.require(this.prisma.state.count({ where: { id: stateId, ...VISIBLE_STATE } }), 'State');
    const rows = await this.prisma.district.findMany({
      where: { stateId, ...VISIBLE_DISTRICT },
      select: { id: true, name: true },
    });
    return rows.map((r) => ({ id: r.id, name: resolveLocalized(r.name, lang) })).sort(byName);
  }

  async talukas(districtId: string, lang: LanguageCode) {
    await this.require(
      this.prisma.district.count({ where: { id: districtId, ...VISIBLE_DISTRICT } }),
      'District',
    );
    const rows = await this.prisma.taluka.findMany({
      where: { districtId, ...VISIBLE_TALUKA },
      select: { id: true, name: true },
    });
    return rows.map((r) => ({ id: r.id, name: resolveLocalized(r.name, lang) })).sort(byName);
  }

  async panchayats(talukaId: string, query: PaginationQueryDto, lang: LanguageCode) {
    await this.require(this.prisma.taluka.count({ where: { id: talukaId, ...VISIBLE_TALUKA } }), 'Taluka');
    const where = { talukaId, ...VISIBLE_PANCHAYAT } satisfies Prisma.GramPanchayatWhereInput;
    const [rows, total] = await Promise.all([
      this.prisma.gramPanchayat.findMany({
        where,
        orderBy: { slug: 'asc' },
        skip: query.skip,
        take: query.take,
        select: { id: true, slug: true, name: true },
      }),
      this.prisma.gramPanchayat.count({ where }),
    ]);
    return paginate(
      rows.map((r) => ({ id: r.id, slug: r.slug, name: resolveLocalized(r.name, lang) })),
      total,
      query,
    );
  }

  /**
   * Villages of a taluka that a resident can choose as their home: active, and linked to an
   * onboarded Gram Panchayat (the home Panchayat is the village's). Villages without a Panchayat
   * are left out until an administrator links them.
   */
  async talukaVillages(talukaId: string, lang: LanguageCode) {
    await this.require(this.prisma.taluka.count({ where: { id: talukaId, ...VISIBLE_TALUKA } }), 'Taluka');
    const rows = await this.prisma.village.findMany({
      where: { talukaId, isActive: true, gramPanchayat: VISIBLE_PANCHAYAT },
      select: { id: true, name: true, gramPanchayatId: true },
    });
    return rows
      .map((r) => ({ id: r.id, name: resolveLocalized(r.name, lang), gramPanchayatId: r.gramPanchayatId }))
      .sort(byName);
  }

  /** Villages, wards and active localities of one onboarded Panchayat. */
  async places(gramPanchayatId: string, lang: LanguageCode) {
    await this.require(
      this.prisma.gramPanchayat.count({ where: { id: gramPanchayatId, ...VISIBLE_PANCHAYAT } }),
      'Gram Panchayat',
    );
    const [villages, wards, localities] = await Promise.all([
      // Deactivated villages are not offered; records that already use one keep it.
      this.prisma.village.findMany({
        where: { gramPanchayatId, isActive: true },
        select: { id: true, name: true },
      }),
      this.prisma.ward.findMany({
        where: { gramPanchayatId },
        orderBy: { number: 'asc' },
        select: { id: true, number: true, name: true, villageId: true },
      }),
      this.prisma.locality.findMany({
        where: { gramPanchayatId, isActive: true },
        select: {
          id: true,
          name: true,
          villageId: true,
          wardId: true,
          parentId: true,
          type: { select: { code: true, name: true } },
        },
      }),
    ]);
    return {
      villages: villages.map((v) => ({ id: v.id, name: resolveLocalized(v.name, lang) })).sort(byName),
      wards: wards.map((w) => ({
        id: w.id,
        number: w.number,
        name: resolveLocalized(w.name, lang),
        villageId: w.villageId,
      })),
      localities: localities
        .map((l) => ({
          id: l.id,
          name: resolveLocalized(l.name, lang),
          villageId: l.villageId,
          wardId: l.wardId,
          parentId: l.parentId,
          type: { code: l.type.code, name: resolveLocalized(l.type.name, lang) },
        }))
        .sort(byName),
    };
  }

  /** Panchayats the caller administers (any or one given permission), optionally narrowed. */
  async myPanchayats(permissions: EffectivePermissions, query: ScopePanchayatsQueryDto, lang: LanguageCode) {
    const scopes = query.permission
      ? permissions.scopes(query.permission)
      : Object.values(permissions.data.permissions).flat();
    const covered = panchayatFilters(scopes);
    if (!covered) return paginate([], 0, query);
    const where: Prisma.GramPanchayatWhereInput = {
      AND: [
        { OR: covered },
        ...(query.districtId ? [{ districtId: query.districtId }] : []),
        ...(query.talukaId ? [{ talukaId: query.talukaId }] : []),
      ],
    };
    const [rows, total] = await Promise.all([
      this.prisma.gramPanchayat.findMany({
        where,
        orderBy: { slug: 'asc' },
        skip: query.skip,
        take: query.take,
        select: {
          id: true,
          slug: true,
          name: true,
          isActive: true,
          stateId: true,
          districtId: true,
          talukaId: true,
          taluka: { select: { name: true } },
          district: { select: { name: true } },
        },
      }),
      this.prisma.gramPanchayat.count({ where }),
    ]);
    return paginate(
      rows.map((r) => ({
        id: r.id,
        slug: r.slug,
        name: resolveLocalized(r.name, lang),
        isActive: r.isActive,
        stateId: r.stateId,
        district: { id: r.districtId, name: resolveLocalized(r.district.name, lang) },
        taluka: { id: r.talukaId, name: resolveLocalized(r.taluka.name, lang) },
      })),
      total,
      query,
    );
  }

  private async require(count: Promise<number>, what: string): Promise<void> {
    if ((await count) === 0) throw AppException.notFound(what);
  }
}
