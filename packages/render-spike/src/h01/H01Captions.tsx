import { useEffect, useState } from 'react';
/**
 * H01-series caption overlay composition.
 *
 * The NOSUBS master (video + mixed audio, letterboxed with the 80px top bar)
 * plays untouched via <OffthreadVideo>; captions are rendered as HTML/CSS on
 * top so the shadow is a REAL blurred shadow (stacked text-shadow layers),
 * not the hard offset copy libass produces. Cue timings/highlights come from
 * the same burn.ass the ffmpeg pipeline uses (parsed by render-h01.ts), so
 * this render matches the approved caption paging/word-highlight logic.
 */
import {
  AbsoluteFill,
  OffthreadVideo,
  continueRender,
  delayRender,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';

export interface CaptionSpan {
  t: string;
  hot: boolean;
}

export interface CaptionCue {
  /** seconds, composition timeline */
  start: number;
  end: number;
  style: 'Body' | 'HookBig';
  lines: CaptionSpan[][];
}

export interface H01CaptionsProps {
  videoSrc: string;
  /** http URL of Montserrat-ExtraBold.ttf for the disclosure line. */
  fontUrl: string;
  cues: CaptionCue[];
  /** Per-iteration style variation; omit for the approved v18 look. */
  styleConfig?: CaptionStyleConfig;
}

const YELLOW = '#FFE400';

// Dense CapCut-style shadow: several tight opaque layers hugging the glyphs
// plus one wide soft layer. Text itself stays razor sharp on top.
const BODY_SHADOW = [
  '0 0 6px rgba(0,0,0,1)',
  '0 0 14px rgba(0,0,0,1)',
  '0 0 28px rgba(0,0,0,1)',
  '0 4px 10px rgba(0,0,0,1)',
  '0 8px 22px rgba(0,0,0,1)',
  '0 14px 48px rgba(0,0,0,0.95)',
].join(', ');

const HOOK_SHADOW = BODY_SHADOW;

/** Per-iteration style variation (Bogdan 2026-09-01): font/color/size/position
 *  can be randomized per variant; the approved blurred shadow and the
 *  disclosure stay fixed. All fields optional — defaults reproduce the
 *  approved v18 look. */
export interface CaptionStyleConfig {
  fontFamily?: string;
  fontSize?: number;
  /** Bottom offset of the Body block, px (hook sits 80px higher). */
  bottom?: number;
  highlightColor?: string;
  italic?: boolean;
}

export function CaptionBlock({
  cue,
  styleConfig,
}: { cue: CaptionCue; styleConfig?: CaptionStyleConfig }) {
  const isHook = cue.style === 'HookBig';
  const baseSize = styleConfig?.fontSize ?? 100;
  const baseBottom = styleConfig?.bottom ?? 320;
  return (
    <div
      style={{
        position: 'absolute',
        left: 40,
        right: 40,
        // Mirrors the ASS style: Alignment=2 (bottom-center), MarginV per style.
        bottom: isHook ? baseBottom + 80 : baseBottom,
        textAlign: 'center',
        fontFamily: styleConfig?.fontFamily ?? "'Arial Black', Arial, sans-serif",
        fontStyle: (styleConfig?.italic ?? true) ? 'italic' : 'normal',
        fontWeight: 900,
        fontSize: isHook ? Math.round(baseSize * 1.2) : baseSize,
        lineHeight: 1.08,
        color: 'white',
        textShadow: isHook ? HOOK_SHADOW : BODY_SHADOW,
        whiteSpace: 'pre-wrap',
      }}
    >
      {cue.lines.map((spans, li) => (
        <div key={li}>
          {spans.map((s, si) => (
            <span
              key={si}
              style={s.hot ? { color: styleConfig?.highlightColor ?? YELLOW } : undefined}
            >
              {s.t}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

/** Disclosure pinned inside the permanent 80px letterbox bar (ASS Disclosure event).
 *  Text is prop-overridable; defaults are the approved H01 wording. T1 drops
 *  the "AD •" token (Bogdan 2026-09-06: "ad: убирать из сабов — это чисто для
 *  обозначения"), keeping the referral + AI-host lines. */
export function DisclosureBar({
  line1 = 'AD • WE MAY RECEIVE A REFERRAL REWARD',
  line2 = 'AI-GENERATED HOST',
}: {
  line1?: string;
  line2?: string;
}) {
  return (
    <div
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        height: 80,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        fontFamily: "'Montserrat', sans-serif",
        fontWeight: 800,
        fontSize: 23,
        lineHeight: 1.25,
        color: 'white',
        textAlign: 'center',
      }}
    >
      <div>{line1}</div>
      <div>{line2}</div>
    </div>
  );
}

/** Finds the active cue at time t (cues are back-to-back; tolerate float wobble). */
export function activeCue(cues: CaptionCue[], t: number): CaptionCue | undefined {
  const EPS = 1e-4;
  let active: CaptionCue | undefined;
  for (const c of cues) {
    if (c.start > t + EPS) break;
    if (c.end >= t - EPS) active = c;
  }
  return active;
}

export const H01Captions: React.FC<H01CaptionsProps> = ({
  videoSrc,
  fontUrl,
  cues,
  styleConfig,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;

  // Wait for the disclosure font before the first frame is captured.
  const [handle] = useState(() => delayRender('loading fonts'));
  useEffect(() => {
    document.fonts.ready.then(() => continueRender(handle));
  }, [handle]);

  const active = activeCue(cues, t);

  return (
    <AbsoluteFill style={{ backgroundColor: 'black' }}>
      <style>{`@font-face { font-family: 'Montserrat'; src: url('${fontUrl}'); font-weight: 800; }`}</style>
      <OffthreadVideo muted src={videoSrc} />
      <DisclosureBar />
      {active ? <CaptionBlock cue={active} styleConfig={styleConfig} /> : null}
    </AbsoluteFill>
  );
};
