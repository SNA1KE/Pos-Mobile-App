import type { Database } from '@nozbe/watermelondb';

import { Product, Variant } from '../db/models';

/**
 * Offline catalog read model.
 *
 * Products and variants are read from the local SQLite database only; no network call
 * happens on this path. The search is deliberately in JS: the dataset of an individual
 * store catalog is small, it matches across product name/description and every variant
 * name/SKU/barcode, and it keeps the behavior identical in Jest (LokiJS) and on device.
 */
export interface CatalogEntry {
  product: Product;
  variants: Variant[];
}

export interface SearchableEntry {
  product: {
    name: string;
    description: string | null;
    archivedAt: number | null;
  };
  variants: Array<{
    name: string;
    sku: string;
    barcode: string | null;
    archivedAt: number | null;
  }>;
}

export async function loadCatalog(db: Database): Promise<CatalogEntry[]> {
  const [products, variants] = await Promise.all([
    db.get<Product>('products').query().fetch(),
    db.get<Variant>('variants').query().fetch(),
  ]);

  const byProduct = new Map<string, Variant[]>();
  for (const variant of variants) {
    const list = byProduct.get(variant.productExternalRef) ?? [];
    list.push(variant);
    byProduct.set(variant.productExternalRef, list);
  }

  return products
    .map((product) => ({
      product,
      variants: (byProduct.get(product.externalRef) ?? []).sort(compareVariants),
    }))
    .sort(compareEntries);
}

/** Case-insensitive substring match over product and variant identifiers. */
export function searchCatalog<T extends SearchableEntry>(entries: T[], query: string): T[] {
  const term = query.trim().toLowerCase();
  if (term.length === 0) {
    return entries;
  }

  return entries.filter((entry) => {
    if (entry.product.name.toLowerCase().includes(term)) {
      return true;
    }
    if (entry.product.description?.toLowerCase().includes(term)) {
      return true;
    }
    return entry.variants.some(
      (variant) =>
        variant.name.toLowerCase().includes(term) ||
        variant.sku.toLowerCase().includes(term) ||
        (variant.barcode?.toLowerCase().includes(term) ?? false),
    );
  });
}

function compareVariants(a: Variant, b: Variant): number {
  if (a.archivedAt === null && b.archivedAt !== null) {
    return -1;
  }
  if (a.archivedAt !== null && b.archivedAt === null) {
    return 1;
  }
  return a.name.localeCompare(b.name) || a.sku.localeCompare(b.sku);
}

function compareEntries(a: CatalogEntry, b: CatalogEntry): number {
  if (a.product.archivedAt === null && b.product.archivedAt !== null) {
    return -1;
  }
  if (a.product.archivedAt !== null && b.product.archivedAt === null) {
    return 1;
  }
  return a.product.name.localeCompare(b.product.name);
}

/** Display-only trimming of a server decimal string; never used for arithmetic. */
export function formatPrice(value: string): string {
  if (!value.includes('.')) {
    return value;
  }
  return value.replace(/0+$/, '').replace(/\.$/, '');
}
