import {
  Body,
  Controller,
  Delete,
  Get,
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
import { DepartmentsService } from './departments.service';
import {
  CreateDepartmentDto,
  DepartmentListQueryDto,
  DepartmentOptionsQueryDto,
  UpdateDepartmentDto,
} from './dto/department.dto';

const RULES =
  "Needs departments.manage at a scope covering the department's area (national scope for national " +
  'departments); 403 OUT_OF_SCOPE otherwise. Changing the level or area needs authority over both areas and a ' +
  '"reason". 409 when the code, or the name in the same area, is taken, or the department was merged. ' +
  'There is no delete: deactivate with isActive=false.';

/** Department Management: list, details, add, edit, (de)activate, logo and history. */
@ApiTags('admin: departments')
@ApiBearerAuth('access-token')
@RequirePermissions('departments.manage')
@Controller({ path: 'admin/departments', version: '1' })
export class DepartmentsAdminController {
  constructor(private readonly departments: DepartmentsService) {}

  @Get()
  @ApiOperation({ summary: 'Departments (search, status, level and state filters; paginated)' })
  list(
    @Permissions() p: EffectivePermissions,
    @Query() q: DepartmentListQueryDto,
    @Lang() lang: LanguageCode,
  ) {
    return this.departments.list(p, q, lang);
  }

  @Get(':id')
  async get(
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Lang() lang: LanguageCode,
  ) {
    return { data: await this.departments.get(p, id, lang) };
  }

  @Post()
  @ApiOperation({ summary: 'Add a department', description: RULES })
  async create(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Body() dto: CreateDepartmentDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.departments.create(actor, p, dto, meta) };
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edit, move or (de)activate a department', description: RULES })
  async update(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDepartmentDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.departments.update(actor, p, id, dto, meta) };
  }

  @Get(':id/history')
  @ApiOperation({
    summary: 'Changes to the department, newest first (level / area moves carry their reason)',
  })
  async history(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.departments.history(id) };
  }

  @Put(':id/logo')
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
  @ApiOperation({
    summary: 'Add or replace the logo (or icon)',
    description:
      'Checked by content and stored as a new private WebP (at most 1024 px, no metadata); the previous logo is ' +
      'deleted. 413 PAYLOAD_TOO_LARGE, 415 FILE_TYPE_NOT_ALLOWED, 400 IMAGE_INVALID; 503 when uploads are not configured.',
  })
  async putLogo(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: UploadedImage | undefined,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.departments.putLogo(actor, p, id, file, meta) };
  }

  @Delete(':id/logo')
  @RateLimit('recordImage')
  @ApiOperation({ summary: 'Remove the logo' })
  async deleteLogo(
    @CurrentUser() actor: Principal,
    @Permissions() p: EffectivePermissions,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.departments.deleteLogo(actor, p, id, meta) };
  }

  @Get(':id/logo')
  @ApiProduces('image/webp')
  @ApiOperation({ summary: 'The logo (WebP; ETag, private, no-cache)' })
  async getLogo(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile | undefined> {
    const logo = await this.departments.readLogo(id);
    if (!logo) throw AppException.notFound('Department logo');
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('ETag', logo.etag);
    if (req.headers['if-none-match'] === logo.etag) {
      res.status(HttpStatus.NOT_MODIFIED);
      return undefined;
    }
    return new StreamableFile(logo.bytes, {
      type: 'image/webp',
      disposition: 'inline; filename="department-logo.webp"',
      length: logo.bytes.length,
    });
  }
}

/** Departments to choose from in staff forms (officer profiles, appointments). */
@ApiTags('admin: departments')
@ApiBearerAuth('access-token')
@RequireStaff()
@Controller({ path: 'admin/department-options', version: '1' })
export class DepartmentOptionsController {
  constructor(private readonly departments: DepartmentsService) {}

  @Get()
  @ApiOperation({
    summary: 'Active, confirmed departments that may work at a place',
    description:
      'National departments plus those of the given state, district or taluka; all of them without a place.',
  })
  async options(@Query() q: DepartmentOptionsQueryDto, @Lang() lang: LanguageCode) {
    return { data: await this.departments.options(q, lang) };
  }
}
