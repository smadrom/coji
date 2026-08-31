import { describe, expect, test } from 'bun:test';
import { quotedVideoCostUsd, VIDEO_MODELS } from './stages/video.ts';

const base = { imageUrl: 'https://x/start.png', endImageUrl: 'https://x/end.png', line: 'giiirl… what is that?' };

describe('VIDEO_MODELS.kling', () => {
  test('body keeps the proven combo: single prompt + END anchor + cfg 0.8', () => {
    const body = VIDEO_MODELS.kling.buildBody(base);
    expect(body.start_image_url).toBe(base.imageUrl);
    expect(body.end_image_url).toBe(base.endImageUrl);
    expect(body.cfg_scale).toBe(0.8);
    expect(body.generate_audio).toBe(true);
    expect(body.duration).toBe('5');
    expect(body.prompt).toContain('says: "giiirl… what is that?"');
    expect('multi_prompt' in body).toBe(false);
  });
  test('quotes $0.63 per 5s take', () => {
    expect(quotedVideoCostUsd('kling')).toBeCloseTo(0.63);
  });
});

describe('VIDEO_MODELS.h3max', () => {
  test('body maps to the MiniMax schema: image_url + end_image_url + 768P, timestamped prompt', () => {
    const body = VIDEO_MODELS.h3max.buildBody(base);
    expect(body.image_url).toBe(base.imageUrl);
    expect(body.end_image_url).toBe(base.endImageUrl);
    expect(body.resolution).toBe('768P');
    expect(body.prompt_expansion_mode).toBe('balanced');
    expect(body.duration).toBe(5);
    // H3-native format: timecoded beats + <d> dialogue tags + tone + soundscape.
    expect(body.prompt).toContain('From 00:00.000 to 00:02.000');
    expect(body.prompt).toContain('in complete silence');
    expect(body.prompt).toContain('At 00:02.000 she turns her face to the camera');
    expect(body.prompt).toContain('one continuous rapid phrase without any pause');
    expect(body.prompt).toContain('<d>[English] giiirl… what is that?</d>');
    expect(body.prompt).toContain('overall_soundscape:');
    expect(body.prompt).toContain('non_diegetic_music: N/A');
    expect('start_image_url' in body).toBe(false);
    expect('cfg_scale' in body).toBe(false);
  });
  test('endpoint and promo quote ($0.20 per 5s take)', () => {
    expect(VIDEO_MODELS.h3max.endpoint).toBe('minimax/h3-max/image-to-video');
    expect(quotedVideoCostUsd('h3max')).toBeCloseTo(0.2);
  });
  test('no END frame -> no end_image_url key', () => {
    const body = VIDEO_MODELS.h3max.buildBody({ ...base, endImageUrl: null });
    expect('end_image_url' in body).toBe(false);
  });
});
