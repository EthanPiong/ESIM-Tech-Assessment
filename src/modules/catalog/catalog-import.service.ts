import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { z } from 'zod';
import { AppLogger } from '../../common/logger/app-logger.service.js';
import { isKnownCurrency } from '../../common/money/currency.js';
import { toDecimal } from '../../common/money/money.js';
import type { Env } from '../../config/env.schema.js';
import type { Product } from '../../generated/prisma/client.js';
import { parseCatalogFile } from './helpers/catalog-file-parser.js';
import { findCatalogWarnings } from './helpers/catalog-warnings.js';
import { providerProductSchema } from './dto/provider-product.dto.js';
import type {
  FieldChange,
  ImportOutcome,
  ImportReport,
  ImportRowResult,
  ProductInput,
} from './interfaces/catalog-import.interface.js';
import { toProductInput } from './helpers/product-attributes.js';
import { ProductRepository } from './product.repository.js';

const COMPARED_FIELDS: (keyof ProductInput)[] = [
  'name',
  'type',
  'destination',
  'dataGb',
  'days',
  'providerCost',
  'providerCurrency',
];

/**
 * The catalogue import used by seed. Every row is judged on its own: a bad row is rejected with a
 * reason and the others still go through.
 */
@Injectable()
export class CatalogImportService {
  constructor(
    private readonly repository: ProductRepository,
    private readonly config: ConfigService<Env, true>,
    private readonly logger: AppLogger,
  ) {}

  async importFile(content: string): Promise<ImportReport> {
    let records: unknown[];
    try {
      records = parseCatalogFile(content);
    } catch (error) {
      throw new BadRequestException(
        `Cannot read the JSON file: ${(error as Error).message}`,
      );
    }
    return this.importRecords(records);
  }

  async importRecords(records: unknown[]): Promise<ImportReport> {
    const providerCurrency = this.config.get('PROVIDER_CURRENCY', {
      infer: true,
    });
    if (!isKnownCurrency(providerCurrency)) {
      throw new BadRequestException(
        `PROVIDER_CURRENCY ${providerCurrency} is not in ISO 4217 list`,
      );
    }

    const results: ImportRowResult[] = [];
    const valid: { result: ImportRowResult; input: ProductInput }[] = [];
    const firstRowOfCode = new Map<string, number>();

    records.forEach((record, index) => {
      const row = index + 1;
      const parsed = providerProductSchema.safeParse(record);
      const productCode = readProductCode(record);
      const result: ImportRowResult = {
        row,
        productCode,
        outcome: 'REJECT',
        reasons: [],
        changes: [],
        warnings: [],
      };
      results.push(result);

      if (!parsed.success) {
        result.reasons = parsed.error.issues.map(describeIssue);
        return;
      }
      const firstRow = firstRowOfCode.get(parsed.data.productCode);
      if (firstRow !== undefined) {
        result.reasons = [
          `duplicate productCode, first seen in row ${firstRow}`,
        ];
        return;
      }
      firstRowOfCode.set(parsed.data.productCode, row);
      valid.push({
        result,
        input: toProductInput(parsed.data, providerCurrency),
      });
    });

    const warnings = findCatalogWarnings(valid.map(({ input }) => input));
    const stored = new Map(
      (
        await this.repository.findByCodes(valid.map(({ input }) => input.code))
      ).map((product) => [product.code, product]),
    );

    for (const { result, input } of valid) {
      result.warnings = warnings.get(input.code) ?? [];
      const existing = stored.get(input.code);
      if (!existing) {
        result.outcome = 'CREATE';
      } else {
        result.changes = diffProduct(existing, input);
        result.outcome = result.changes.length > 0 ? 'UPDATE' : 'KEEP';
      }
      if (result.outcome === 'CREATE' || result.outcome === 'UPDATE') {
        await this.writeRow(result, input);
      }
    }

    return { rows: results, counts: countOutcomes(results) };
  }

  /** One statement per row, so one failing row cannot undo the others. */
  private async writeRow(
    result: ImportRowResult,
    input: ProductInput,
  ): Promise<void> {
    try {
      await this.repository.upsert(input);
    } catch (error) {
      this.logger.pino.error(
        {
          err: error,
          stage: 'CATALOG_IMPORT',
          productCode: input.code,
          row: result.row,
        },
        'catalogue row could not be written',
      );
      result.outcome = 'REJECT';
      result.reasons = ['database write failed, see logs'];
    }
  }
}

function readProductCode(record: unknown): string | null {
  const code = (record as { productCode?: unknown } | null)?.productCode;
  return typeof code === 'string' && code.trim() !== '' ? code.trim() : null;
}

function describeIssue(issue: z.core.$ZodIssue): string {
  const field = issue.path.join('.') || 'row';
  if (
    issue.code === 'invalid_type' &&
    issue.message.includes('received undefined')
  ) {
    return `${field} is missing`;
  }
  return `${field}: ${issue.message}`;
}

function diffProduct(existing: Product, input: ProductInput): FieldChange[] {
  const changes: FieldChange[] = [];
  for (const field of COMPARED_FIELDS) {
    const before =
      field === 'providerCost'
        ? existing.providerCost.toFixed()
        : existing[field];
    const after = input[field];
    const same =
      field === 'providerCost'
        ? toDecimal(String(before)).equals(String(after))
        : before === after;
    if (!same) changes.push({ field, before, after });
  }
  return changes;
}

function countOutcomes(results: ImportRowResult[]): ImportReport['counts'] {
  const counts: ImportReport['counts'] = {
    CREATE: 0,
    UPDATE: 0,
    KEEP: 0,
    REJECT: 0,
    warnings: 0,
  };
  for (const result of results) {
    counts[result.outcome satisfies ImportOutcome]++;
    counts.warnings += result.warnings.length;
  }
  return counts;
}
