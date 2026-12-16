import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { toDecimal, type Decimal } from '../../common/money/money.js';
import type { Env } from '../../config/env.schema.js';
import type { Channel } from '../../generated/prisma/client.js';
import { CHANNEL_CURRENCY_SETTING } from '../channels/constants/channel-settings.js';
import { calculateBuyerPrice } from './helpers/buyer-price.js';
import { ExchangeRateRepository } from './exchange-rate.repository.js';
import { type ChannelPricing } from './interfaces/channel-pricing.interface.js';

@Injectable()
export class PricingService {
  constructor(
    private readonly exchangeRates: ExchangeRateRepository,
    private readonly config: ConfigService<Env, true>,
  ) {}

  channelCurrency(channel: Channel): string {
    return this.config.get(CHANNEL_CURRENCY_SETTING[channel], { infer: true });
  }

  /**
   * Loads the exchange rates this channel needs, then prices in memory:
   * pricing 1,140 variations costs one query, not one per variation.
   */
  async loadChannelPricing(
    channel: Channel,
    providerCurrencies: string[],
  ): Promise<ChannelPricing> {
    const channelCurrency = this.channelCurrency(channel);
    const markup = this.config.get('PRICE_MARKUP', { infer: true });
    const rates = new Map<string, Decimal | string>();
    for (const providerCurrency of new Set(providerCurrencies)) {
      rates.set(
        providerCurrency,
        await this.findRate(providerCurrency, channelCurrency),
      );
    }
    const rateFor = (providerCurrency: string) => {
      const exchangeRate = rates.get(providerCurrency);
      if (exchangeRate === undefined) {
        throw new InternalServerErrorException(
          `No exchange rate loaded for ${providerCurrency}`,
        );
      }
      return exchangeRate;
    };
    return {
      channel,
      channelCurrency,
      costInChannelCurrency: (product) =>
        toDecimal(product.providerCost).times(
          rateFor(product.providerCurrency),
        ),
      buyerPrice: (product, manualBuyerPrice) => {
        return calculateBuyerPrice({
          providerCost: product.providerCost,
          exchangeRate: rateFor(product.providerCurrency),
          markup,
          channelCurrency,
          manualBuyerPrice,
        });
      },
    };
  }

  /** 1 fromCurrency = ? toCurrency; same currency is 1. Throws when no rate exists. */
  async findRate(
    fromCurrency: string,
    toCurrency: string,
  ): Promise<Decimal | string> {
    if (fromCurrency === toCurrency) return '1';
    const rate = await this.exchangeRates.find(fromCurrency, toCurrency);
    if (!rate) {
      throw new InternalServerErrorException(
        `No exchange rate ${fromCurrency} -> ${toCurrency}; add one before pricing`,
      );
    }
    return rate.rate;
  }
}
