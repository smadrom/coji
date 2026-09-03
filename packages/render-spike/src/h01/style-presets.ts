/** Caption style presets pool (Bogdan 2026-09-01): presets are reusable across
 *  iterations; a specific video gets ONE preset by verdict, the rest stay in
 *  the pool for other regenerations. S01 approved for H01V01. */
import type { CaptionStyleConfig } from './H01Captions.tsx';

export interface StylePreset {
  id: string;
  seed: number;
  style: CaptionStyleConfig;
  hypothesis: string;
  verdict?: string;
}

/** undefined style = approved v18 default (Arial Black 100 italic, yellow
 *  #FFE400, bottom 320, blurred 6-layer shadow). */
export const PRESETS: StylePreset[] = [
  {
    id: 'S01',
    seed: 101,
    style: {
      fontFamily: "'Montserrat', sans-serif",
      fontSize: 92,
      bottom: 340,
      highlightColor: '#22C55E',
      italic: true,
    },
    hypothesis:
      'Выбрала зелёный акцент и Montserrat: креатив про выплаты — зелёный читается ' +
      'как «деньги/подтверждено», геометрический гротеск выглядит финтехно и чище ' +
      'на маленьком экране, чем комиксный Arial Black.',
    verdict: 'APPROVED for H01V01 (Bogdan 2026-09-01 ~21:00)',
  },
  {
    id: 'S02',
    seed: 202,
    style: {
      fontFamily: 'Georgia, serif',
      fontSize: 96,
      bottom: 300,
      highlightColor: '#60A5FA',
      italic: true,
    },
    hypothesis:
      'Выбрала засечки и синий акцент: засечки добавляют «серьёзности» денежному ' +
      'офферу, синий — доверие/банкинг; в ленте мемных гротесков такой титр может ' +
      'выделиться именно «немемностью».',
    verdict: 'OK, reserved for other iterations (Bogdan 2026-09-01)',
  },
  {
    id: 'S03',
    seed: 303,
    style: {
      fontFamily: "Impact, 'Arial Black', sans-serif",
      fontSize: 108,
      bottom: 360,
      highlightColor: '#8B5CF6',
      italic: false,
    },
    hypothesis:
      'Карточка H01V03 требует «Meme uppercase»: белый капс с жирной чёрной ' +
      'обводкой/тенью — эталонный мемный вид TikTok, максимальный контраст на ' +
      'пёстром геймплее. Impact — самый «нативный» мемный шрифт платформы, ' +
      'прямой (без курсива) и узкий, поэтому крупный кегль не вылезает за ' +
      'края. Хайлайт #8B5CF6 (фиолетовый) вместо красного: геймплей V03 ' +
      '(Scratch/PingPong) построен на пурпурно-синей палитре, акцент ' +
      'связывается с картинкой, а не кричит поверх неё; срочность тут не ' +
      'нужна — тон варианта «любопытное удивление», а не тревога.',
    verdict: 'TEST for H01V03-VOICETEST-20260903 (per-variant caption styles, Bogdan 2026-09-03)',
  },
];

export function presetById(id: string): StylePreset | undefined {
  return PRESETS.find((p) => p.id === id);
}
