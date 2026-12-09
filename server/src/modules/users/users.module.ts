import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MySessionsController } from './my-sessions.controller';
import { MySessionsService } from './my-sessions.service';
import { ProfilePhotoService } from './profile-photo.service';
import { ProfileController } from './users.controller';
import { UsersService } from './users.service';

@Module({
  imports: [AuthModule],
  controllers: [ProfileController, MySessionsController],
  providers: [UsersService, MySessionsService, ProfilePhotoService],
})
export class UsersModule {}
