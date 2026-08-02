/**
 * Browser-side Remotion composition for the editor Player preview.
 *
 * Uses <Video> (not <OffthreadVideo>) — <OffthreadVideo> requires the Remotion
 * server-side renderer (Chromium); in the browser Player we use the standard
 * HTML5 <Video> component which works everywhere.
 *
 * Shape mirrors remotion-compositions.tsx (server) so inputProps are compatible
 * with the RenderProvider's CojiCompositionProps.
 *
 * GCO ad-mode: when `adOverlay` is passed (ad projects), the preview shows the
 * same elements the ffmpeg export burns — chunked subtitles, the scrolling
 * disclaimer ticker, the end card (appended as a Series.Sequence), UI-template
 * inserts with the auto-filled amount, and the background music at low volume.
 * The ticker x-position is computed from the CURRENT FRAME (no CSS animation),
 * so scrubbing stays correct. Documented preview/final drift: text metrics and
 * the music fade-out are approximations of the ffmpeg render.
 */

import { chunkSubtitles, subtitleAtSeconds } from '@coji/shared/subtitles';
import { AbsoluteFill, Audio, Img, Series, Video, useCurrentFrame, useVideoConfig } from 'remotion';

export interface EditorClipProps {
  /** Signed http(s) URL of the clip. */
  videoUrl: string;
  /** Duration of this clip in frames (required for Series.Sequence). */
  durationInFrames: number;
  /** Skip this many frames from the start (Remotion startFrom). */
  startFrom?: number;
  /** Stop at this frame (Remotion endAt). */
  endAt?: number;
}

/** Mirrors RenderAdOverlay (@coji/shared/providers) for the browser preview. */
export interface AdOverlayProps {
  subtitles: { from: number; to: number; text: string }[];
  disclaimerText: string;
  musicUrl?: string;
  endCard: { iconUrl?: string; slogan: string; durationS: number };
  uiOverlays: {
    from: number;
    to: number;
    templateUrl: string;
    amountText: string;
    region: { x: number; y: number; fontSize: number };
  }[];
  expectedDurationSeconds: number;
}

export interface EditorCompositionProps {
  clips: EditorClipProps[];
  /** Optional audio track URL. */
  audioUrl?: string;
  /** GCO ad-mode overlays (ad projects only). */
  adOverlay?: AdOverlayProps;
}

/** Total frames across all clips. */
export function totalFrames(clips: EditorClipProps[]): number {
  return clips.reduce((sum, c) => sum + c.durationInFrames, 0);
}

/** Extra preview frames for the ad end card (appended after the last clip). */
export function endCardFrames(overlay: AdOverlayProps | undefined, fps: number): number {
  return overlay ? Math.max(0, Math.round(overlay.endCard.durationS * fps)) : 0;
}

const TEXT_FONT = 'Roboto, sans-serif';
const TEXT_SHADOW = '0 2px 8px rgba(0,0,0,0.9), 0 0 2px #000';

/** Chunked subtitle cue at the playhead (same chunking as the ffmpeg export). */
function AdSubtitleLayer({ overlay }: { overlay: AdOverlayProps }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const cue = subtitleAtSeconds(chunkSubtitles(overlay.subtitles), frame / fps);
  if (!cue) return null;
  return (
    <div style={{ position: 'absolute', left: 0, right: 0, bottom: 240, textAlign: 'center' }}>
      <span
        style={{
          fontFamily: TEXT_FONT,
          fontSize: 64,
          fontWeight: 700,
          color: 'white',
          textShadow: TEXT_SHADOW,
          padding: '0 60px',
        }}
      >
        {cue.text}
      </span>
    </div>
  );
}

