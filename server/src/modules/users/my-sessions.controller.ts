import { Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type Principal, type RequestMeta } from '../../common/auth/principal';
import { CurrentUser, ReqMeta } from '../../common/decorators/current-user.decorator';
import { RateLimit } from '../../infrastructure/rate-limit/rate-limits';
import { RequirePermissions } from '../access/permissions.decorator';
import { MySessionsService } from './my-sessions.service';

@ApiTags('citizen: account')
@ApiBearerAuth('access-token')
@RequirePermissions('profile.manage-own')
@Controller({ path: 'citizen/me/sessions', version: '1' })
export class MySessionsController {
  constructor(private readonly sessions: MySessionsService) {}

  @Get()
  @ApiOperation({ summary: 'Where I am signed in (network shown coarsely); `current` marks this one' })
  async list(@CurrentUser() principal: Principal) {
    return { data: await this.sessions.list(principal) };
  }

  @Delete(':id')
  @RateLimit('sessionRevoke')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'End one of my sign-ins (its push devices stop too)' })
  async revoke(
    @CurrentUser() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.sessions.revoke(principal, id, meta);
  }
}
