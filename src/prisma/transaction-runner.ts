import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from './prisma.service.js';

/** The client a repository method runs on: the shared one, or a transaction's. */
export type DatabaseClient = Prisma.TransactionClient;

/**
 * Lets a service decide where a transaction starts and ends without touching
 * Prisma itself: the service passes the transaction client on to
 * repository methods.
 */
@Injectable()
export class TransactionRunner {
  constructor(private readonly prisma: PrismaService) {}

  run<T>(work: (transaction: DatabaseClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(work);
  }
}
