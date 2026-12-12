// Fee wording for the member portal, always priced from the product catalog
// (src/lib/catalog.ts → src/data/products.json), the same prices checkout
// charges. Use these instead of typing an amount into a page.
import { formatPrice, getProductBySlug } from "@/lib/catalog";

/** "$150" for whole dollars, "$12.50" otherwise. */
export function priceText(dollars: number): string {
  const whole = Number.isInteger(dollars);
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(dollars);
}

/** Catalog price of a product as "$150", or null when the slug is not in the catalog. */
export function catalogPriceText(slug: string): string | null {
  const product = getProductBySlug(slug);
  return product ? priceText(product.price) : null;
}

/**
 * "<label> — $375.00": a fee button's label with its catalog price, in the same
 * form Application Status uses, so the same fee reads the same wherever it is
 * offered. Falls back to the bare label when the slug is not in the catalog.
 */
export function pricedFeeLabel(label: string, slug: string): string {
  const product = getProductBySlug(slug);
  return product ? `${label} — ${formatPrice(product)}` : label;
}
