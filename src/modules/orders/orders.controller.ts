import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  websiteOrderSchema,
  type WebsiteOrderRequest,
} from './dto/website-order.dto.js';
import { WebsiteOrderService } from './website-order.service.js';

@Controller()
export class OrdersController {
  constructor(private readonly website: WebsiteOrderService) {}

  /** Called when the checkout page opens; the same id goes with every click */
  @Post('api/request-id')
  requestId(): { requestId: string } {
    return { requestId: this.website.newRequestId() };
  }

  @Post('orders')
  async place(@Body({ schema: websiteOrderSchema }) body: WebsiteOrderRequest) {
    const result = await this.website.place(body);
    return {
      orderId: result.orderId,
      status: result.status,
      created: result.created,
    };
  }

  @Get('orders/:id')
  view(@Param('id', ParseUUIDPipe) orderId: string) {
    return this.website.view(orderId);
  }
}