/** Scrolling disclaimer ticker, frame-driven (scrub-safe), whole duration. */
function AdTickerLayer({ overlay }: { overlay: AdOverlayProps }) {
  const frame = useCurrentFrame();
  const { fps, width } = useVideoConfig();
  const fontSize = 40;
  // Text width estimate (preview approximation of drawtext's text_w).
  const textWidth = overlay.disclaimerText.length * fontSize * 0.55;
  const cycle = width + textWidth;
  const x = width - (((frame / fps) * 200) % cycle);
  return (
    <div
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 90,
        height: 56,
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          position: 'absolute',
          transform: `translateX(${x}px)`,
          fontFamily: TEXT_FONT,
          fontSize,
          color: 'white',
          textShadow: TEXT_SHADOW,
          whiteSpace: 'nowrap',
        }}
      >
        {overlay.disclaimerText}
      </div>
    </div>
  );
}

/** UI-template inserts (fullscreen PNG + the auto-filled amount) in their windows. */
function AdUiOverlayLayer({ overlay }: { overlay: AdOverlayProps }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const active = overlay.uiOverlays.filter((o) => t >= o.from && t < o.to);
  return (
    <>
      {active.map((o, i) => (
        // index key is stable — overlay list is static per composition
        // biome-ignore lint/suspicious/noArrayIndexKey: static overlay list
        <div key={i} style={{ position: 'absolute', inset: 0 }}>
          <Img src={o.templateUrl} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          <div
            style={{
              position: 'absolute',
              left: o.region.x,
              top: o.region.y,
              fontFamily: TEXT_FONT,
              fontSize: o.region.fontSize,
              fontWeight: 700,
              color: 'white',
              textShadow: TEXT_SHADOW,
            }}
          >
            {o.amountText}
          </div>
        </div>
      ))}
    </>
  );
}

/** End card: flat bg + centred icon + slogan (no CTA button, same as ffmpeg). */
function AdEndCard({ overlay }: { overlay: AdOverlayProps }) {
  return (
    <AbsoluteFill
      style={{ backgroundColor: '#111', justifyContent: 'center', alignItems: 'center' }}
    >
      {overlay.endCard.iconUrl ? (
        <Img src={overlay.endCard.iconUrl} style={{ width: 280, height: 280, marginBottom: 80 }} />
      ) : null}
      <div
        style={{
          fontFamily: TEXT_FONT,
          fontSize: 72,
          fontWeight: 700,
          color: 'white',
          textAlign: 'center',
          padding: '0 80px',
        }}
      >
        {overlay.endCard.slogan}
      </div>
    </AbsoluteFill>
  );
}

export function CojiEditorComposition({ clips, audioUrl, adOverlay }: EditorCompositionProps) {
  const { fps } = useVideoConfig();
  const ecFrames = endCardFrames(adOverlay, fps);
  return (
    <AbsoluteFill style={{ backgroundColor: 'black' }}>
      <Series>
        {clips.map((clip, i) => (
          // index key is stable — clips are ordered and caller controls the array
          // biome-ignore lint/suspicious/noArrayIndexKey: ordered clip list, stable
          <Series.Sequence key={i} durationInFrames={clip.durationInFrames}>
            <Video
              src={clip.videoUrl}
              startFrom={clip.startFrom}
              endAt={clip.endAt}
              // COVER to match the ffmpeg export (fill the 9:16 frame, center-crop
              // overflow) so the editor preview is WYSIWYG with the rendered file.
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          </Series.Sequence>
        ))}
        {adOverlay && ecFrames > 0 ? (
          <Series.Sequence durationInFrames={ecFrames}>
            <AdEndCard overlay={adOverlay} />
          </Series.Sequence>
        ) : null}
      </Series>
      {adOverlay ? (
        <>
          <AdUiOverlayLayer overlay={adOverlay} />
          <AdSubtitleLayer overlay={adOverlay} />
          <AdTickerLayer overlay={adOverlay} />
        </>
      ) : null}
      {audioUrl ? <Audio src={audioUrl} /> : null}
      {adOverlay?.musicUrl ? <Audio src={adOverlay.musicUrl} volume={0.15} /> : null}
    </AbsoluteFill>
  );
}
