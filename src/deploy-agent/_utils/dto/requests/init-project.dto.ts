import { ApiProperty } from '@nestjs/swagger';
import { Matches } from 'class-validator';
import { ROOT_COMMIT_PATTERN } from '../../constants/validation-patterns';

export class InitProjectDto {
  @ApiProperty({
    description: 'git rev-list --max-parents=0 --first-parent HEAD',
    example: '9fceb02d0ae598e95dc970b74767f19372d61af8',
  })
  @Matches(ROOT_COMMIT_PATTERN, { message: 'INVALID_ROOT_COMMIT' })
  rootCommit: string;
}
