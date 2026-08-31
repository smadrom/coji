import { describe, expect, test } from 'bun:test';
import { Jimp } from 'jimp';
import { type CropBox, detectPanelBoxes, extractPanels } from './contact-sheet-crop.ts';

const BG = 0xe8e0d0ff; // beige matte, like the v1 failure case

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Image = InstanceType<typeof Jimp>;

function fillNoise(image: Image, box: CropBox, seed: number): void {
  const rand = mulberry32(seed);
  for (let y = box.y; y < box.y + box.h; y++) {
    for (let x = box.x; x < box.x + box.w; x++) {
      const r = Math.floor(rand() * 256);
      const g = Math.floor(rand() * 256);
      const b = Math.floor(rand() * 256);
      image.setPixelColor(((r << 24) | (g << 16) | (b << 8) | 0xff) >>> 0, x, y);
    }
  }
}

function speckle(image: Image, box: CropBox, density: number, seed: number): void {
  const rand = mulberry32(seed);
  for (let y = box.y; y < box.y + box.h; y++) {
    for (let x = box.x; x < box.x + box.w; x++) {
      if (rand() < density) image.setPixelColor(0x202020ff, x, y);
    }
  }
}

describe('detectPanelBoxes', () => {
  test('full-bleed two noisy halves: no margins, no divider, split at midpoint', () => {
    const image = new Jimp({ width: 512, height: 512, color: BG });
    fillNoise(image, { x: 0, y: 0, w: 256, h: 512 }, 1);
    fillNoise(image, { x: 256, y: 0, w: 256, h: 512 }, 2);

    const boxes = detectPanelBoxes(image.bitmap);

    expect(boxes.outer).toEqual({ x: 0, y: 0, w: 512, h: 512 });
    expect(boxes.divider).toBeNull();
    expect(boxes.left).toEqual({ x: 0, y: 0, w: 256, h: 512 });
    expect(boxes.right).toEqual({ x: 256, y: 0, w: 256, h: 512 });
  });

  test('trims margins and a sparse text band, splits at a uniform divider', () => {
    // Layout mimics the v1 failure: 16px matte, two noisy panels,
    // a 2px gray divider at x=255..256, and a sparse "START/END" text
    // band (5% dark speckle) below the panels.
    const image = new Jimp({ width: 512, height: 512, color: BG });
    fillNoise(image, { x: 16, y: 16, w: 239, h: 394 }, 3); // left panel  16..255 x, 16..410 y
    fillNoise(image, { x: 257, y: 16, w: 239, h: 394 }, 4); // right panel 257..496 x, 16..410 y
    for (let y = 16; y < 410; y++) {
      image.setPixelColor(0x808080ff, 255, y);
      image.setPixelColor(0x808080ff, 256, y);
    }
    speckle(image, { x: 32, y: 430, w: 448, h: 40 }, 0.05, 5); // text band

    const boxes = detectPanelBoxes(image.bitmap);

    expect(boxes.outer).toEqual({ x: 16, y: 16, w: 480, h: 394 });
    expect(boxes.divider).toEqual({ x: 255, y: 16, w: 2, h: 394 });
    expect(boxes.left).toEqual({ x: 16, y: 16, w: 239, h: 394 });
    expect(boxes.right).toEqual({ x: 257, y: 16, w: 239, h: 394 });
  });

  test('bridges a thin pure-black divider when the background is black too', () => {
    // Reproduces the live run failure (margins too large w 50.2%, h 13.3%):
    // black letterbox bars top/bottom and a 4px pure-black divider at
    // x=254..258. With background also black the divider column reads as a
    // content gap and must be bridged, not split the run in two.
    const image = new Jimp({ width: 512, height: 512, color: 0x000000ff });
    fillNoise(image, { x: 0, y: 34, w: 254, h: 444 }, 101);
    fillNoise(image, { x: 258, y: 34, w: 254, h: 444 }, 202);

    const boxes = detectPanelBoxes(image.bitmap);

    expect(boxes.outer).toEqual({ x: 0, y: 34, w: 512, h: 444 });
    expect(boxes.divider).toEqual({ x: 254, y: 34, w: 4, h: 444 });
    expect(boxes.left).toEqual({ x: 0, y: 34, w: 254, h: 444 });
    expect(boxes.right).toEqual({ x: 258, y: 34, w: 254, h: 444 });
  });

  test('wide interior gap between panels (H03V02 raw): edge-span fallback keeps both panels', () => {
    // Reproduces the 2026-08-31 male-variant failure ("margins w 52.9%"):
    // two panels with small 8px outer matte but a 36px white gap between
    // them — wider than the bridge limit, so a single longest run is one
    // panel. The edge-span fallback must recover the full pair.
    const image = new Jimp({ width: 512, height: 512, color: BG });
    fillNoise(image, { x: 8, y: 8, w: 238, h: 496 }, 7);
    fillNoise(image, { x: 266, y: 8, w: 238, h: 496 }, 8);

    const boxes = detectPanelBoxes(image.bitmap);

    expect(boxes.outer).toEqual({ x: 8, y: 8, w: 496, h: 496 });
    expect(boxes.divider).toEqual({ x: 246, y: 8, w: 20, h: 496 });
    expect(boxes.left).toEqual({ x: 8, y: 8, w: 238, h: 496 });
    expect(boxes.right).toEqual({ x: 266, y: 8, w: 238, h: 496 });
  });

  test('throws on a blank canvas', () => {
    const image = new Jimp({ width: 512, height: 512, color: BG });
    expect(() => detectPanelBoxes(image.bitmap)).toThrow(/no content region/);
  });

  test('throws when margins exceed 25% of the canvas', () => {
    const image = new Jimp({ width: 512, height: 512, color: BG });
    fillNoise(image, { x: 128, y: 128, w: 128, h: 384 }, 6);
    expect(() => detectPanelBoxes(image.bitmap)).toThrow(/margins too large/);
  });

  test('throws on a landscape near-full-bleed canvas: halves are not portrait', () => {
    // The margins check passes (full bleed), so the per-panel portrait guard
    // must be the one that trips. On a square canvas this guard is
    // unreachable — the margins check fires first — hence landscape.
    const image = new Jimp({ width: 1024, height: 512, color: BG });
    fillNoise(image, { x: 0, y: 0, w: 512, h: 512 }, 7);
    fillNoise(image, { x: 512, y: 0, w: 512, h: 512 }, 8);
    expect(() => detectPanelBoxes(image.bitmap)).toThrow(/not portrait/);
  });
});

