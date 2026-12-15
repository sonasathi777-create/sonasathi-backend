import mongoose from 'mongoose';
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { imageManifest, applyImageManifest } from '../src/migrations/images.js';
import { connectSeed } from '../src/migrations/runner.js';
import { createCloudinaryProvider } from '../src/providers/cloudinary.js';

let dir;
try {
  const manifest = await imageManifest(process.env.CLOUDINARY_ROOT_FOLDER || 'sonasathi');
  if (!process.argv.includes('--apply')) {
    if (process.env.SEED_REPORT_PATH) await writeFile(process.env.SEED_REPORT_PATH, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ ...manifest, entries: undefined, externalOperations: 0, status: 'dry-run; awaiting explicit transfer approval' }, null, 2));
  } else {
    if (process.env.APPROVED_IMAGE_MANIFEST_HASH !== manifest.manifestHash) throw new Error('Explicit reviewed manifest hash required');
    await connectSeed(process.env);
    dir = await mkdtemp(join(tmpdir(), 'sonasathi-image-migration-'));
    let count = 0;
    const materializeRemote = async url => {
      if (new URL(url).hostname !== 'images.unsplash.com') throw new Error('Unapproved source');
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error('Remote image unavailable');
      const chunks = []; let bytes = 0;
      for await (const chunk of response.body) { bytes += chunk.length; if (bytes > 10 * 1024 * 1024) throw new Error('Remote source exceeds limit'); chunks.push(chunk); }
      const data = Buffer.concat(chunks), image = sharp(data, { limitInputPixels: 40000000 });
      if (!['jpeg','png','webp'].includes((await image.metadata()).format)) throw new Error('Invalid remote image type');
      await image.stats();
      const file = join(dir, `source-${count++}`); await writeFile(file, data); return file;
    };
    const limit = Number(process.env.IMAGE_MIGRATION_LIMIT || 25);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Migration batch limit must be 1-100');
    const report = await applyImageManifest(manifest, { provider: createCloudinaryProvider(), actorId: process.env.MIGRATION_ACTOR_ID, sourceRoot: resolve('../frontend/public'), limit, materializeRemote });
    console.log(JSON.stringify(report, null, 2));
    if (report.failed.length) process.exitCode = 1;
  }
} catch (error) { console.error(JSON.stringify({ error: 'Image migration stopped; verify reviewed hash, explicit target and provider settings', type: error.name })); process.exitCode = 1; }
finally {
  await mongoose.disconnect();
  if (dir) { const target = resolve(dir), root = resolve(tmpdir()) + sep; if (!target.startsWith(root) || !target.slice(root.length).startsWith('sonasathi-image-migration-')) throw new Error('Unsafe temporary cleanup path'); await rm(target, { recursive: true, force: true }); }
}
