import { Inject, Injectable } from '@nestjs/common';
import {
  addToContext,
  runWithContext,
} from '../../common/context/request-context.js';
import { AppLogger } from '../../common/logger/app-logger.service.js';
import {
  PROVIDER_CLIENT,
  type ProviderClient,
} from '../../integrations/provider/provider-client.interface.js';
import { LOW_BALANCE_FAILURE } from './constants/esim-failures.js';
import { EsimRepository } from './esim.repository.js';
import { type PurchaseResult } from './interfaces/purchase-result.interface.js';

/**
 * Buys eSIMs from the provider, one call per eSIM. The key is
 * stored before the call and the eSIM moves PENDING -> BUYING first, so a
 * crash, a retry or a second process never buys a second eSIM.
 */
@Injectable()
export class EsimPurchaseService {
  constructor(
    private readonly esims: EsimRepository,
    @Inject(PROVIDER_CLIENT) private readonly provider: ProviderClient,
    private readonly logger: AppLogger,
  ) {}

  /** Buys every waiting eSIM of an order; one failure does not stop the others (T2) */
  async buyOrder(orderId: string): Promise<void> {
    addToContext({ orderId });
    for (const esim of await this.esims.findByOrder(orderId, 'PENDING')) {
      try {
        await this.buy(esim.id);
      } catch (error) {
        this.logger.pino.error(
          { err: error, stage: 'PROVIDER_CREATE', esimId: esim.id },
          'purchase failed',
        );
      }
    }
  }

  async buy(esimId: string): Promise<PurchaseResult> {
    return runWithContext({ esimId }, async () => {
      if (await this.esims.isPurchasePaused()) return 'PAUSED';
      if (!(await this.esims.claimForPurchase(esimId))) return 'SKIPPED';
      return this.order(esimId);
    });
  }

  /**
   * Sends `order/create` for an eSIM already in BUYING, with its stored key.
   * The sync job calls this again when the provider never saw the order (O24).
   */
  async order(esimId: string): Promise<PurchaseResult> {
    const esim = await this.esims.findForPurchase(esimId);
    if (!esim || esim.status !== 'BUYING') return 'SKIPPED';
    addToContext({ orderId: esim.orderItem.orderId, esimId });

    const result = await this.provider.createOrder({
      productCode: esim.orderItem.variation.product.code,
      channelOrderNo: esim.id,
      providerKey: esim.providerKey,
    });
    switch (result.outcome) {
      case 'ACCEPTED':
        await this.esims.saveProviderRef(esimId, result.providerRef);
        return 'ORDERED';
      case 'IN_PROGRESS':
        return 'WAITING';
      case 'RETRYABLE':
        // Stays BUYING with the same key; the sync job asks the provider later
        this.logger.pino.warn(
          { stage: 'PROVIDER_CREATE', code: result.code },
          'provider busy, will check later',
        );
        return 'WAITING';
      case 'REJECTED':
        await this.recordFailure(esimId, esim.orderItem.orderId, result.code);
        return 'FAILED';
    }
  }

  /** A definite failure from `order/create` or the issue webhook (O14) */
  async recordFailure(
    esimId: string,
    orderId: string,
    code: string,
  ): Promise<void> {
    const wasPaused =
      code === LOW_BALANCE_FAILURE && (await this.esims.isPurchasePaused());
    if (!(await this.esims.markFailed(esimId, code))) return;
    this.logger.pino.error(
      { stage: 'PROVIDER_CREATE', code, orderId, esimId },
      'eSIM purchase failed',
    );
    await this.esims.refreshOrderStatus(orderId);
    if (code === LOW_BALANCE_FAILURE && !wasPaused) {
      // Logged once, when the pause starts
      this.logger.pino.error(
        { stage: 'BALANCE', code },
        'eSIM purchases paused: the provider balance is too low; top up, and they resume by order time once the balance covers the waiting eSIMs',
      );
    }
  }
}
