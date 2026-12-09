import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { type Request, type Response } from 'express';
import { type Principal, type RequestMeta } from '../../common/auth/principal';
import { CurrentUser, ReqMeta } from '../../common/decorators/current-user.decorator';
import { AppException } from '../../common/errors/app.exception';
import { Lang } from '../../common/i18n/lang.decorator';
import { type LanguageCode } from '../../common/i18n/localized-text';
import { RateLimit } from '../../infrastructure/rate-limit/rate-limits';
import { type EffectivePermissions } from '../access/effective-permissions';
import { Permissions, RequirePermissions, RequireStaff } from '../access/permissions.decorator';
import { PROFILE_PHOTO_MAX_BYTES } from '../files/image-checks';
import { type UploadedImage } from '../files/record-image.service';
import {
  CreateOfficerDto,
  CreateOfficerTypeDto,
  GiveAccountDto,
  OfficerListQueryDto,
  OfficerTypeListQueryDto,
  RemoveAccountDto,
  TransferOfficerDto,
  UpdateOfficerDto,
  UpdateOfficerTypeDto,
} from './dto/officer.dto';
import { OfficersService } from './officers.service';

const RULES =
  "Needs departments.manage at a scope covering the officer's posting (403 OUT_OF_SCOPE otherwise). The posting " +
  "must lie within the department's area and the department must be active (400). 409 when the employee ID is taken.";

/** Officer types: a national list (changes need departments.manage at national scope). */
@ApiTags('admin: officers')
@ApiBearerAuth('access-token')
@RequireStaff()
@Controller({ path: 'admin/officer-types', version: '1' })
export class OfficerTypesController {
  constructor(private readonly officers: OfficersService) {}

  @Get()
  @ApiOperation({ summary: 'Officer types (for forms; default: active only)' })
  async list(
    @Permissions() p: EffectivePermissions,
    @Query() q: OfficerTypeListQueryDto,
    @Lang() lang: LanguageCode,
  ) {
    return { data: await this.officers.listTypes(p, q, lang) };
  }

  @Post()
  @RequirePermissions('departments.manage')
  @ApiOperation({ summary: 'Add an officer type (national scope); 409 when the code or name is taken' })
  async create(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Body() dto: CreateOfficerTypeDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.officers.createType(actor, p, dto, meta) };
  }

  @Patch(':id')
  @RequirePermissions('departments.manage')
  @ApiOperation({ summary: 'Edit or (de)activate an officer type (national scope)' })
  async update(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateOfficerTypeDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.officers.updateType(actor, p, id, dto, meta) };
  }
}

/**
 * Department officers: profiles, transfers and their history, photos, and sign-in access (given
 * separately, through the DEPARTMENT_OFFICER role appointment; a profile never creates an account).
 */
@ApiTags('admin: officers')
@ApiBearerAuth('access-token')
@RequirePermissions('departments.manage')
@Controller({ path: 'admin/officers', version: '1' })
export class OfficersController {
  constructor(private readonly officers: OfficersService) {}

  @Get()
  @ApiOperation({ summary: 'Officers posted in the area you administer (search and filters; paginated)' })
  list(@Permissions() p: EffectivePermissions, @Query() q: OfficerListQueryDto, @Lang() lang: LanguageCode) {
    return this.officers.list(p, q, lang);
  }

  @Get(':id')
  async get(
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Lang() lang: LanguageCode,
  ) {
    return { data: await this.officers.get(p, id, lang) };
  }

  @Post()
  @ApiOperation({ summary: 'Add an officer profile (no sign-in account is created)', description: RULES })
  async create(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Body() dto: CreateOfficerDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.officers.create(actor, p, dto, meta) };
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Edit the profile, type, designation or status',
    description: `${RULES} Inactive or retired needs the sign-in access removed first (409).`,
  })
  async update(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateOfficerDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.officers.update(actor, p, id, dto, meta) };
  }

  @Post(':id/transfer')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Transfer to another department and/or posting (with a reason)',
    description:
      `${RULES} Needs authority over both postings. An officer with sign-in access keeps it: the officer role ` +
      'moves with them (roles.assign at both places).',
  })
  async transfer(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TransferOfficerDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.officers.transfer(actor, p, id, dto, meta) };
  }

  @Get(':id/history')
  @ApiOperation({ summary: 'Appointment, transfers, redesignations and status changes, newest first' })
  async history(
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Lang() lang: LanguageCode,
  ) {
    return { data: await this.officers.history(p, id, lang) };
  }

  @Put(':id/photo')
  @RateLimit('recordImage')
  @UseInterceptors(
    FileInterceptor('image', {
      limits: { fileSize: PROFILE_PHOTO_MAX_BYTES, files: 1, fields: 0, parts: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['image'],
      properties: {
        image: { type: 'string', format: 'binary', description: 'JPEG, PNG or WebP, up to 5 MB' },
      },
    },
  })
  @ApiOperation({ summary: "Add or replace the officer's photo (stored as a private WebP)" })
  async putPhoto(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: UploadedImage | undefined,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.officers.putPhoto(actor, p, id, file, meta) };
  }

  @Delete(':id/photo')
  @RateLimit('recordImage')
  async deletePhoto(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.officers.deletePhoto(actor, p, id, meta) };
  }

  @Get(':id/photo')
  @ApiProduces('image/webp')
  async getPhoto(
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile | undefined> {
    const photo = await this.officers.readPhoto(p, id);
    if (!photo) throw AppException.notFound('Officer photo');
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('ETag', photo.etag);
    if (req.headers['if-none-match'] === photo.etag) {
      res.status(HttpStatus.NOT_MODIFIED);
      return undefined;
    }
    return new StreamableFile(photo.bytes, {
      type: 'image/webp',
      disposition: 'inline; filename="officer-photo.webp"',
      length: photo.bytes.length,
    });
  }

  @Post(':id/account')
  @RateLimit('userLookup')
  @ApiOperation({
    summary: 'Give sign-in access (appoints the DEPARTMENT_OFFICER role by mobile number, then links it)',
    description:
      'Uses the rules of POST /admin/officials: roles.assign and an administrator role above DEPARTMENT_OFFICER for ' +
      'the posting (403 ROLE_NOT_ASSIGNABLE / OUT_OF_SCOPE), never oneself; the account is created when the number ' +
      'has none (the officer accepts the terms at their first SMS sign-in). Active officers only (409).',
  })
  async giveAccount(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: GiveAccountDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.officers.giveAccount(actor, p, id, dto, meta) };
  }

  @Post(':id/account/remove')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Remove sign-in access (revokes the officer role for this department, unlinks it)',
  })
  async removeAccount(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RemoveAccountDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.officers.removeAccount(actor, p, id, dto, meta) };
  }
}
