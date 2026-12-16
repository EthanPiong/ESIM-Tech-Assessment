import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { runWithContext } from '../../common/context/request-context.js';
import { roundStopTime } from '../../common/locks/job-lock.repository.js';
import { AppLogger } from '../../common/logger/app-logger.service.js';
import { toDecimal } from '../../common/money/money.js';
import type { Env } from '../../config/env.schema.js';
import {
  PROVIDER_CLIENT,
  type ProviderClient,
} from '../../integrations/provider/provider-client.interface.js';
import { EsimDeliveryService } from './esim-delivery.service.js';
import { RETRYABLE_FAILURES } from './constants/esim-failures.js';
import { EsimPurchaseService } from './esim-purchase.service.js';
import { EsimRepository } from './esim.repository.js';
import { ProviderWebhookService } from './provider-webhook.service.js';
import { type SweepReport } from './interfaces/sweep-report.interface.js';

const MINUTE = 60_000;

/**
 * One round of the eSIM sync job, also `npm run sweep`.
 * Every step finds its eSIMs by status and age, so nothing is lost on a
 * restart, and each eSIM is handled on its own. Normally every
 * query returns no rows and no external call is made.
 */
@Injectable()
export class EsimSyncService {
  constructor(
    private readonly esims: EsimRepository,
    @Inject(PROVIDER_CLIENT) private readonly provider: ProviderClient,
    private readonly purchase: EsimPurchaseService,
    private readonly delivery: EsimDeliveryService,
    private readonly webhooks: ProviderWebhookService,
    private readonly config: ConfigService<Env, true>,
    private readonly logger: AppLogger,
  ) {}

  async sweep(now = new Date()): Promise<SweepReport> {
    const setting = <K extends keyof Env>(key: K) =>
      this.config.get(key, { infer: true }) as Env[K];
    const ago = (minutes: number) => new Date(now.getTime() - minutes * MINUTE);
    const report: SweepReport = {
      checked: 0,
      succeeded: 0,
      failed: 0,
      timedOut: 0,
      paused: false,
    };
    let budget = setting('ESIM_SYNC_BATCH');
    const stopAt = roundStopTime();
    let outOfTime = false;

    // 5. Waited too long since the order: stop retrying, a person takes over
    for (const esimId of await this.esims.markTimedOut(
      ago(setting('ESIM_MAX_WAIT_HOURS') * 60),
    )) {
      report.timedOut++;
      this.logger.pino.error(
        { stage: 'SWEEP', esimId, code: 'TIMEOUT' },
        'eSIM not issued in time',
      );
      const esim = await this.esims.findDelivery(esimId);
      if (esim) await this.delivery.afterChange(esim.orderItem.order.id);
    }

    report.paused = await this.resumeIfFunded();

    const steps: {
      name: string;
      find: (
        limit: number,
      ) => Promise<{ id: string; orderItem: { orderId: string } }[]>;
      handle: (esimId: string) => Promise<boolean>;
    }[] = [
      // 1. BUYING without a webhook: ask the provider (O23, O24)
      {
        name: 'QUERY_ORDER',
        find: (limit) =>
          this.esims.findStale(
            'BUYING',
            ago(setting('ESIM_BUYING_QUERY_MINUTES')),
            limit,
          ),
        handle: (esimId) => this.checkWithProvider(esimId),
      },
      // 1b. Voided while being bought: record a late issue (QR code and cost), never deliver
      {
        name: 'QUERY_VOIDED',
        find: (limit) =>
          this.esims.findVoidedAwaitingIssue(
            ago(setting('ESIM_BUYING_QUERY_MINUTES')),
            ago(setting('ESIM_MAX_WAIT_HOURS') * 60),
            limit,
          ),
        handle: (esimId) => this.checkWithProvider(esimId),
      },
      // 2. READY but not delivered, e.g. a restart after answering the webhook (O37)
      {
        name: 'DELIVER',
        find: (limit) =>
          this.esims.findStale(
            'READY',
            ago(setting('ESIM_READY_REDELIVER_MINUTES')),
            limit,
          ),
        handle: (esimId) => this.delivery.deliver(esimId),
      },
      // 3. PENDING but never ordered, e.g. a restart after answering a push (O33)
      {
        name: 'PROVIDER_CREATE',
        find: async (limit) =>
          report.paused
            ? []
            : this.esims.findStale(
                'PENDING',
                ago(setting('ESIM_PENDING_REORDER_MINUTES')),
                limit,
              ),
        handle: async (esimId) =>
          (await this.purchase.buy(esimId)) !== 'FAILED',
      },
      // 4. Failed with a retryable code: new key, order again (O15)
      {
        name: 'RETRY',
        find: async (limit) =>
          report.paused
            ? []
            : this.esims.findStale(
                'FAILURE',
                ago(setting('ESIM_RETRY_INTERVAL_MINUTES')),
                limit,
                RETRYABLE_FAILURES,
              ),
        handle: async (esimId) =>
          (await this.esims.resetForRetry(esimId)) &&
          (await this.purchase.buy(esimId)) !== 'FAILED',
      },
    ];

    for (const step of steps) {
      if (budget <= 0 || outOfTime) break;
      const batch = await step.find(budget);
      budget -= batch.length;
      for (const esim of batch) {
        if (Date.now() >= stopAt) {
          outOfTime = true;
          this.logger.pino.warn(
            { stage: step.name, checked: report.checked },
            'sync round out of time; the rest waits for the next round',
          );
          break;
        }
        report.checked++;
        try {
          const done = await runWithContext(
            { esimId: esim.id, orderId: esim.orderItem.orderId },
            () => step.handle(esim.id),
          );
          if (done) report.succeeded++;
        } catch (error) {
          report.failed++;
          this.logger.pino.error(
            { err: error, stage: step.name, esimId: esim.id },
            'sync step failed',
          );
        }
      }
    }

    // 6. Done orders not shipped on their channel yet (e.g. ship_order failed)
    for (const order of await this.esims.findUnshippedOrders(
      this.delivery.shippingChannels(),
      setting('ESIM_SYNC_BATCH'),
    )) {
      if (outOfTime || Date.now() >= stopAt) break;
      await this.delivery.shipOnChannel(order.id);
    }
    return report;
  }

