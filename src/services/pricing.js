import { ApiError } from '../middleware.js';

export const purities = ['9K', '10K', '14K', '18K', '20K', '22K', '24K'];
export function scaled(value, places = 2, label = 'Amount', round = false) {
  const text = String(value ?? 0);
  if (!/^\d+(?:\.\d+)?$/.test(text)) throw new ApiError(400, `${label} must be a nonnegative decimal`);
  const [whole, fraction = ''] = text.split('.');
  if (!round && fraction.length > places) throw new ApiError(400, `${label} supports at most ${places} decimal places`);
  let result = BigInt(whole) * 10n ** BigInt(places) + BigInt(fraction.slice(0, places).padEnd(places, '0') || '0');
  if (round && Number(fraction[places] || 0) >= 5) result++;
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) throw new ApiError(400, `${label} is too large`);
  return result;
}
const rounded = (value, divisor) => (value + divisor / 2n) / divisor;
const safe = value => { if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ApiError(400, 'Calculated total is too large'); return Number(value); };
export function calculatePrice(product, rate, at = new Date()) {
  const discount = scaled(product.fixedDiscount ?? product.offerAmount ?? 0, 2, 'Selling discount');
  let actual, details;
  if ((product.pricingMode || 'manual') === 'manual') {
    actual = scaled(product.actualPrice, 2, 'Manual price');
    details = { mode: 'manual', taxEstimated: true, source: 'Jeweller manual indicative price' };
  } else {
    if (!rate || !purities.includes(product.purity)) throw new ApiError(422, 'An applicable gold rate and supported purity are required');
    if (!product.taxConfig || typeof product.taxConfig.enabled !== 'boolean') throw new ApiError(400, 'Calculated pricing requires explicit tax configuration');
    const weight = scaled(product.netGoldWeight ?? product.weight, 3, 'Net weight');
    if (!weight) throw new ApiError(400, 'Net weight must be greater than zero');
    const gold = rounded(BigInt(rate.ratePaise) * weight, 1000n);
    const makingPercent = product.makingChargeType === 'fixed' ? 0n : scaled(product.makingChargePercentage ?? product.makingChargeValue ?? 0, 2, 'Making percentage');
    if (makingPercent > 10000n) throw new ApiError(400, 'Making percentage must not exceed 100');
    const making = product.makingChargeType === 'fixed' ? scaled(product.makingChargeValue, 2, 'Making charge') : rounded(gold * makingPercent, 10000n);
    const makingDiscountPercent = scaled(product.makingChargeDiscountPercentage, 2, 'Making discount percentage');
    if (makingDiscountPercent > 10000n) throw new ApiError(400, 'Making discount exceeds 100%');
    const makingDiscount = rounded(making * makingDiscountPercent, 10000n);
    const stone = scaled(product.stoneCharges, 2, 'Stone charges');
    const additional = scaled(product.additionalCharges, 2, 'Additional charges');
    const subtotalDiscount = scaled(product.breakdownDiscount, 2, 'Subtotal discount');
    const base = gold + making - makingDiscount + stone + additional;
    if (subtotalDiscount > base) throw new ApiError(400, 'Subtotal discount exceeds price components');
    const subtotal = base - subtotalDiscount;
    if (product.taxConfig.enabled && product.taxConfig.percentage === undefined) throw new ApiError(400, 'Enabled tax requires an explicit percentage');
    const taxPercentage = product.taxConfig.enabled ? scaled(product.taxConfig.percentage, 2, 'Tax percentage') : 0n;
    if (taxPercentage > 10000n) throw new ApiError(400, 'Tax percentage exceeds 100%');
    const tax = rounded(subtotal * taxPercentage, 10000n);
    actual = subtotal + tax;
    details = { mode: 'breakdown', goldValuePaise: safe(gold), makingChargePaise: safe(making), makingDiscountPaise: safe(makingDiscount), stoneChargesPaise: safe(stone), additionalChargesPaise: safe(additional), subtotalDiscountPaise: safe(subtotalDiscount), subtotalPaise: safe(subtotal), taxPaise: safe(tax), taxConfig: product.taxConfig, appliedRate: rate, netWeightMilligrams: safe(weight), purity: product.purity };
  }
  if (discount > actual) throw new ApiError(400, 'Selling discount exceeds actual price');
  return { ...details, actualPricePaise: safe(actual), sellingDiscountPaise: safe(discount), finalPricePaise: safe(actual - discount), currency: 'INR', indicative: true, calculatedAt: at.toISOString(), engineVersion: '1' };
}
