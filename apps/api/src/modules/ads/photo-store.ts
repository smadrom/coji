/**
 * Avatar photo store (GCO ad-mode) — persists an uploaded reference photo to
 * object storage and returns its key (avatars.image_ref). The PhotoStore port
 * lives in ./service.ts; acceptance tests inject a fake (zero disk in CI).
 */
import { randomUUID } from 'node:crypto';
import { getProviders } from '../../config/providers.ts';
import type { PhotoStore } from './service.ts';

export function createStoragePhotoStore(): PhotoStore {
  return {
    async put(bytes, contentType) {
      const ext =
        contentType === 'image/png' ? 'png' : contentType === 'image/webp' ? 'webp' : 'jpg';
      const key = `avatars/${randomUUID()}.${ext}`;
      await getProviders().storage.put(key, bytes, contentType);
      return { imageRef: key };
    },
  };
}
