import { useEffect, useState } from 'react';
/**
 * T1 template composition (design: docs/superpowers/specs/2026-09-05-template-system-design.md).
 * Variant A (замещение): gameplay OffthreadVideo runs full-length underneath
 * (its sound is in the pre-mixed audio input, NOT here — muted); the gen-clip
 * covers the picture for the first genClipFrames; the endcard covers the last
 * endcardFrames. Captions + permanent 80px disclosure bar identical to H01.
 * All video layers are MUTED (2026-09-03 H01 lesson: OffthreadVideo audio
 * leaks onto the pre-mixed track otherwise).
 */
import {
  AbsoluteFill,
  Audio,
  OffthreadVideo,
  Sequence,
  continueRender,
  delayRender,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import {
  CaptionBlock,
  type CaptionCue,
  type CaptionStyleConfig,
  DisclosureBar,
  activeCue,
} from '../h01/H01Captions.tsx';

export interface TemplateAssembleProps {
  gameplaySrc: string;
  /** Source frame where the gameplay underlay starts (gameplayStartSec * fps). */
  gameplayStartFrame: number;
  genClipSrc: string;
  genClipFrames: number;
  endcardSrc: string;
  endcardFrames: number;
  audioSrc: string;
  fontUrl: string;
  cues: CaptionCue[];
  totalFrames: number;
  /** Caption style preset; omit for the approved v18 default. */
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

const fitStyle: React.CSSProperties = { width: '100%', height: '100%', objectFit: 'contain' };

export const TemplateAssemble: React.FC<TemplateAssembleProps> = ({
  gameplaySrc,
  gameplayStartFrame,
  genClipSrc,
  genClipFrames,
  endcardSrc,
  endcardFrames,
  audioSrc,
  fontUrl,
  cues,
  totalFrames,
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
      <Segment>
        <OffthreadVideo muted src={gameplaySrc} startFrom={gameplayStartFrame} style={fitStyle} />
      </Segment>
      <Sequence from={0} durationInFrames={genClipFrames}>
        <Segment>
          <OffthreadVideo muted src={genClipSrc} style={fitStyle} />
        </Segment>
      </Sequence>
      <Sequence from={totalFrames - endcardFrames} durationInFrames={endcardFrames}>
        <Segment>
          <OffthreadVideo muted src={endcardSrc} style={fitStyle} />
        </Segment>
      </Sequence>
      <Audio src={audioSrc} />
      <DisclosureBar line1="WE MAY RECEIVE A REFERRAL REWARD" />
      {active ? <CaptionBlock cue={active} styleConfig={styleConfig} /> : null}
    </AbsoluteFill>
  );
};
