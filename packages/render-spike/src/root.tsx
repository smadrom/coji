/**
 * Remotion root — registers the two compositions used by the smoke test.
 * The Composite's default props are placeholders; the smoke runner overrides
 * `clipSrc`/`audioSrc` with real file:// URLs via inputProps.
 */
import { Composition } from 'remotion';
import { CLIP_DURATION, Composite, FPS, HEIGHT, SolidClip, WIDTH } from './compositions.tsx';
import { H01Assemble } from './h01/H01Assemble.tsx';
import { H01Captions } from './h01/H01Captions.tsx';
import { TemplateAssemble } from './templates/TemplateAssemble.tsx';

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="SolidClip"
        component={SolidClip}
        durationInFrames={CLIP_DURATION}
        fps={FPS}
        width={WIDTH}
        height={HEIGHT}
      />
      <Composition
        id="Composite"
        // Remotion's Composition generic expects a Zod schema; this spike has
        // none, so cast the typed component to the loose component type.
        component={Composite as unknown as React.FC<Record<string, unknown>>}
        durationInFrames={CLIP_DURATION}
        fps={FPS}
        width={WIDTH}
        height={HEIGHT}
        defaultProps={{ clipSrc: '', audioSrc: '' } as Record<string, unknown>}
      />
      {/* H01V01 final with CSS-shadow captions; cues/video come via inputProps
          from h01/render-h01.ts. Duration = NOSUBS master (536 frames @30fps). */}
      <Composition
        id="H01Captions"
        component={H01Captions as unknown as React.FC<Record<string, unknown>>}
        durationInFrames={536}
        fps={30}
        width={1080}
        height={1920}
        defaultProps={{ videoSrc: '', fontUrl: '', cues: [] } as Record<string, unknown>}
      />
      {/* FULL Remotion assembly (hook + gameplay trim + captions + audio mix
          input); props from h01/render-h01-series.ts. Duration computed from
          per-variant hook/gameplay frame counts. */}
      <Composition
        id="H01Assemble"
        component={H01Assemble as unknown as React.FC<Record<string, unknown>>}
        durationInFrames={538}
        fps={30}
        width={1080}
        height={1920}
        defaultProps={
          {
            hookSrc: '',
            gameplaySrc: '',
            gameplayStartFrame: 0,
            audioSrc: '',
            fontUrl: '',
            cues: [],
            hookFrames: 155,
            gameplayFrames: 383,
          } as Record<string, unknown>
        }
        calculateMetadata={({ props }) => ({
          durationInFrames: (props.hookFrames as number) + (props.gameplayFrames as number),
        })}
      />
      {/* T1 ad template (gen-clip overlay + gameplay underlay + endcard);
          props from templates/render-template.ts. Duration = narration length. */}
      <Composition
        id="TemplateAssemble"
        component={TemplateAssemble as unknown as React.FC<Record<string, unknown>>}
        durationInFrames={300}
        fps={30}
        width={1080}
        height={1920}
        defaultProps={
          {
            gameplaySrc: '',
            gameplayStartFrame: 0,
            genClipSrc: '',
            genClipFrames: 0,
            endcardSrc: '',
            endcardFrames: 1,
            audioSrc: '',
            fontUrl: '',
            cues: [],
            totalFrames: 300,
          } as Record<string, unknown>
        }
        calculateMetadata={({ props }) => ({
          durationInFrames: props.totalFrames as number,
        })}
      />
    </>
  );
};
