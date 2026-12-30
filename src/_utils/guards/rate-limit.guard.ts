import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { Request } from 'express';

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 60;

/**
 * Writes per caller address and route. Not per path: a URL has many spellings.
 * shortcut: counted in this process, move it to a shared store with a second replica.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private counts = new Map<string, number>();
  private windowEnd = 0;

  canActivate(context: ExecutionContext): boolean {
    const { ip } = context.switchToHttp().getRequest<Request>();
    if (Date.now() >= this.windowEnd) {
      this.counts.clear();
      this.windowEnd = Date.now() + WINDOW_MS;
    }
    const key = `${ip} ${context.getClass().name}.${context.getHandler().name}`;
    const count = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, count);
    if (count > MAX_PER_WINDOW) {
      throw new HttpException(
        'TOO_MANY_REQUESTS',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
