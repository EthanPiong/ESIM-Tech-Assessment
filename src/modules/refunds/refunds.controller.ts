import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { AdminKeyGuard } from '../../common/guards/admin-key.guard.js';
import { WEBSITE_CHANNEL } from '../channels/website/website-channel.js';
import {
  providerRefundSchema,
  websiteRefundSchema,
  type ProviderRefundRequest,
  type WebsiteRefundRequest,
} from './dto/refund.dto.js';
import { RefundsService } from './refunds.service.js';

@Controller()
export class RefundsController {
  constructor(private readonly refunds: RefundsService) {}

  /**
   * Website refunds: we are the shop, so the refund is accepted as recorded.
   * Each eSIM is named, so "refund 1 of 3" is explicit (requirement 4.3).
   */
  @Post('orders/:orderRef/refunds')
  @UseGuards(AdminKeyGuard)
  async refundWebsiteOrder(
    @Param('orderRef') orderRef: string,
    @Body({ schema: websiteRefundSchema }) body: WebsiteRefundRequest,
  ) {
    return this.refunds.record(WEBSITE_CHANNEL, {
      channelRef: body.refundRef,
      orderRef,
      state: 'ACCEPT',
      lines: body.items.map((item) => ({
        orderItemRef: '',
        units: 1,
        buyerRefund: item.buyerRefund,
        esimIds: [item.esimId],
      })),
    });
  }

  /** The list the admin works through: enter each provider refund amount */
  @Get('admin/refund-items/awaiting-provider-refund')
  @UseGuards(AdminKeyGuard)
  listAwaitingProviderRefund() {
    return this.refunds.listAwaitingProviderRefund();
  }

  @Put('admin/refund-items/:id/provider-refund')
  @UseGuards(AdminKeyGuard)
  @HttpCode(204)
  async setProviderRefund(
    @Param('id', ParseUUIDPipe) refundItemId: string,
    @Body({ schema: providerRefundSchema }) body: ProviderRefundRequest,
  ): Promise<void> {
    await this.refunds.setProviderRefund(refundItemId, body.providerRefund);
  }
}
