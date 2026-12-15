import { loadFixture } from '../../src/migrations/catalogue.js';

export async function cataloguePhotos() {
  const { fixture } = await loadFixture();
  const hashes = new Map(fixture.assets.map(asset => [asset.path, asset.sha256]));
  return fixture.storefront.products
    .filter(product => product.image.startsWith('/product-images/'))
    .sort((a, b) => Number(a.id) - Number(b.id))
    .map(product => ({
      sourceRef: `storefront:${product.id}`,
      category: product.category,
      photos: [product.image, product.alternateImage].map(path => ({ path, hash: hashes.get(path) })),
    }));
}
