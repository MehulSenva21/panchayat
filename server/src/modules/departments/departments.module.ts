import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module';
import { DepartmentOptionsController, DepartmentsAdminController } from './departments.controller';
import { DepartmentsService } from './departments.service';

@Module({
  imports: [FilesModule],
  controllers: [DepartmentOptionsController, DepartmentsAdminController],
  providers: [DepartmentsService],
  exports: [DepartmentsService],
})
export class DepartmentsModule {}
