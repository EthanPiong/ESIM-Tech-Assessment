import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminKeyGuard } from '../../common/guards/admin-key.guard.js';
import {
  listingsQuerySchema,
  exchangeRateSchema,
  manualPriceSchema,
  type ListingsQuery,
  type ExchangeRateRequest,
  type ManualPriceRequest,
} from './dto/catalog-admin.dto.js';
import { ListingService } from './listing.service.js';
import { PriceAdminService } from './price-admin.service.js';

@Controller('admin')
@UseGuards(AdminKeyGuard)
export class CatalogAdminController {
  constructor(
    private readonly listings: ListingService,
    private readonly prices: PriceAdminService,
  ) {}

  /** The channel's listings with their checks, discarded products and problems */
  @Get('listings')
  listListings(@Query({ schema: listingsQuerySchema }) query: ListingsQuery) {
    return this.listings.report(query.channel);
  }

  @Put('variations/:id/price')
  setPrice(
    @Param('id', ParseUUIDPipe) variationId: string,
    @Body({ schema: manualPriceSchema }) body: ManualPriceRequest,
  ) {
    return this.prices.setManualPrice(
      variationId,
      body.manualBuyerPrice,
      body.confirmWarnings,
    );
  }

  @Get('exchange-rates')
  listRates() {
    return this.prices.listRates();
  }

  @Put('exchange-rates')
  setRate(@Body({ schema: exchangeRateSchema }) body: ExchangeRateRequest) {
    return this.prices.setRate(body.fromCurrency, body.toCurrency, body.rate);
  }
}