  /** Step 1 for one eSIM: the same result as the webhook, through the same code */
  private async checkWithProvider(esimId: string): Promise<boolean> {
    const result = await this.provider.findOrder(esimId);
    const esim = await this.esims.findForPurchase(esimId);
    if (!esim) return false;
    const issued =
      result.found && result.profileStatus === 'issued' && result.qrCode;
    if (esim.status === 'VOID' && !issued) {
      // Voided: only a late issue matters; wait a full interval before asking again
      await this.esims.touch(esimId);
      return true;
    }
    if (!result.found) {
      // The request never reached the provider: send it again with the same key
      return (await this.purchase.order(esimId)) !== 'FAILED';
    }
    if (result.profileStatus === 'issued' && result.qrCode) {
      await this.webhooks.applyIssueEvent({
        kind: 'ISSUED',
        providerKey: esim.providerKey,
        providerRef: result.providerRef,
        qrCode: result.qrCode,
      });
      return true;
    }
    if (result.profileStatus === 'failed') {
      await this.purchase.recordFailure(
        esimId,
        esim.orderItem.orderId,
        'PROFILE_FAILED',
      );
      return false;
    }
    await this.esims.touch(esimId); // still being issued
    return true;
  }

  /**
   * While paused for low balance, one balance call per round.
   * Resumes when the balance covers every waiting eSIM; refunded eSIMs are
   * not waiting (O26). Returns whether purchases are still paused.
   */
  private async resumeIfFunded(): Promise<boolean> {
    if (!(await this.esims.isPurchasePaused())) return false;
    const balance = toDecimal(await this.provider.getBalance());
    const waiting = await this.esims.findWaitingWithLowBalance();
    const needed = waiting.reduce(
      (sum, esim) => sum.plus(esim.orderItem.providerCost),
      toDecimal('0'),
    );
    if (balance.lessThan(needed)) return true;

    const released = await this.esims.releaseLowBalance();
    this.logger.pino.warn(
      {
        stage: 'BALANCE',
        released,
        balance: balance.toFixed(2),
        needed: needed.toFixed(2),
      },
      'eSIM purchases resumed',
    );
    for (const esim of await this.esims.findWaiting(waiting.length)) {
      try {
        await this.purchase.buy(esim.id);
      } catch (error) {
        this.logger.pino.error(
          { err: error, stage: 'PROVIDER_CREATE', esimId: esim.id },
          'purchase failed',
        );
      }
    }
    return this.esims.isPurchasePaused();
  }
}
