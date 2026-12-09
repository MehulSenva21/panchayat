import { Module } from '@nestjs/common';
import { RecordImageService } from './record-image.service';

/** Images attached to records (department logos, officer photos). */
@Module({
  providers: [RecordImageService],
  exports: [RecordImageService],
})
export class FilesModule {}
