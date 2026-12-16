import { Injectable } from '@nestjs/common';
import type { ExchangeRate } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';

@Injectable()
export class ExchangeRateRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Insert or update by currency pair, so running seed twice changes nothing. */
  upsert(
    fromCurrency: string,
    toCurrency: string,
    rate: string,
  ): Promise<ExchangeRate> {
    return this.prisma.exchangeRate.upsert({
      where: { fromCurrency_toCurrency: { fromCurrency, toCurrency } },
      create: { fromCurrency, toCurrency, rate },
      update: { rate },
    });
  }

  find(fromCurrency: string, toCurrency: string): Promise<ExchangeRate | null> {
    return this.prisma.exchangeRate.findUnique({
      where: { fromCurrency_toCurrency: { fromCurrency, toCurrency } },
    });
  }

  findAll(): Promise<ExchangeRate[]> {
    return this.prisma.exchangeRate.findMany({
      orderBy: [{ fromCurrency: 'asc' }, { toCurrency: 'asc' }],
    });
  }
}
