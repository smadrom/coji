/**
 * Idempotent seed for the GCO ui_templates (balance / paypal overlay PNGs).
 * Mirrors seed-dev.ts: DATABASE_URL required, production + non-localhost
 * guards, raw postgres-js, ON CONFLICT upsert.
 *
 * Placeholder PNGs (1080×1920 transparent canvas with a filled card rect —
 * real artwork can replace them later without a code change) are generated
 * with jimp and written into the LOCAL storage dir so `image_ref` resolves
 * under STORAGE_PROVIDER=local-fs. For S3-backed dev envs, upload the PNGs
 * manually (the script still upserts the rows and prints the expected keys).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Jimp } from 'jimp';
import postgres from 'postgres';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required');
}

if (process.env.NODE_ENV === 'production') {
  throw new Error('db:seed:ui-templates is disabled when NODE_ENV=production');
}

const hostname = new URL(databaseUrl).hostname;
const localHosts = new Set(['localhost', '127.0.0.1', '::1']);
if (!localHosts.has(hostname) && process.env.ALLOW_DEV_SEED !== 'true') {
  throw new Error(
    `Refusing to seed non-local database host '${hostname}'. Set ALLOW_DEV_SEED=true only if this is intentional.`,
  );
}

const storageProvider = process.env.STORAGE_PROVIDER || 'local-fs';
const storageDir = process.env.STORAGE_LOCAL_DIR || '.storage';

const TEMPLATES = [
  {
    kind: 'balance',
    imageRef: 'ui-templates/balance.png',
    // Card in the lower third; the amount is drawn large inside it.
    textRegion: { x: 140, y: 1420, fontSize: 84 },
    card: { x: 90, y: 1320, w: 900, h: 300 },
    color: 0x14213dff,
  },
  {
    kind: 'paypal',
    imageRef: 'ui-templates/paypal.png',
    textRegion: { x: 140, y: 1420, fontSize: 84 },
    card: { x: 90, y: 1320, w: 900, h: 300 },
    color: 0x003087ff,
  },
] as const;

async function writePlaceholderPng(t: (typeof TEMPLATES)[number]): Promise<void> {
  const img = new Jimp({ width: 1080, height: 1920, color: 0x00000000 });
  const card = new Jimp({ width: t.card.w, height: t.card.h, color: t.color });
  img.composite(card, t.card.x, t.card.y);
  const buf = await img.getBuffer('image/png');
  await mkdir(join(storageDir, 'ui-templates'), { recursive: true });
  await writeFile(join(storageDir, t.imageRef), buf);
}

const sql = postgres(databaseUrl, { prepare: false, max: 1 });

try {
  for (const t of TEMPLATES) {
    if (storageProvider === 'local-fs') {
      await writePlaceholderPng(t);
    } else {
      console.log(`STORAGE_PROVIDER=${storageProvider}: upload '${t.imageRef}' manually.`);
    }
    await sql.unsafe(
      `INSERT INTO ui_templates (kind, image_ref, text_region)
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (kind) DO UPDATE
         SET image_ref = EXCLUDED.image_ref,
             text_region = EXCLUDED.text_region`,
      [t.kind, t.imageRef, JSON.stringify(t.textRegion)],
    );
  }
  console.log('Seeded ui_templates (balance, paypal).');
} finally {
  await sql.end();
}
