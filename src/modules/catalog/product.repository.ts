import { Injectable } from '@nestjs/common';
import type { Product } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { ProductInput } from './interfaces/catalog-import.interface.js';

@Injectable()
export class ProductRepository {
  constructor(private readonly prisma: PrismaService) {}

  findByCodes(codes: string[]): Promise<Product[]> {
    return this.prisma.product.findMany({ where: { code: { in: codes } } });
  }

  findAll(): Promise<Product[]> {
    return this.prisma.product.findMany({ orderBy: { code: 'asc' } });
  }

  /** Keyed by code, so importing the same file twice keeps the same ids. */
  upsert(input: ProductInput): Promise<Product> {
    return this.prisma.product.upsert({
      where: { code: input.code },
      create: input,
      update: input,
    });
  }
}
