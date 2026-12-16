import { timingSafeEqual } from 'node:crypto';
import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema.js';

/** Admin endpoints use one fixed API key in `x-admin-key` (no login). */
@Injectable()
export class AdminKeyGuard implements CanActivate {
  constructor(private readonly config: ConfigService<Env, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, string | undefined> }>();
    const given = Buffer.from(request.headers['x-admin-key'] ?? '');
    const expected = Buffer.from(
      this.config.get('ADMIN_API_KEY', { infer: true }),
    );
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new UnauthorizedException('Admin API key missing or wrong');
    }
    return true;
  }
}
