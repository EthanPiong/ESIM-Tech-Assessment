import type { ProductType } from '../../../generated/prisma/client.js';

/** A product ready to store, already reduced to the fields we keep. */
export interface ProductInput {
  code: string;
  name: string;
  type: ProductType;
  destination: string;
  /** NULL means unlimited (no daily cap). */
  dataGb: number | null;
  days: number;
  providerCost: string;
  providerCurrency: string;
}

/** KEEP = the stored product already matches the row. */
export type ImportOutcome = 'CREATE' | 'UPDATE' | 'KEEP' | 'REJECT';

export interface FieldChange {
  field: keyof ProductInput;
  before: string | number | null;
  after: string | number | null;
}

export interface ImportRowResult {
  /** 1-based position in the file */
  row: number;
  productCode: string | null;
  outcome: ImportOutcome;
  reasons: string[];
  changes: FieldChange[];
  warnings: string[];
}

export interface ImportReport {
  rows: ImportRowResult[];
  counts: Record<ImportOutcome, number> & { warnings: number };
}
