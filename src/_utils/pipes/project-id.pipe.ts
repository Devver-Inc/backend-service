import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';
import { PROJECT_ID_PATTERN } from 'src/deploy-agent/_utils/constants/validation-patterns';

/**
 * A project id is the canonical (lowercase) hex of a Mongo ObjectId. Uppercase hex
 * selects the same document in Mongo but not the matching namespace, Vault path or
 * manifest folder, so an uppercase id must be rejected, not just cast.
 */
@Injectable()
export class ProjectIdPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!PROJECT_ID_PATTERN.test(value)) {
      throw new BadRequestException('INVALID_PROJECT_ID');
    }
    return value;
  }
}
