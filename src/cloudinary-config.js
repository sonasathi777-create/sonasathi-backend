import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

// The user explicitly keeps Cloudinary development settings in this server-only
// file. Never import database, Clerk, email or VITE settings from the template.
export function readCloudinaryConfig(env = process.env) {
  let example = {};
  if (env.NODE_ENV !== 'production') {
    try { example = parseEnv(readFileSync(new URL('../.env.example', import.meta.url), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return Object.fromEntries(['CLOUDINARY_CLOUD_NAME','CLOUDINARY_API_KEY','CLOUDINARY_API_SECRET','CLOUDINARY_ROOT_FOLDER','CLOUDINARY_FOLDER_MODE'].map(key => [key, env[key] || example[key]]));
}
