import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { Public } from '../../common/decorators/public.decorator';
import { Lang } from '../../common/i18n/lang.decorator';
import { type LanguageCode } from '../../common/i18n/localized-text';
import { RateLimit } from '../../infrastructure/rate-limit/rate-limits';
import { type EffectivePermissions } from '../access/effective-permissions';
import { Permissions, RequireStaff } from '../access/permissions.decorator';
import { ScopePanchayatsQueryDto } from './dto/geography.dto';
import { GeographyService } from './geography.service';

@ApiTags('public: geography')
@Public()
@Controller({ path: 'public/geography', version: '1' })
export class PublicGeographyController {
  constructor(private readonly geography: GeographyService) {}

  @Get('countries')
  @ApiOperation({ summary: 'Active countries' })
  async countries(@Lang() lang: LanguageCode) {
    return { data: await this.geography.countries(lang) };
  }

  @Get('countries/:countryId/states')
  @ApiOperation({ summary: 'Onboarded states of a country' })
  async countryStates(@Param('countryId', ParseUUIDPipe) countryId: string, @Lang() lang: LanguageCode) {
    return { data: await this.geography.states(lang, countryId) };
  }

  @Get('states')
  @ApiOperation({ summary: 'Onboarded states (of every active country)' })
  async states(@Lang() lang: LanguageCode) {
    return { data: await this.geography.states(lang) };
  }

  @Get('states/:stateId/districts')
  async districts(@Param('stateId', ParseUUIDPipe) stateId: string, @Lang() lang: LanguageCode) {
    return { data: await this.geography.districts(stateId, lang) };
  }

  @Get('districts/:districtId/talukas')
  async talukas(@Param('districtId', ParseUUIDPipe) districtId: string, @Lang() lang: LanguageCode) {
    return { data: await this.geography.talukas(districtId, lang) };
  }

  @Get('talukas/:talukaId/panchayats')
  @ApiOperation({ summary: 'Onboarded Gram Panchayats of a taluka' })
  async panchayats(
    @Param('talukaId', ParseUUIDPipe) talukaId: string,
    @Query() query: PaginationQueryDto,
    @Lang() lang: LanguageCode,
  ) {
    return this.geography.panchayats(talukaId, query, lang);
  }

  @Get('talukas/:talukaId/villages')
  @ApiOperation({
    summary: 'Villages of a taluka that can be chosen as a home (active, with an onboarded Gram Panchayat)',
  })
  async villages(@Param('talukaId', ParseUUIDPipe) talukaId: string, @Lang() lang: LanguageCode) {
    return { data: await this.geography.talukaVillages(talukaId, lang) };
  }

  @Get('panchayats/:gramPanchayatId/places')
  @ApiOperation({ summary: 'Villages, wards and localities of a Panchayat (for choosing a home place)' })
  async places(@Param('gramPanchayatId', ParseUUIDPipe) id: string, @Lang() lang: LanguageCode) {
    return { data: await this.geography.places(id, lang) };
  }
}

@ApiTags('admin: scope')
@ApiBearerAuth('access-token')
@Controller({ path: 'admin/scope', version: '1' })
export class AdminScopeController {
  constructor(private readonly geography: GeographyService) {}

  @Get('panchayats')
  @RequireStaff()
  @RateLimit('scopeListing')
  @ApiOperation({
    summary: 'Gram Panchayats I administer (from my own role and grant scopes, including inactive ones)',
  })
  async panchayats(
    @Permissions() permissions: EffectivePermissions,
    @Query() query: ScopePanchayatsQueryDto,
    @Lang() lang: LanguageCode,
  ) {
    return this.geography.myPanchayats(permissions, query, lang);
  }
}
