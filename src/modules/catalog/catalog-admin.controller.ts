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
  type ListingsQueryDto,
  type ExchangeRateDto,
  type ManualPriceDto,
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
  listListings(
    @Query({ schema: listingsQuerySchema }) query: ListingsQueryDto,
  ) {
    return this.listings.report(query.channel);
  }

  @Put('variations/:id/price')
  setPrice(
    @Param('id', ParseUUIDPipe) variationId: string,
    @Body({ schema: manualPriceSchema }) body: ManualPriceDto,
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
  setRate(@Body({ schema: exchangeRateSchema }) body: ExchangeRateDto) {
    return this.prices.setRate(body.fromCurrency, body.toCurrency, body.rate);
  }
}
