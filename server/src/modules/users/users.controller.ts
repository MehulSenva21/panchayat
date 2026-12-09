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
import { RequirePermissions } from '../access/permissions.decorator';
import { PROFILE_PHOTO_MAX_BYTES } from '../files/image-checks';
import { ProfilePhotoService, type UploadedPhoto } from './profile-photo.service';
import {
  DeleteAccountDto,
  RecordConsentDto,
  RegisterDeviceDto,
  UpdateDeviceDto,
  UpdateProfileDto,
} from './dto/profile.dto';
import { UsersService } from './users.service';

@ApiTags('citizen: account')
@ApiBearerAuth('access-token')
@RequirePermissions('profile.manage-own')
@Controller({ path: 'citizen/me', version: '1' })
export class ProfileController {
  constructor(
    private readonly users: UsersService,
    private readonly photos: ProfilePhotoService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'My profile, home place (names in the request language) and roles' })
  async get(@CurrentUser() principal: Principal, @Lang() lang: LanguageCode) {
    return { data: await this.users.profile(principal.userId, lang) };
  }

  @Patch()
  @ApiOperation({
    summary:
      'Update name, email, gender, language, address line, PIN code or home Panchayat / village / ward / locality',
    description:
      'The mobile number, roles, permissions, status and verification are not part of this request (unknown fields are refused). ' +
      'An email address used by another account is refused with 409 EMAIL_IN_USE; a changed email is not verified.',
  })
  async update(
    @CurrentUser() principal: Principal,
    @Body() dto: UpdateProfileDto,
    @Lang() lang: LanguageCode,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.users.updateProfile(principal, dto, lang, meta) };
  }

  @Put('photo')
  @RateLimit('profilePhoto')
  @UseInterceptors(
    // Multer's default storage keeps the upload in memory (never on disk).
    FileInterceptor('photo', {
      // Enforced while the upload streams in: a larger file is refused with 413 before it is all read.
      limits: { fileSize: PROFILE_PHOTO_MAX_BYTES, files: 1, fields: 0, parts: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['photo'],
      properties: {
        photo: { type: 'string', format: 'binary', description: 'JPEG, PNG or WebP, up to 5 MB' },
      },
    },
  })
  @ApiOperation({
    summary: 'Add or replace my profile photo',
    description:
      'The type is read from the file content (JPEG, PNG, WebP); the name and declared type are ignored. The image ' +
      'is decoded and stored as a new WebP (at most 1024 px, no metadata). The previous photo is deleted. ' +
      '413 PAYLOAD_TOO_LARGE, 415 FILE_TYPE_NOT_ALLOWED, 400 IMAGE_INVALID; 503 when uploads are not configured.',
  })
  async putPhoto(
    @CurrentUser() principal: Principal,
    @UploadedFile() file: UploadedPhoto | undefined,
    @Lang() lang: LanguageCode,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.photos.upload(principal, file, meta);
    return { data: await this.users.profile(principal.userId, lang) };
  }

  @Delete('photo')
  @RateLimit('profilePhoto')
  @ApiOperation({ summary: 'Remove my profile photo (succeeds when there is none)' })
  async deletePhoto(
    @CurrentUser() principal: Principal,
    @Lang() lang: LanguageCode,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.photos.remove(principal, meta);
    return { data: await this.users.profile(principal.userId, lang) };
  }

  @Get('photo')
  @ApiProduces('image/webp')
  @ApiOperation({
    summary: 'My profile photo (WebP); 404 when there is none',
    description:
      'Private to its owner: sent with Cache-Control private and an ETag (If-None-Match answers 304).',
  })
  async getPhoto(
    @CurrentUser() principal: Principal,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile | undefined> {
    const photo = await this.photos.read(principal.userId);
    if (!photo) throw AppException.notFound('Profile photo');
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('ETag', photo.etag);
    if (req.headers['if-none-match'] === photo.etag) {
      res.status(HttpStatus.NOT_MODIFIED);
      return undefined;
    }
    return new StreamableFile(photo.bytes, {
      type: 'image/webp',
      disposition: 'inline; filename="profile-photo.webp"',
      length: photo.bytes.length,
    });
  }

  @Post('deletion-code')
  @RateLimit('deletionCode')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Send a one-time code (to my own number) that confirms deleting my account' })
  async deletionCode(
    @CurrentUser() principal: Principal,
    @Lang() lang: LanguageCode,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.users.requestDeletionCode(principal, lang, meta) };
  }

  @Delete()
  @RateLimit('accountDeletion')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete my account (anonymised; the number can register again)',
    description: 'Needs the number re-typed and a fresh code from POST /citizen/me/deletion-code.',
  })
  async delete(
    @CurrentUser() principal: Principal,
    @Body() dto: DeleteAccountDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.users.deleteAccount(principal, dto, meta);
  }

  @Get('consents/outstanding')
  @ApiOperation({ summary: 'Legal documents I still have to accept at their current version' })
  async outstandingConsents(@CurrentUser() principal: Principal) {
    return { data: await this.users.outstandingConsents(principal.userId) };
  }

  @Get('consents')
  async consents(@CurrentUser() principal: Principal) {
    return { data: await this.users.consents(principal.userId) };
  }

  @Post('consents')
  @ApiOperation({ summary: 'Give or withdraw consent (withdrawing push consent turns push off)' })
  async recordConsent(
    @CurrentUser() principal: Principal,
    @Body() dto: RecordConsentDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.users.recordConsent(principal, dto, meta) };
  }

  @Get('devices')
  async devices(@CurrentUser() principal: Principal) {
    return { data: await this.users.devices(principal.userId) };
  }

  @Put('devices')
  @ApiOperation({ summary: 'Register this device’s FCM token (idempotent)' })
  async registerDevice(@CurrentUser() principal: Principal, @Body() dto: RegisterDeviceDto) {
    return { data: await this.users.registerDevice(principal, dto) };
  }

  @Patch('devices/:id')
  async updateDevice(
    @CurrentUser() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDeviceDto,
  ) {
    return { data: await this.users.updateDevice(principal.userId, id, dto) };
  }

  @Delete('devices/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeDevice(
    @CurrentUser() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.users.removeDevice(principal.userId, id);
  }
}
