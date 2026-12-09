import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { ConsentService } from './consent.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { LegalController } from './legal.controller';
import { OtpService } from './otp.service';
import { SessionService } from './session.service';

@Module({
  imports: [JwtModule.register({})],
  controllers: [AuthController, LegalController],
  providers: [AuthService, OtpService, SessionService, ConsentService, JwtAuthGuard],
  exports: [SessionService, JwtAuthGuard, OtpService, ConsentService],
})
export class AuthModule {}
