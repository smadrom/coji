/** Shared helpers for the hook conveyor. Behavior copied verbatim from the
 *  2026-08-27 one-off scripts (see their headers for provenance). */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const FAL_QUEUE_BASE = 'https://queue.fal.run';

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function loadEnvFile(path: string, override = false): Promise<void> {
  if (!existsSync(path)) return;
  const source = await Bun.file(path).text();
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;
    const [, name, rawValue] = match;
    if (!override && process.env[name!] !== undefined) continue;
    let value = rawValue!.trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[name!] = value;
  }
}

/** The standard three-file chain used by every script in this repo. */
export async function loadEnvChain(root: string): Promise<void> {
  await loadEnvFile(join(root, '.env.local'));
  await loadEnvFile(join(root, 'apps/api/.env'));
  await loadEnvFile(join(root, 'apps/api/.env.local'), true);
}

export function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

export function safeDiagnostic(value: unknown): string {
  const raw = value instanceof Error ? value.message : String(value);
  return raw
    .replace(/Key [A-Za-z0-9:_-]+/g, '[REDACTED]')
    .replace(/sk-or-v1-[A-Za-z0-9_-]+/g, '[REDACTED]')
    .slice(0, 1_000);
}

/** fal status/result live under the app base (first two model path segments). */
export function falAppBase(model: string): string {
  return model.split('/').slice(0, 2).join('/');
}

export async function falRequest<T>(
  apiKey: string,
  method: string,
  url: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Key ${apiKey}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`fal HTTP ${response.status}: ${safeDiagnostic(text)}`);
  return JSON.parse(text) as T;
}

/** Poll a submitted fal queue request until COMPLETED. Throws on timeout —
 *  the caller's persisted requestId makes the retry free. */
export async function falWaitCompletion(
  apiKey: string,
  model: string,
  requestId: string,
  timeoutMs = 15 * 60_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const status = await falRequest<{ status?: unknown }>(
      apiKey,
      'GET',
      `${FAL_QUEUE_BASE}/${falAppBase(model)}/requests/${requestId}/status`,
    );
    if (status.status === 'COMPLETED') return;
    if (status.status === 'FAILED') {
      throw new Error(`fal request ${requestId} failed: ${safeDiagnostic(JSON.stringify(status))}`);
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `fal timeout for ${requestId}; rerun the same command to resume for free (requestId is persisted)`,
      );
    }
    await Bun.sleep(5_000);
  }
}
