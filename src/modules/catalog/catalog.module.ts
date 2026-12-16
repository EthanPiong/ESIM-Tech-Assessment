import { Module } from '@nestjs/common';
import { BackgroundModule } from '../../common/background/background.module.js';
import { LoggerModule } from '../../common/logger/logger.module.js';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { CatalogAdminController } from './catalog-admin.controller.js';
import { CatalogImportService } from './catalog-import.service.js';
import { ListingRepository } from './listing.repository.js';
import { ListingService } from './listing.service.js';
import { PriceAdminService } from './price-admin.service.js';
import { ProductRepository } from './product.repository.js';

@Module({
  imports: [PrismaModule, LoggerModule, BackgroundModule, PricingModule],
  controllers: [CatalogAdminController],
  providers: [
    CatalogImportService,
    ProductRepository,
    ListingService,
    ListingRepository,
    PriceAdminService,
  ],
  exports: [CatalogImportService, ProductRepository, ListingService],
})
export class CatalogModule {}
