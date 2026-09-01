/** Drive VectCutAPI (localhost:9001) to build a CapCut draft for one
 *  assembled variant: NOSUBS video + caption texts parsed from the variant's
 *  burn.ass (per-word yellow highlight preserved via text_styles).
 *  Usage: bun apps/api/src/scripts/h01-series/capcut-draft.ts H01V01
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '../../../../..');
const API = process.env.CAPCUT_API_URL ?? 'http://localhost:9001';
const DRAFT_FOLDER = 'C:/Users/pc/AppData/Local/CapCut/User Data/Projects/com.lveditor.draft';
const YELLOW = '&H0000E4FF&';

interface Cue {
  from: number;
  to: number;
  style: string;
  text: string; // plain text, \N kept
  hotRanges: Array<[number, number]>; // char ranges of yellow spans
}

function parseAssTime(t: string): number {
  const [h, m, rest] = t.split(':');
  const [s, cs] = rest.split('.');
  return Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(cs) / 100;
}

function parseAss(ass: string): Cue[] {
  const cues: Cue[] = [];
  for (const line of ass.split('\n')) {
    if (!line.startsWith('Dialogue:')) continue;
    const parts = line.split(',');
    const style = parts[3];
    if (style === 'Disclosure') continue;
    const raw = parts.slice(9).join(',').replace(/\\N/g, '\n');
    // Walk the text, tracking yellow spans
    let plain = '';
    const hotRanges: Array<[number, number]> = [];
    let hot = false;
    const re = /\{\\c&H([0-9A-Fa-f]{2,8})&\}/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(raw)) !== null) {
      plain += raw.slice(last, m.index);
      if (hot) hotRanges[hotRanges.length - 1][1] = plain.length;
      hot = `&H${m[1]}&`.toUpperCase() === YELLOW;
      if (hot) hotRanges.push([plain.length, plain.length]);
      last = m.index + m[0].length;
    }
    plain += raw.slice(last);
    if (hot) hotRanges[hotRanges.length - 1][1] = plain.length;
    cues.push({
      from: parseAssTime(parts[1]),
      to: parseAssTime(parts[2]),
      style,
      text: plain.replace(/\\N/g, '\n'),
      hotRanges,
    });
  }
  return cues;
}

async function post(path: string, body: object): Promise<any> {
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as any;
  if (!json.success) throw new Error(`${path} failed: ${JSON.stringify(json).slice(0, 400)}`);
  return json.output ?? json;
}

async function main(): Promise<void> {
  const variant = Bun.argv[2];
  if (!variant) throw new Error('USAGE: bun capcut-draft.ts <variant>');
  const videoId = `${variant}-FINAL-20260901`;
  const assPath = resolve(ROOT, `output/h01/finals/h01-series/work/${videoId}/burn.ass`);
  const videoPath = resolve(ROOT, `output/h01/finals/h01-series/${videoId}-NOSUBS.mp4`);
  const cues = parseAss(await readFile(assPath, 'utf8'));
  console.log(`parsed ${cues.length} caption events from burn.ass`);

  const { draft_id: draftId } = await post('/create_draft', { width: 1080, height: 1920 });
  console.log('draft_id:', draftId);

  await post('/add_video', {
    video_url: videoPath,
    draft_id: draftId,
    start: 0,
    end: 17.931,
  });
  console.log('video added');

  for (const cue of cues) {
    await post('/add_text', {
      text: cue.text,
      start: cue.from,
      end: cue.to,
      draft_id: draftId,
      transform_y: cue.style === 'HookBig' ? -0.65 : -0.7,
      font_size: cue.style === 'HookBig' ? 12 : 10,
      font_color: '#FFFFFF',
      // Native CapCut shadow (the look from Bogdan's reference):
      shadow_enabled: true,
      shadow_color: '#000000',
      shadow_alpha: 1.0,
      shadow_angle: -90.0,
      shadow_distance: 6.0,
      shadow_smoothing: 0.4,
      border_width: 0.0,
      ...(cue.hotRanges.length
        ? { text_styles: cue.hotRanges.map(([start, end]) => ({ start, end, font_color: '#FFE400' })) }
        : {}),
    });
  }
  console.log(`${cues.length} texts added`);

  const saved = await post('/save_draft', { draft_id: draftId, draft_folder: DRAFT_FOLDER });
  console.log('saved:', JSON.stringify(saved).slice(0, 300));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
