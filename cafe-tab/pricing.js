export const CATEGORY = 'Café';

function decimal(value) {
  const match = /^(\d{1,12})(?:\.(\d{1,6}))?$/.exec(String(value));
  if (!match) return null;
  const fraction = (match[2] ?? '').replace(/0+$/, '');
  const whole = BigInt(match[1]);
  return {
    text: fraction ? `${whole}.${fraction}` : String(whole),
    units: BigInt(`${whole}${fraction}`),
    scale: 10n ** BigInt(fraction.length),
  };
}

function cents(value) {
  const parsed = decimal(value);
  if (!parsed || (parsed.units * 100n) % parsed.scale) return null;
  return (parsed.units * 100n) / parsed.scale;
}

export function lineGross(product, quantity) {
  const net = product.netCents * BigInt(quantity);
  const divisor = product.rate.scale * 100n;
  const vat = (net * product.rate.units + divisor / 2n) / divisor;
  return net + vat;
}

export function catalogProduct(resource, zeroVatProductIds) {
  const { name, pricing } = resource.attributes ?? {};
  const price = pricing?.price;
  if (!resource.id || resource.type !== 'products' || (typeof name !== 'string' || !name.trim()) || price?.currency !== 'EUR'
    || !['fixed', 'item', 'person'].includes(pricing.unit) || decimal(pricing.quantity)?.text !== '1') return null;

  const netCents = cents(price.net);
  const grossCents = cents(price.gross);
  const taxes = price.taxes;
  const rate = taxes?.length === 1 ? decimal(taxes[0]?.rate)
    : Array.isArray(taxes) && !taxes.length && zeroVatProductIds.has(resource.id) ? decimal('0') : null;
  if (netCents === null || grossCents === null || !rate || rate.units > rate.scale * 100n) return null;
  const product = { id: resource.id, name, net: decimal(price.net).text, netCents, grossCents, rate };
  return lineGross(product, 1) === grossCents ? product : null;
}

export function sameProduct(previous, current) {
  return previous.name === current.name && previous.netCents === current.netCents
    && previous.grossCents === current.grossCents && previous.rate.text === current.rate.text;
}

const moneyFormat = new Intl.NumberFormat('en-DE', { style: 'currency', currency: 'EUR' });

export function money(amount) {
  return moneyFormat.formatToParts(amount / 100n).map(({ type, value }) =>
    type === 'fraction' ? String(amount % 100n).padStart(2, '0') : value).join('');
}
