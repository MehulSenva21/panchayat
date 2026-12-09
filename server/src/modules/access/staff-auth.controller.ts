import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { type RequestMeta } from '../../common/auth/principal';
import { ReqMeta } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RateLimit } from '../../infrastructure/rate-limit/rate-limits';
import { StaffVerifyOtpDto } from '../auth/dto/auth.dto';
import { StaffSignInService } from './staff-sign-in.service';

@ApiTags('auth')
@Controller({ path: 'auth/staff', version: '1' })
export class StaffAuthController {
  constructor(private readonly staffSignIn: StaffSignInService) {}

  @Public()
  @RateLimit('otpVerify')
  @Post('otp/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sign in to the administration website with the code (existing officials only; never registers)',
    description:
      'Request the code with POST /auth/otp/request. Unknown, suspended and non-staff numbers get 403 NO_ADMIN_ACCESS; the code is used up either way.',
  })
  async verify(@Body() dto: StaffVerifyOtpDto, @ReqMeta() meta: RequestMeta) {
    return { data: await this.staffSignIn.verify(dto, meta) };
  }
}
