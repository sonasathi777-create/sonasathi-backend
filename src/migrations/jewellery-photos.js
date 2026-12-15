import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { loadFixture } from './catalogue.js';

export async function jewelleryPhotographs() {
  const { fixture } = await loadFixture();
  const source = await readFile(new URL('../../../frontend/src/data/product-images.ts', import.meta.url), 'utf8');
  // This file is a declarative JSON object with a TypeScript export, never executed.
  const mapping = JSON.parse(source.slice(source.indexOf('{', source.indexOf('=')), source.lastIndexOf('}') + 1));
  const root = resolve(fileURLToPath(new URL('../../../frontend/public/', import.meta.url)));
  const rows = [];
  for (const [id, images] of Object.entries(mapping)) {
    const product = fixture.storefront.products.find(p => String(p.id) === id);
    if (!product || !/\.(jpg|jpeg|png|webp)$/i.test(images.image)) continue;
    const photos = [];
    for (const path of [images.image, images.alternateImage].filter(Boolean)) {
      if (!/\.(jpg|jpeg|png|webp)$/i.test(path)) continue;
      const file = resolve(root, path.slice(1));
      if (!file.startsWith(root + sep)) throw new Error('Photo path outside trusted catalogue');
      photos.push({ path, hash: createHash('sha256').update(await readFile(file)).digest('hex') });
    }
    rows.push({ sourceRef: `storefront:${id}`, category: product.category, photos });
  }
  return rows;
}

export function planJewelleryPhotoRepair(products, categories, assets, photographs) {
  const byHash = new Map(assets.filter(a => a.status === 'active' && ['jpg','jpeg','png','webp'].includes(a.format)).map(a => [a.hash, a.secureUrl]));
  const illustrations = new Set(assets.filter(a => a.format === 'svg').map(a => a.secureUrl));
  const available = photographs.map(p => ({ ...p, images: p.photos.map(photo => byHash.get(photo.hash)) })).filter(p => p.images.length && p.images.every(Boolean));
  const byCategory = new Map();
  for (const photo of available) { if (!byCategory.has(photo.category)) byCategory.set(photo.category, []); byCategory.get(photo.category).push(photo); }
  const productChanges = [], categoryChanges = [];
  for (const product of products) {
    if (product.source !== 'demo-network-v1' || !product.isDemo) continue;
    if (product.images?.length && !product.images.some(url => illustrations.has(url) || /\.svg(?:\?|$)/i.test(url))) continue;
    const choices = byCategory.get(product.category);
    if (!choices?.length) throw new Error(`No existing jewellery photography for ${product.category}`);
    const exact = choices.find(photo => photo.sourceRef === product.sourceProductRef);
    const index = parseInt(createHash('sha256').update(String(product._id)).digest('hex').slice(0, 8), 16) % choices.length;
    const photo = exact || choices[index];
    productChanges.push({ id: String(product._id), category: product.category, before: product.images || [], after: photo.images, photoSourceRef: photo.sourceRef });
  }
  for (const category of categories) {
    if (category.source !== 'demo-network-v1' || !category.isDemo || category.artwork && !illustrations.has(category.artwork) && !/\.svg(?:\?|$)/i.test(category.artwork)) continue;
    const photo = byCategory.get(category.name)?.[0];
    if (!photo) throw new Error(`No category photograph for ${category.name}`);
    categoryChanges.push({ id: String(category._id), before: category.artwork, after: photo.images[0] });
  }
  return { productChanges, categoryChanges, availablePhotoDesigns: available.length, categoryCoverage: [...byCategory.keys()].sort(), uploadsRequired: 0 };
}
