import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { JobLockRepository } from './job-lock.repository.js';

@Module({
  imports: [PrismaModule],
  providers: [JobLockRepository],
  exports: [JobLockRepository],
})
export class LocksModule {}
