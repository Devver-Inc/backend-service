import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, IsNumber, IsString, Min } from 'class-validator';
import { Optional } from 'class-validator-extended';

export enum SortDirection {
  ASC = 'ASC',
  DESC = 'DESC',
}

// No getter here: a query parameter with its name would be assigned to it and answer 500.
export class PaginatedQueryDto {
  @IsNumber()
  @Min(1)
  page: number = 1;

  @IsNumber()
  @Min(1)
  pageSize: number = 10;

  @IsString()
  @Optional()
  sortBy: string = '_id';

  @IsEnum(SortDirection)
  sortDirection: SortDirection = SortDirection.DESC;

  @IsBoolean()
  @Transform(({ obj, key }) => obj[key] === 'true')
  disablePagination: boolean = false;
}
