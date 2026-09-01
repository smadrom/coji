/** Shared helpers for the H01 Remotion runners: burn.ass parsing and the
 *  localhost file server (OffthreadVideo rejects file:// URLs). */
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { CaptionCue, CaptionSpan } from './H01Captions.tsx';

function parseAssTime(s: string): number {
  const [h, m, rest] = s.split(':');
  return Number(h) * 3600 + Number(m) * 60 + Number(rest);
}

/** Parse burn.ass Dialogue events into structured cues. Splits on \N FIRST,
 *  then resolves per-line color spans ({\c&H0000E4FF&} = yellow/hot). */
export function parseCues(ass: string): CaptionCue[] {
  const cues: CaptionCue[] = [];
  for (const line of ass.split(/\r?\n/)) {
    if (!line.startsWith('Dialogue:')) continue;
    const fields = line.slice('Dialogue:'.length).split(',');
    const style = fields[3]!.trim();
    if (style === 'Disclosure') continue;
    const text = fields.slice(9).join(',');
    const lines: CaptionSpan[][] = text.split('\\N').map((ln) => {
      const spans: CaptionSpan[] = [];
      let hot = false;
      for (const part of ln.split(/(\{\\c&H[0-9A-Fa-f]+&\})/)) {
        const m = part.match(/^\{\\c&H([0-9A-Fa-f]+)&\}$/);
        if (m) {
          hot = m[1]!.toUpperCase() === '0000E4FF';
          continue;
        }
        if (part) spans.push({ t: part, hot });
      }
      return spans;
    });
    cues.push({
      start: parseAssTime(fields[1]!.trim()),
      end: parseAssTime(fields[2]!.trim()),
      style: style === 'HookBig' ? 'HookBig' : 'Body',
      lines,
    });
  }
  cues.sort((a, b) => a.start - b.start);
  return cues;
}

/** Serve a fixed set of files over localhost HTTP. */
export function serveFiles(files: string[]): { urlFor: (path: string) => string; stop: () => void } {
  const byName = new Map(files.map((f) => [basename(f), f]));
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const path = byName.get(basename(new URL(req.url).pathname));
      if (!path) return new Response('not found', { status: 404 });
      const bytes = await readFile(path);
      const type = path.endsWith('.ttf')
        ? 'font/ttf'
        : path.endsWith('.mp4')
          ? 'video/mp4'
          : path.endsWith('.wav')
            ? 'audio/wav'
            : 'application/octet-stream';
      return new Response(bytes, {
        headers: { 'content-type': type, 'access-control-allow-origin': '*' },
      });
    },
  });
  const origin = `http://localhost:${server.port}`;
  return {
    urlFor: (path: string) => `${origin}/${basename(path)}`,
    stop: () => server.stop(true),
  };
}
