import { v2 as cloudinary } from 'cloudinary';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { ApiError } from '../middleware.js';

export function createCloudinaryProvider(env = process.env) {
  const credentials = { cloud_name: env.CLOUDINARY_CLOUD_NAME, api_key: env.CLOUDINARY_API_KEY, api_secret: env.CLOUDINARY_API_SECRET };
  const mode = env.CLOUDINARY_FOLDER_MODE || 'dynamic';
  if (!['dynamic', 'fixed'].includes(mode)) throw new Error('CLOUDINARY_FOLDER_MODE must be dynamic or fixed');
  const check = () => { if (!Object.values(credentials).every(Boolean)) throw new ApiError(503, 'Image storage is not configured'); };
  return {
    async ensureFolder(folder) { check(); await cloudinary.api.create_folder(folder, credentials); },
    async upload(file, { folder, publicId }) {
      check();
      return new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream({ ...credentials, public_id: publicId, ...(mode === 'dynamic' ? { asset_folder: folder } : {}), resource_type: 'image', overwrite: false, unique_filename: false, timeout: 30000 }, (error, result) => error ? reject(new ApiError(502, 'Image storage rejected the upload')) : resolve(result));
        pipeline(createReadStream(file), stream).catch(() => reject(new ApiError(502, 'Image upload stream failed')));
      });
    },
    async remove(publicId) { check(); return cloudinary.uploader.destroy(publicId, { ...credentials, resource_type: 'image', invalidate: true }); },
    async inspect(publicId) { check(); return cloudinary.api.resource(publicId, { ...credentials, resource_type: 'image' }); },
  };
}
