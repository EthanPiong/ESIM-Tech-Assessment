/** Injection token: TypeScript interfaces do not exist at runtime. */
export const PROVIDER_CLIENT = Symbol('PROVIDER_CLIENT');

export interface CreateOrderRequest {
  productCode: string;
  /** Our id for this eSIM; we send Esim.id */
  channelOrderNo: string;
  /** Esim.providerKey: same key on every retry, so no second eSIM is bought */
  providerKey: string;
}

/**
 * What `order/create` means for the eSIM:
 * - ACCEPTED: the provider took the order; the eSIM comes by webhook.
 * - IN_PROGRESS: subCode 5000, an order with this key is still processing.
 * - RETRYABLE: timeout, 2000 or 0429 after the immediate retries; the sync
 *   job tries again with the same key.
 * - REJECTED: a definite no (4001, 4009, 4010, 4013, 5013, ...).
 */
export type CreateOrderResult =
  | { outcome: 'ACCEPTED'; providerRef: string }
  | { outcome: 'IN_PROGRESS' }
  | { outcome: 'RETRYABLE'; code: string }
  | { outcome: 'REJECTED'; code: string };

/** `profileStatus` values we act on (provider-api 5.2) */
export type ProfileStatus = 'ungenerated' | 'failed' | 'issued';

export type FindOrderResult =
  | { found: false }
  | {
      found: true;
      providerRef: string;
      profileStatus: ProfileStatus;
      qrCode: string | null;
    };

/** eventType 1 (provider-api 7.2), reduced to what changes our eSIM */
export type ProviderIssueEvent =
  | {
      kind: 'ISSUED';
      providerKey: string;
      providerRef: string;
      qrCode: string;
      /** Our eSIM id, echoed back: finds the eSIM when the key is an old one */
      channelOrderNo?: string;
    }
  | { kind: 'ISSUE_FAILED'; providerKey: string; code: string };

export type ProviderWebhookEvent =
  ProviderIssueEvent | { kind: 'IGNORED'; eventType: number };

export class InvalidProviderSignatureError extends Error {
  constructor() {
    super('provider webhook signature does not match');
    this.name = 'InvalidProviderSignatureError';
  }
}

/**
 * The provider as the business modules see it. Calls and field
 * names of one provider stay behind this interface; the eSIM rules (states,
 * retries, balance pause) live in modules/esim.
 */
export interface ProviderClient {
  createOrder(request: CreateOrderRequest): Promise<CreateOrderResult>;
  /** Looks an order up by our channelOrderNo (provider-api 5.2) */
  findOrder(channelOrderNo: string): Promise<FindOrderResult>;
  /** Available balance in the account currency, as a decimal string */
  getBalance(): Promise<string>;
  /** Verifies the signature, then reads the event; throws InvalidProviderSignatureError */
  parseWebhook(body: unknown): ProviderWebhookEvent;
}
