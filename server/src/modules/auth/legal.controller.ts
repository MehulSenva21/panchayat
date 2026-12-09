import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { ConsentService } from './consent.service';

@ApiTags('public: legal')
@Public()
@Controller({ path: 'public/legal', version: '1' })
export class LegalController {
  constructor(private readonly consents: ConsentService) {}

  @Get('consents')
  @ApiOperation({
    summary: 'Legal documents every account must accept, at their current versions',
    description:
      'Send these as `consents` (granted: true) with POST /auth/otp/verify when it answers CONSENT_REQUIRED. ' +
      'The texts themselves are published by the websites; only the versions are tracked here.',
  })
  get() {
    return { data: { required: this.consents.required() } };
  }
}
