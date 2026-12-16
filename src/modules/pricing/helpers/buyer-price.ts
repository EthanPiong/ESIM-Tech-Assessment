import {
  roundToCurrency,
  toDecimal,
  type Decimal,
  type DecimalInput,
} from '../../../common/money/money.js';

export interface PriceInputs {
  providerCost: DecimalInput;
  /** 1 provider currency = exchangeRate channel currency */
  exchangeRate: DecimalInput;
  markup: DecimalInput;
  channelCurrency: string;
  /** The admin's price for this variation, if any; it wins over the formula */
  manualBuyerPrice?: DecimalInput | null;
}

/**
 * The buyer price of one variation on one channel:
 * the manual price if an admin set one, else cost x rate x markup,
 * rounded once at the end with HALF_EVEN to the channel currency's digits.
 */
export function calculateBuyerPrice(inputs: PriceInputs): Decimal {
  if (
    inputs.manualBuyerPrice !== null &&
    inputs.manualBuyerPrice !== undefined
  ) {
    return roundToCurrency(inputs.manualBuyerPrice, inputs.channelCurrency);
  }
  const unrounded = toDecimal(inputs.providerCost)
    .times(inputs.exchangeRate)
    .times(inputs.markup);
  return roundToCurrency(unrounded, inputs.channelCurrency);
}
