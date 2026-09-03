/**
 * FULL Remotion assembly of the H01-series final (no ffmpeg picture step).
 *
 * Picture: hook take + gameplay segment (trimmed inside Remotion via
 * startFrom, end-aligned per Bogdan's rule), each scaled to fit 1080x1840 and
 * padded onto the 1080x1920 canvas at y=80 (permanent disclosure bar), hard
 * cut. Captions + disclosure identical to H01Captions (CSS blurred shadow).
 *
 * Audio: the pre-mixed track (narration + sidechain-ducked gameplay bed) from
 * the ffmpeg pipeline work dir — Remotion has no sidechain compressor, so the
 * mix stays an input. Everything else is Remotion-native.
 * 2026-09-03: both OffthreadVideo segments are MUTED — they were leaking the
 * hook take's own voice and the gameplay's original (hot) audio on top of the
 * pre-mixed track (V03 final measured −10.8 LUFS vs −19 mix; root cause of
 * "music drowns the voice" in the 2026-09-02 feedback doc).
 */
import { AbsoluteFill, Audio, OffthreadVideo, Series, continueRender, delayRender, useCurrentFrame, useVideoConfig } from 'remotion';
import { useEffect, useState } from 'react';
import { CaptionBlock, DisclosureBar, activeCue, type CaptionCue, type CaptionStyleConfig } from './H01Captions.tsx';

export interface H01AssembleProps {
  hookSrc: string;
  gameplaySrc: string;
  /** Source frame where the gameplay segment starts (rangeStartSec * fps). */
  gameplayStartFrame: number;
  audioSrc: string;
  fontUrl: string;
  cues: CaptionCue[];
  hookFrames: number;
  gameplayFrames: number;
  /** Per-iteration caption style; omit for the approved v18 default. */
  styleConfig?: CaptionStyleConfig;
}

/** Fit into 1080x1840 under the 80px disclosure bar, black padding. */
const Segment: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <AbsoluteFill>
    <div
      style={{
        position: 'absolute',
        top: 80,
        left: 0,
        width: 1080,
        height: 1840,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        backgroundColor: 'black',
      }}
    >
      {children}
    </div>
  </AbsoluteFill>
);

export const H01Assemble: React.FC<H01AssembleProps> = ({
  hookSrc,
  gameplaySrc,
  gameplayStartFrame,
  audioSrc,
  fontUrl,
  cues,
  hookFrames,
  gameplayFrames,
  styleConfig,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;

  const [handle] = useState(() => delayRender('loading fonts'));
  useEffect(() => {
    document.fonts.ready.then(() => continueRender(handle));
  }, [handle]);

  const active = activeCue(cues, t);

  return (
    <AbsoluteFill style={{ backgroundColor: 'black' }}>
      <style>{`@font-face { font-family: 'Montserrat'; src: url('${fontUrl}'); font-weight: 800; }`}</style>
      <Series>
        <Series.Sequence durationInFrames={hookFrames}>
          <Segment>
            <OffthreadVideo muted src={hookSrc} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
          </Segment>
        </Series.Sequence>
        <Series.Sequence durationInFrames={gameplayFrames}>
          <Segment>
            <OffthreadVideo
              muted
              src={gameplaySrc}
              startFrom={gameplayStartFrame}
              style={{ width: '100%', height: '100%', objectFit: 'contain' }}
            />
          </Segment>
        </Series.Sequence>
      </Series>
      <Audio src={audioSrc} />
      <DisclosureBar />
      {active ? <CaptionBlock cue={active} styleConfig={styleConfig} /> : null}
    </AbsoluteFill>
  );
};
