import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type Principal, type RequestMeta } from '../../common/auth/principal';
import { CurrentUser, ReqMeta } from '../../common/decorators/current-user.decorator';
import { Lang } from '../../common/i18n/lang.decorator';
import { type LanguageCode } from '../../common/i18n/localized-text';
import { type EffectivePermissions } from '../access/effective-permissions';
import { Permissions, RequirePermissions } from '../access/permissions.decorator';
import { AdminGeographyService } from './admin-geography.service';
import {
  CreateDistrictDto,
  CreatePanchayatDto,
  CreateCountryDto,
  CreateStateDto,
  CreateTalukaDto,
  CreateVillageDto,
  PlaceListQueryDto,
  UpdateDistrictDto,
  UpdatePanchayatDto,
  UpdateCountryDto,
  UpdateStateDto,
  UpdateTalukaDto,
  UpdateVillageDto,
} from './dto/admin-geography.dto';

const RULES =
  'Needs geography.manage at a scope covering the parent (national for countries and states, the state for ' +
  'districts, the district for talukas, the taluka for Gram Panchayats and villages; the Panchayat for its own ' +
  'villages); 403 OUT_OF_SCOPE ' +
  'otherwise. 409 when the name (English or Gujarati, any case) or code is already used under the same parent. ' +
  'There is no delete: deactivate with isActive=false.';

/**
 * Geographic Management: lists (including inactive places), details, create, edit and
 * (de)activate for countries, states, districts, talukas, Gram Panchayats and villages.
 */
@ApiTags('admin: geography')
@ApiBearerAuth('access-token')
@RequirePermissions('geography.manage')
@Controller({ path: 'admin/geography', version: '1' })
export class AdminGeographyController {
  constructor(private readonly geography: AdminGeographyService) {}

  // ----- countries -----
  @Get('countries')
  @ApiOperation({ summary: 'Countries (search, status filter, paginated)' })
  listCountries(
    @Permissions() p: EffectivePermissions,
    @Query() q: PlaceListQueryDto,
    @Lang() lang: LanguageCode,
  ) {
    return this.geography.listCountries(p, q, lang);
  }

  @Get('countries/:id')
  async country(
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Lang() l: LanguageCode,
  ) {
    return { data: await this.geography.country(p, id, l) };
  }

