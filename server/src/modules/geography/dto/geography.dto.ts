import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID, Matches, MaxLength } from 'class-validator';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';

export class ScopePanchayatsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    example: 'finance.read',
    description:
      'Only Panchayats where I hold this permission (default: any permission above my own account)',
  })
  @IsOptional()
  @Matches(/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/)
  @MaxLength(96)
  permission?: string;

  @ApiPropertyOptional({ description: 'Narrow to one district (never widens the result)' })
  @IsOptional()
  @IsUUID()
  districtId?: string;

  @ApiPropertyOptional({ description: 'Narrow to one taluka (never widens the result)' })
  @IsOptional()
  @IsUUID()
  talukaId?: string;
}
