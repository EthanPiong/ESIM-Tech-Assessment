import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminKeyGuard } from '../../common/guards/admin-key.guard.js';
import {
  reportQuerySchema,
  type ReportQueryDto,
} from './dto/report-query.dto.js';
import { ProfitService } from './profit.service.js';

/** Internal numbers: admin only */
@Controller()
@UseGuards(AdminKeyGuard)
export class ProfitController {
  constructor(private readonly profits: ProfitService) {}

  @Get('orders/:id/profit')
  orderProfit(@Param('id', ParseUUIDPipe) orderId: string) {
    return this.profits.orderProfit(orderId);
  }

  /** from and to are shop days in REPORT_TIME_ZONE, both inclusive */
  @Get('reports/profit')
  report(@Query({ schema: reportQuerySchema }) query: ReportQueryDto) {
    return this.profits.report(query.from, query.to);
  }
}
