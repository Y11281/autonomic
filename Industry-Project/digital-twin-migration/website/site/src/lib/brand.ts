import { brand } from '../content';

function slugify(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** [BRAND_SLUG], derived from [BRAND]. Every localStorage key is namespaced with it. */
export const brandSlug = slugify(brand.name) || `project-${Array.from(brand.name).map(ch => ch.codePointAt(0)!.toString(16)).join('-')}`;

/** Optional phone link; no `tel:` URL is generated when no real phone was supplied. */
export const telHref = brand.phone.replace(/\D/g, '') ? `tel:${brand.phone.replace(/\D/g, '')}` : null;

export const storageKeys = {
  estimate: `${brandSlug}-estimate`,
  rfq: `${brandSlug}-rfq`,
} as const;
