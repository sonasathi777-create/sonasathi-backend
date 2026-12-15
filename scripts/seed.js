import mongoose from 'mongoose';
import { writeFile } from 'node:fs/promises';
import { catalogueReport, applyCatalogue, verifyCatalogue, ensureSeedIndexes, connectSeed } from '../src/migrations/runner.js';

const mode = process.argv[2] || 'dry-run';
try {
  let report;
  if (mode === 'dry-run' || mode === 'images') {
    report = (await catalogueReport()).report;
    report.mode = mode === 'images' ? 'image-manifest-only' : 'dry-run';
    if (mode === 'images') report.note = 'No uploads. Cloudinary migration requires the media adapter and separately approved transfer manifest.';
  } else {
    await connectSeed(process.env);
    if (mode === 'verify') report = await verifyCatalogue();
    else { await ensureSeedIndexes(); report = await applyCatalogue({ group: mode }); }
  }
  console.log(JSON.stringify(report, null, 2));
  if (process.env.SEED_REPORT_PATH) await writeFile(process.env.SEED_REPORT_PATH, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  if (report.status === 'failed') process.exitCode = 1;
} catch (error) {
  // Never expose connection strings, database replies, email values or credentials.
  console.error(JSON.stringify({ error: 'Seed operation failed', type: error.name, action: 'Check seed target, dependency order and unique migration namespaces. Existing records were not overwritten.' }));
  process.exitCode = 1;
} finally { await mongoose.disconnect(); }
