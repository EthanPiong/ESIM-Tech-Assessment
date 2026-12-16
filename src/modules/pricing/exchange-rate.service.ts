import { BadRequestException, Injectable } from '@nestjs/common';
import type { ExchangeRate } from '../../generated/prisma/client.js';
import { ExchangeRateRepository } from './exchange-rate.repository.js';

/** The rate the brief prices with: 1 USD = 4.00 MYR (question/README.md). */
export const BRIEF_EXCHANGE_RATE = {
  fromCurrency: 'USD',
  toCurrency: 'MYR',
  rate: '4.00',
};

@Injectable()
export class ExchangeRateService {
  constructor(private readonly repository: ExchangeRateRepository) {}

  /** 1 fromCurrency = rate toCurrency. Same-currency pairs are always 1 and not stored. */
  set(
    fromCurrency: string,
    toCurrency: string,
    rate: string,
  ): Promise<ExchangeRate> {
    if (fromCurrency === toCurrency) {
      throw new BadRequestException(
        'A rate between the same currency is always 1',
      );
    }
    return this.repository.upsert(fromCurrency, toCurrency, rate);
  }

  list(): Promise<ExchangeRate[]> {
    return this.repository.findAll();
  }

  seedBriefRate(): Promise<ExchangeRate> {
    const { fromCurrency, toCurrency, rate } = BRIEF_EXCHANGE_RATE;
    return this.set(fromCurrency, toCurrency, rate);
  }
}
