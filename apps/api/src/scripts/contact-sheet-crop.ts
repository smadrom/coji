/**
 * Deterministic contact-sheet splitting for the START/END pair generator.
 *
 * Detects the outer matte (uniform margins, tolerant of sparse specks such
 * as rendered text), finds an optional uniform divider band near the canvas
 * center, and cuts two portrait panels resized to 720x1280 by default.
 * Pure bitmap analysis — no paid calls, fully unit-testable.
 */
import type { Jimp } from 'jimp';

export interface Bitmap {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface CropBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PanelBoxes {
  outer: CropBox;
  left: CropBox;
  right: CropBox;
  divider: CropBox | null;
}

export interface ExtractedPanel {
  bytes: Uint8Array;
  sourceBox: CropBox;
}

export interface ExtractedPanels {
  start: ExtractedPanel;
  end: ExtractedPanel;
}

const COLOR_DISTANCE_THRESHOLD = 24;
const CONTENT_FRACTION_THRESHOLD = 0.5;
const DIVIDER_WINDOW_FRACTION = 0.1;
const DIVIDER_MAX_WIDTH_FRACTION = 0.05;
const UNIFORM_COLUMN_MAD = 8;
const MIN_PANEL_ASPECT = 1.3; // h/w; 9:16 = 1.78, tolerance for crop jitter
const MAX_MARGIN_FRACTION = 0.25;

type Rgb = [number, number, number];

function cornerBackground(bitmap: Bitmap): Rgb {
  const indices = [
    0,
    bitmap.width - 1,
    (bitmap.height - 1) * bitmap.width,
    bitmap.width * bitmap.height - 1,
  ];
  let r = 0;
  let g = 0;
  let b = 0;
  for (const pixel of indices) {
    const i = pixel * 4;
    r += bitmap.data[i]!;
    g += bitmap.data[i + 1]!;
    b += bitmap.data[i + 2]!;
  }
  return [r / indices.length, g / indices.length, b / indices.length];
}

function distanceFromBackground(bitmap: Bitmap, index: number, bg: Rgb): number {
  const dr = bitmap.data[index]! - bg[0];
  const dg = bitmap.data[index + 1]! - bg[1];
  const db = bitmap.data[index + 2]! - bg[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function rowFractions(bitmap: Bitmap, bg: Rgb, x0 = 0, x1 = bitmap.width): number[] {
  const fractions: number[] = [];
  for (let y = 0; y < bitmap.height; y++) {
    let nonBg = 0;
    for (let x = x0; x < x1; x++) {
      const i = (y * bitmap.width + x) * 4;
      if (distanceFromBackground(bitmap, i, bg) > COLOR_DISTANCE_THRESHOLD) nonBg++;
    }
    fractions.push(nonBg / (x1 - x0));
  }
  return fractions;
}

function columnFractions(bitmap: Bitmap, bg: Rgb): number[] {
  const fractions: number[] = [];
  for (let x = 0; x < bitmap.width; x++) {
    let nonBg = 0;
    for (let y = 0; y < bitmap.height; y++) {
      const i = (y * bitmap.width + x) * 4;
      if (distanceFromBackground(bitmap, i, bg) > COLOR_DISTANCE_THRESHOLD) nonBg++;
    }
    fractions.push(nonBg / bitmap.height);
  }
  return fractions;
}

function longestContentRun(fractions: number[]): { start: number; end: number } {
  let best = { start: 0, end: 0 };
  let current = -1;
  for (let i = 0; i <= fractions.length; i++) {
    const isContent = i < fractions.length && fractions[i]! >= CONTENT_FRACTION_THRESHOLD;
    if (isContent && current < 0) current = i;
    if (!isContent && current >= 0) {
      if (i - current > best.end - best.start) best = { start: current, end: i };
      current = -1;
    }
  }
  if (best.end === 0) {
    throw new Error('contact-sheet crop: no content region detected');
  }
  return best;
}

function columnMeanAbsoluteDeviation(bitmap: Bitmap, x: number, y0: number, y1: number): number {
  let sum = 0;
  const count = y1 - y0;
  for (let y = y0; y < y1; y++) {
    const i = (y * bitmap.width + x) * 4;
    sum += 0.299 * bitmap.data[i]! + 0.587 * bitmap.data[i + 1]! + 0.114 * bitmap.data[i + 2]!;
  }
  const mean = sum / count;
  let deviation = 0;
  for (let y = y0; y < y1; y++) {
    const i = (y * bitmap.width + x) * 4;
    const luma =
      0.299 * bitmap.data[i]! + 0.587 * bitmap.data[i + 1]! + 0.114 * bitmap.data[i + 2]!;
    deviation += Math.abs(luma - mean);
  }
  return deviation / count;
}

function detectDivider(bitmap: Bitmap, outer: CropBox): CropBox | null {
  const center = outer.x + Math.floor(outer.w / 2);
  const windowPx = Math.floor(outer.w * DIVIDER_WINDOW_FRACTION);
  const maxWidth = Math.max(1, Math.floor(outer.w * DIVIDER_MAX_WIDTH_FRACTION));
  const from = Math.max(outer.x, center - windowPx);
  const to = Math.min(outer.x + outer.w, center + windowPx);
  let best: { start: number; end: number } | null = null;
  let current = -1;
  for (let x = from; x <= to; x++) {
    const uniform =
      x < to &&
      columnMeanAbsoluteDeviation(bitmap, x, outer.y, outer.y + outer.h) < UNIFORM_COLUMN_MAD;
    if (uniform && current < 0) current = x;
    if (!uniform && current >= 0) {
      const run = { start: current, end: x };
      const width = run.end - run.start;
      if (width <= maxWidth && (!best || width > best.end - best.start)) best = run;
      current = -1;
    }
  }
  if (!best) return null;
  return { x: best.start, y: outer.y, w: best.end - best.start, h: outer.h };
}

export function detectPanelBoxes(bitmap: Bitmap): PanelBoxes {
  const bg = cornerBackground(bitmap);
  // Columns first, then rows measured across the content columns only —
  // otherwise a narrow tall panel never reaches the row fraction threshold.
  const cols = longestContentRun(columnFractions(bitmap, bg));
  const rows = longestContentRun(rowFractions(bitmap, bg, cols.start, cols.end));
  const outer: CropBox = {
    x: cols.start,
    y: rows.start,
    w: cols.end - cols.start,
    h: rows.end - rows.start,
  };
  const marginW = (bitmap.width - outer.w) / bitmap.width;
  const marginH = (bitmap.height - outer.h) / bitmap.height;
  if (marginW > MAX_MARGIN_FRACTION || marginH > MAX_MARGIN_FRACTION) {
    throw new Error(
      `contact-sheet crop: margins too large (w ${(marginW * 100).toFixed(1)}%, h ${(marginH * 100).toFixed(1)}%)`,
    );
  }
  const divider = detectDivider(bitmap, outer);
  let left: CropBox;
  let right: CropBox;
  if (divider) {
    left = { x: outer.x, y: outer.y, w: divider.x - outer.x, h: outer.h };
    right = {
      x: divider.x + divider.w,
      y: outer.y,
      w: outer.x + outer.w - (divider.x + divider.w),
      h: outer.h,
    };
  } else {
    const mid = outer.x + Math.floor(outer.w / 2);
    left = { x: outer.x, y: outer.y, w: mid - outer.x, h: outer.h };
    right = { x: mid, y: outer.y, w: outer.x + outer.w - mid, h: outer.h };
  }
  for (const [name, panel] of [
    ['LEFT', left],
    ['RIGHT', right],
  ] as const) {
    const aspect = panel.h / panel.w;
    if (aspect < MIN_PANEL_ASPECT) {
      throw new Error(`contact-sheet crop: ${name} panel not portrait (h/w=${aspect.toFixed(2)})`);
    }
  }
  return { outer, left, right, divider };
}

export async function extractPanels(
  image: InstanceType<typeof Jimp>,
  boxes: PanelBoxes,
  targetWidth = 720,
  targetHeight = 1280,
): Promise<ExtractedPanels> {
  const cut = async (box: CropBox): Promise<Uint8Array> => {
    const panel = image.clone().crop({ x: box.x, y: box.y, w: box.w, h: box.h });
    panel.resize({ w: targetWidth, h: targetHeight });
    return new Uint8Array(await panel.getBuffer('image/png'));
  };
  return {
    start: { bytes: await cut(boxes.left), sourceBox: boxes.left },
    end: { bytes: await cut(boxes.right), sourceBox: boxes.right },
  };
}