  @Post('countries')
  @ApiOperation({ summary: 'Add a country (inactive until switched on)', description: RULES })
  async createCountry(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Body() dto: CreateCountryDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.geography.createCountry(actor, p, dto, meta) };
  }

  @Patch('countries/:id')
  @ApiOperation({ summary: 'Edit or (de)activate a country', description: RULES })
  async updateCountry(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCountryDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.geography.updateCountry(actor, p, id, dto, meta) };
  }

  // ----- states -----
  @Get('states')
  @ApiOperation({ summary: 'States (search, status filter, paginated)' })
  listStates(
    @Permissions() p: EffectivePermissions,
    @Query() q: PlaceListQueryDto,
    @Lang() lang: LanguageCode,
  ) {
    return this.geography.listStates(p, q, lang);
  }

  @Get('states/:id')
  async state(
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Lang() l: LanguageCode,
  ) {
    return { data: await this.geography.state(p, id, l) };
  }

  @Post('states')
  @ApiOperation({ summary: 'Add a state (inactive until switched on)', description: RULES })
  async createState(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Body() dto: CreateStateDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.geography.createState(actor, p, dto, meta) };
  }

  @Patch('states/:id')
  @ApiOperation({ summary: 'Edit or (de)activate a state', description: RULES })
  async updateState(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateStateDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.geography.updateState(actor, p, id, dto, meta) };
  }

  // ----- districts -----
  @Get('districts')
  @ApiOperation({ summary: 'Districts (filter by state; search, status, paginated)' })
  listDistricts(
    @Permissions() p: EffectivePermissions,
    @Query() q: PlaceListQueryDto,
    @Lang() lang: LanguageCode,
  ) {
    return this.geography.listDistricts(p, q, lang);
  }

  @Get('districts/:id')
  async district(
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Lang() l: LanguageCode,
  ) {
    return { data: await this.geography.district(p, id, l) };
  }

  @Post('districts')
  @ApiOperation({ summary: 'Add a district to a state', description: RULES })
  async createDistrict(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Body() dto: CreateDistrictDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.geography.createDistrict(actor, p, dto, meta) };
  }

  @Patch('districts/:id')
  @ApiOperation({ summary: 'Edit or (de)activate a district (its state cannot change)', description: RULES })
  async updateDistrict(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDistrictDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.geography.updateDistrict(actor, p, id, dto, meta) };
  }

  // ----- talukas -----
  @Get('talukas')
  @ApiOperation({ summary: 'Talukas (filter by state or district; search, status, paginated)' })
  listTalukas(
    @Permissions() p: EffectivePermissions,
    @Query() q: PlaceListQueryDto,
    @Lang() lang: LanguageCode,
  ) {
    return this.geography.listTalukas(p, q, lang);
  }

  @Get('talukas/:id')
  async taluka(
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Lang() l: LanguageCode,
  ) {
    return { data: await this.geography.taluka(p, id, l) };
  }

  @Post('talukas')
  @ApiOperation({ summary: 'Add a taluka to a district', description: RULES })
  async createTaluka(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Body() dto: CreateTalukaDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.geography.createTaluka(actor, p, dto, meta) };
  }

  @Patch('talukas/:id')
  @ApiOperation({ summary: 'Edit or (de)activate a taluka (its district cannot change)', description: RULES })
  async updateTaluka(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTalukaDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.geography.updateTaluka(actor, p, id, dto, meta) };
  }

  // ----- Gram Panchayats -----
  @Get('panchayats')
  @ApiOperation({
    summary: 'Gram Panchayats (filter by state, district or taluka; search, status, paginated)',
  })
  listPanchayats(
    @Permissions() p: EffectivePermissions,
    @Query() q: PlaceListQueryDto,
    @Lang() lang: LanguageCode,
  ) {
    return this.geography.listPanchayats(p, q, lang);
  }

  @Get('panchayats/:id')
  async panchayat(
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Lang() l: LanguageCode,
  ) {
    return { data: await this.geography.panchayat(p, id, l) };
  }

  @Post('panchayats')
  @ApiOperation({
    summary: 'Add a Gram Panchayat to a taluka (inactive until onboarded)',
    description: RULES,
  })
  async createPanchayat(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Body() dto: CreatePanchayatDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.geography.createPanchayat(actor, p, dto, meta) };
  }

  @Patch('panchayats/:id')
  @ApiOperation({
    summary: 'Edit or (de)activate a Gram Panchayat (its taluka cannot change)',
    description: RULES,
  })
  async updatePanchayat(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePanchayatDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.geography.updatePanchayat(actor, p, id, dto, meta) };
  }

  // ----- villages -----
  @Get('villages')
  @ApiOperation({
    summary: 'Villages (filter by state, district, taluka or Panchayat; search, status, paginated)',
  })
  listVillages(
    @Permissions() p: EffectivePermissions,
    @Query() q: PlaceListQueryDto,
    @Lang() lang: LanguageCode,
  ) {
    return this.geography.listVillages(p, q, lang);
  }

  @Get('villages/:id')
  async village(
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Lang() l: LanguageCode,
  ) {
    return { data: await this.geography.village(p, id, l) };
  }

  @Post('villages')
  @ApiOperation({ summary: 'Add a village to a Gram Panchayat', description: RULES })
  async createVillage(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Body() dto: CreateVillageDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.geography.createVillage(actor, p, dto, meta) };
  }

  @Patch('villages/:id')
  @ApiOperation({
    summary: 'Edit or (de)activate a village (its Panchayat cannot change)',
    description: RULES,
  })
  async updateVillage(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateVillageDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.geography.updateVillage(actor, p, id, dto, meta) };
  }
}
