import { Module } from '@nestjs/common';
import { AdminGeographyController } from './admin-geography.controller';
import { AdminGeographyService } from './admin-geography.service';
import { AdminScopeController, PublicGeographyController } from './geography.controller';
import { GeographyService } from './geography.service';

@Module({
  controllers: [PublicGeographyController, AdminScopeController, AdminGeographyController],
  providers: [GeographyService, AdminGeographyService],
})
export class GeographyModule {}
