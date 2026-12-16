import { Inject, Injectable } from '@nestjs/common';
import { BackgroundTasks } from '../../common/background/background-tasks.js';
import { addToContext } from '../../common/context/request-context.js';
import { AppLogger } from '../../common/logger/app-logger.service.js';
import {
  PROVIDER_CLIENT,
  type ProviderClient,
  type ProviderIssueEvent,
} from '../../integrations/provider/provider-client.interface.js';
import { EsimDeliveryService } from './esim-delivery.service.js';
import { EsimPurchaseService } from './esim-purchase.service.js';
import { EsimRepository } from './esim.repository.js';

/**
 * Provider events: verify -> store -> answer 0000 -> deliver in
 * the background. A store that fails throws, the controller answers non-0000
 * and the provider sends the event again (provider-api 7.1), so no event
 * table is needed.
 */
@Injectable()
export class ProviderWebhookService {
  constructor(
    @Inject(PROVIDER_CLIENT) private readonly provider: ProviderClient,
    private readonly esims: EsimRepository,
    private readonly purchase: EsimPurchaseService,
    private readonly delivery: EsimDeliveryService,
    private readonly background: BackgroundTasks,
    private readonly logger: AppLogger,
  ) {}

  /** Throws InvalidProviderSignatureError for a bad signature */
  async handle(body: unknown): Promise<void> {
    const event = this.provider.parseWebhook(body);
    if (event.kind === 'IGNORED') return; // eventType 4 and 5 are out of scope
    await this.applyIssueEvent(event);
  }

  /** Shared with the sync job, which reads the same result from `order/orders` (O23) */
  async applyIssueEvent(event: ProviderIssueEvent): Promise<void> {
    if (event.kind === 'ISSUED') {
      const changed = await this.esims.saveIssued(
        event.providerKey,
        event.providerRef,
        event.qrCode,
      );
      if (!changed) {
        const known = await this.esims.findByKey(event.providerKey);
        if (!known)
          this.logUnknownKey(event.providerKey, {
            channelOrderNo: event.channelOrderNo,
            providerRef: event.providerRef,
          });
        return; // a repeat: already stored, maybe already delivered
      }
      addToContext({ esimId: changed.id });
      if (changed.status === 'READY') {
        this.background.run('DELIVER', () => this.delivery.deliver(changed.id));
      } else {
        this.logger.pino.warn(
          { stage: 'PROVIDER_WEBHOOK', status: changed.status },
          'eSIM issued after it was refunded or cancelled: stored, not delivered; ask the provider for a credit',
        );
      }
      return;
    }
    const esim = await this.esims.findByKey(event.providerKey);
    if (!esim) {
      this.logUnknownKey(event.providerKey);
      return;
    }
    addToContext({ esimId: esim.id, orderId: esim.orderItem.orderId });
    await this.purchase.recordFailure(
      esim.id,
      esim.orderItem.orderId,
      event.code,
    );
  }

  /**
   * Old keys after a retry with a new key land here; still answered 0000 (O11).
   * The old key is not stored, so an issued one is logged with our eSIM id
   * (channelOrderNo) and the provider order: a person can ask for a credit.
   */
  private logUnknownKey(
    providerKey: string,
    issued?: { channelOrderNo?: string; providerRef: string },
  ): void {
    this.logger.pino.error(
      { stage: 'PROVIDER_WEBHOOK', providerKey, ...issued },
      'provider event for an unknown idempotencyKey; answered 0000 and ignored',
    );
  }
}
