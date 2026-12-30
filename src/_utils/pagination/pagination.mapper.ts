import {
  PaginatedQueryDto,
  SortDirection,
} from './requests/paginated-query.dto';
import { PaginationDto } from './responses/pagination.dto';

export const toPaginatedDto = <T, K>(
  data: T[],
  paginatedQueryDto: PaginatedQueryDto,
  totalItemsCount: number,
  mapper: (item: T) => K,
): PaginationDto<K[]> => {
  const mappedData = data.map(mapper);
  return new PaginationDto(mappedData, paginatedQueryDto, totalItemsCount);
};

export const toMongoPage = ({
  page,
  pageSize,
  sortBy,
  sortDirection,
  disablePagination,
}: PaginatedQueryDto): {
  sort: Record<string, 1 | -1>;
  skip: number;
  limit: number;
} => ({
  sort: { [sortBy || '_id']: sortDirection === SortDirection.ASC ? 1 : -1 },
  skip: disablePagination ? 0 : (page - 1) * pageSize,
  limit: disablePagination ? 0 : pageSize,
});
