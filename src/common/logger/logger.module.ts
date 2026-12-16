import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema.js';
import { AppLogger, PINO } from './app-logger.service.js';
import { createLogger } from './create-logger.js';

@Module({
  providers: [
    {
      provide: PINO,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        createLogger({
          NODE_ENV: config.get('NODE_ENV', { infer: true }),
          LOG_LEVEL: config.get('LOG_LEVEL', { infer: true }),
          LOG_DIR: config.get('LOG_DIR', { infer: true }),
          LOG_RETENTION_DAYS: config.get('LOG_RETENTION_DAYS', { infer: true }),
        }),
    },
    AppLogger,
  ],
  exports: [AppLogger],
})
export class LoggerModule {}