describe('extractPanels', () => {
  test('returns two 720x1280 PNG buffers from the detected boxes', async () => {
    const image = new Jimp({ width: 512, height: 512, color: BG });
    fillNoise(image, { x: 0, y: 0, w: 256, h: 512 }, 1);
    fillNoise(image, { x: 256, y: 0, w: 256, h: 512 }, 2);
    const boxes = detectPanelBoxes(image.bitmap);

    const panels = await extractPanels(image, boxes);

    const start = await Jimp.read(Buffer.from(panels.start.bytes));
    const end = await Jimp.read(Buffer.from(panels.end.bytes));
    expect(start.bitmap.width).toBe(720);
    expect(start.bitmap.height).toBe(1280);
    expect(end.bitmap.width).toBe(720);
    expect(end.bitmap.height).toBe(1280);
    expect(panels.start.sourceBox).toEqual(boxes.left);
    expect(panels.end.sourceBox).toEqual(boxes.right);
  });

  test('left half lands in START (no swap) after a center cover-crop', async () => {
    // Target aspect 256x455 = 9:16 on a 256x512 panel: cover-crop removes
    // 28/29px top/bottom (crop y offset 29) and the resize is then identity,
    // so output pixels must equal source pixels at (x, y - 29) exactly.
    const image = new Jimp({ width: 512, height: 512, color: BG });
    fillNoise(image, { x: 0, y: 0, w: 256, h: 512 }, 11);
    fillNoise(image, { x: 256, y: 0, w: 256, h: 512 }, 22);
    const boxes = detectPanelBoxes(image.bitmap);

    const panels = await extractPanels(image, boxes, 256, 455);

    const start = await Jimp.read(Buffer.from(panels.start.bytes));
    const end = await Jimp.read(Buffer.from(panels.end.bytes));
    expect(start.bitmap.width).toBe(256);
    expect(start.bitmap.height).toBe(455);

    const pixelAt = (bitmap: { width: number; data: Uint8Array }, x: number, y: number) => {
      const i = (y * bitmap.width + x) * 4;
      return [bitmap.data[i]!, bitmap.data[i + 1]!, bitmap.data[i + 2]!];
    };
    // Sample inside the cropped band (source y in [29, 484)).
    for (const [sx, sy] of [
      [10, 100],
      [200, 300],
      [128, 480],
    ] as const) {
      const source = pixelAt(image.bitmap, sx, sy);
      expect(pixelAt(start.bitmap, sx, sy - 29)).toEqual(source);
      // Different noise seed on the right half: END must not contain it.
      expect(pixelAt(end.bitmap, sx, sy - 29)).not.toEqual(source);
    }
  });
});
