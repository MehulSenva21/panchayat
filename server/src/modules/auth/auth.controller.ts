import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type Principal, type RequestMeta } from '../../common/auth/principal';
import { CurrentUser, ReqMeta } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { Lang } from '../../common/i18n/lang.decorator';
import { type LanguageCode } from '../../common/i18n/localized-text';
import { RateLimit } from '../../infrastructure/rate-limit/rate-limits';
import { AuthService } from './auth.service';
import { RefreshDto, RequestOtpDto, VerifyOtpDto } from './dto/auth.dto';

@ApiTags('auth')
@Controller({ path: 'auth', version: '1' })
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @RateLimit('otpRequest')
  @Post('otp/request')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Send a one-time code by SMS (in the Accept-Language language)' })
  async requestOtp(@Body() dto: RequestOtpDto, @Lang() lang: LanguageCode, @ReqMeta() meta: RequestMeta) {
    return { data: await this.auth.requestOtp(dto.phone, lang, meta) };
  }

  @Public()
  @RateLimit('otpVerify')
  @Post('otp/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign in or register with the code; returns access and refresh tokens' })
  async verifyOtp(@Body() dto: VerifyOtpDto, @Lang() lang: LanguageCode, @ReqMeta() meta: RequestMeta) {
    return { data: await this.auth.verifyOtp(dto, lang, meta) };
  }

  @Public()
  @RateLimit('refresh')
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Exchange a refresh token for new tokens (the old refresh token stops working)' })
  async refresh(@Body() dto: RefreshDto, @ReqMeta() meta: RequestMeta) {
    return { data: await this.auth.refresh(dto.refreshToken, meta) };
  }

  @Public()
  @RateLimit('revoke')
  @Post('revoke')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'End the sign-in a refresh token belongs to, without an access token (e.g. after it expired)',
    description: 'Always answers 204, whether or not the token was valid.',
  })
  async revoke(@Body() dto: RefreshDto, @ReqMeta() meta: RequestMeta): Promise<void> {
    await this.auth.revoke(dto.refreshToken, meta);
  }

  @ApiBearerAuth('access-token')
  @Post('sign-out')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'End this sign-in and stop push to its devices' })
  async signOut(@CurrentUser() principal: Principal, @ReqMeta() meta: RequestMeta): Promise<void> {
    await this.auth.signOut(principal, false, meta);
  }

  @ApiBearerAuth('access-token')
  @Post('sign-out-everywhere')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'End every sign-in of this account' })
  async signOutEverywhere(@CurrentUser() principal: Principal, @ReqMeta() meta: RequestMeta): Promise<void> {
    await this.auth.signOut(principal, true, meta);
  }
}
