import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module';
import { OfficersController, OfficerTypesController } from './officers.controller';
import { OfficersService } from './officers.service';

@Module({
  imports: [FilesModule],
  controllers: [OfficerTypesController, OfficersController],
  providers: [OfficersService],
})
export class OfficersModule {}
