import { Module } from '@nestjs/common';
import { ConfigModule, type ConfigModuleOptions } from '@nestjs/config';
import { envSchema } from './env.schema.js';

export const configModuleOptions: ConfigModuleOptions = {
  isGlobal: true,
  cache: true,
  validationSchema: envSchema,
};

/**
 * The only global module: every module reads config, and the
 * docs advise against making anything else global.
 * Invalid or missing variables stop the app at startup.
 */
@Module({
  imports: [ConfigModule.forRoot(configModuleOptions)],
})
export class AppConfigModule {}
