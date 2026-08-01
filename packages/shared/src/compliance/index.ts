/**
 * GCO ad-brief compliance lint (deterministic, zero external calls — NOT a
 * provider seam). Rules come from the GCO factbase (platform ad policies):
 * banned/misleading phrases, per-platform balance limits, the "no money in the
 * first 3 seconds" rule, whitelisted UI templates per platform, and a VO-length
 * sanity estimate. Everything is config-driven so the ruleset can be tuned
 * without touching the checks. Errors block production (brief → lint_failed);
 * warnings are informational.
 */

export const AD_PLATFORMS = ['applovin', 'google'] as const;
export type AdPlatform = (typeof AD_PLATFORMS)[number];

export const UI_TEMPLATE_KINDS = ['none', 'balance', 'paypal'] as const;
export type UiTemplateKind = (typeof UI_TEMPLATE_KINDS)[number];

export const AVATAR_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type AvatarStatus = (typeof AVATAR_STATUSES)[number];

export const AD_BRIEF_STATUSES = [
  'draft',
  'lint_failed',
  'ready',
  'in_production',
  'done',
] as const;
export type AdBriefStatus = (typeof AD_BRIEF_STATUSES)[number];

/** One VO-table row from the brief (the narrated beat + its overlay choice). */
export interface AdBeat {
  idx: number;
  timeFrom: number;
  timeTo: number;
  voLine: string;
  avatarAction: string;
  uiTemplate: UiTemplateKind;
}

/** The brief fields the lint needs (storage-agnostic). */
export interface AdBriefLintInput {
  platform: AdPlatform;
  balanceCents: number;
  lengthSeconds: number;
  musicRef?: string | null;
  beats: AdBeat[];
}

export interface LintViolation {
  rule: string;
  severity: 'error' | 'warning';
  beatIdx?: number;
  message: string;
}

export interface LintConfig {
  bannedPhrases: readonly string[];
  balanceLimits: Record<AdPlatform, { minCents: number; maxCents: number }>;
  firstSecondsNoMoney: number;
  moneyPattern: RegExp;
  platformUiTemplates: Record<AdPlatform, readonly UiTemplateKind[]>;
  wordsPerSecond: number;
  endCardSeconds: number;
  minVoFillRatio: number;
}

export const DEFAULT_LINT_CONFIG: LintConfig = {
  // Factbase §5: misleading/gambling/shaming vocabulary. 'addict' is a
  // substring root (catches addicting/addiction/addictive).
  bannedPhrases: [
    'easy money',
    'get rich',
    'real cash',
    "i'm broke",
    'im broke',
    'addict',
    'need extra cash',
    "can't afford",
    'cant afford',
    'guaranteed',
  ],
  // Factbase §5: Applovin up to $50; Google UAC strictly $3–$10.
  balanceLimits: {
    applovin: { minCents: 0, maxCents: 5000 },
    google: { minCents: 300, maxCents: 1000 },
  },
  firstSecondsNoMoney: 3,
  moneyPattern: /(\$|€|£|\bcash\b|\bmoney\b|\bbalance\b|\bpaid\b|\bpaypal\b)/i,
  // Both platforms currently allow the same whitelisted kinds (balance + PayPal
  // UI); kept per-platform so a future kind can be restricted without code changes.
  platformUiTemplates: {
    applovin: UI_TEMPLATE_KINDS,
    google: ['none', 'balance', 'paypal'],
  },
  wordsPerSecond: 2.5,
  endCardSeconds: 4,
  minVoFillRatio: 0.5,
};

/** "I'll make $40 in 20 minutes" — amount bound to a time promise (misleading). */
const AMOUNT_TIME_PATTERNS = [
  /\$\s?\d[\d.,]*[^.!?\n]*\b(?:in|within|after)\s+\d+\s*(?:minutes?|hours?|days?|weeks?)\b/i,
  /\b(?:in|within|after)\s+\d+\s*(?:minutes?|hours?|days?|weeks?)\b[^.!?\n]*\$\s?\d/i,
];

/** "$24 yesterday, $18 the day before" — comparing amounts (overpromising). */
const AMOUNT_PATTERN = /\$\s?\d+(?:[.,]\d+)?/g;

export function lintAdBrief(
  input: AdBriefLintInput,
  config: LintConfig = DEFAULT_LINT_CONFIG,
): LintViolation[] {
  const violations: LintViolation[] = [];
  const { platform, balanceCents, lengthSeconds, musicRef, beats } = input;

  const limits = config.balanceLimits[platform];
  if (balanceCents < limits.minCents || balanceCents > limits.maxCents) {
    violations.push({
      rule: 'balance_limit',
      severity: 'error',
      message: `Balance $${(balanceCents / 100).toFixed(2)} is outside the ${platform} limit ($${(limits.minCents / 100).toFixed(2)}–$${(limits.maxCents / 100).toFixed(2)})`,
    });
  }

  let totalWords = 0;
  for (const beat of beats) {
    const line = beat.voLine;
    const lower = line.toLowerCase();
    totalWords += line.trim().split(/\s+/).filter(Boolean).length;

    if (beat.timeFrom >= beat.timeTo) {
      violations.push({
        rule: 'beat_timing',
        severity: 'error',
        beatIdx: beat.idx,
        message: `Beat ${beat.idx}: timeFrom (${beat.timeFrom}) must be < timeTo (${beat.timeTo})`,
      });
    }

    for (const phrase of config.bannedPhrases) {
      if (lower.includes(phrase)) {
        violations.push({
          rule: 'banned_phrase',
          severity: 'error',
          beatIdx: beat.idx,
          message: `Beat ${beat.idx}: banned phrase "${phrase}"`,
        });
      }
    }

    for (const re of AMOUNT_TIME_PATTERNS) {
      if (re.test(line)) {
        violations.push({
          rule: 'overpromise_amount_time',
          severity: 'error',
          beatIdx: beat.idx,
          message: `Beat ${beat.idx}: an earning amount tied to a time promise (misleading)`,
        });
        break;
      }
    }

    const amounts = line.match(AMOUNT_PATTERN);
    if (amounts && amounts.length >= 2) {
      violations.push({
        rule: 'amount_comparison',
        severity: 'error',
        beatIdx: beat.idx,
        message: `Beat ${beat.idx}: compares ${amounts.length} amounts (overpromising)`,
      });
    }

    if (beat.timeFrom < config.firstSecondsNoMoney && config.moneyPattern.test(line)) {
      violations.push({
        rule: 'first_seconds_money',
        severity: 'error',
        beatIdx: beat.idx,
        message: `Beat ${beat.idx}: no money/balance mentions in the first ${config.firstSecondsNoMoney}s`,
      });
    }

    if (!config.platformUiTemplates[platform].includes(beat.uiTemplate)) {
      violations.push({
        rule: 'ui_template_platform',
        severity: 'error',
        beatIdx: beat.idx,
        message: `Beat ${beat.idx}: uiTemplate '${beat.uiTemplate}' is not allowed on ${platform}`,
      });
    }
  }

  const available = lengthSeconds - config.endCardSeconds;
  const estimated = totalWords / config.wordsPerSecond;
  if (estimated > available) {
    violations.push({
      rule: 'vo_length',
      severity: 'error',
      message: `VO is ~${estimated.toFixed(0)}s but only ~${available}s is available (${lengthSeconds}s minus the ${config.endCardSeconds}s end card)`,
    });
  } else if (estimated < available * config.minVoFillRatio) {
    violations.push({
      rule: 'vo_length',
      severity: 'warning',
      message: `VO is ~${estimated.toFixed(0)}s of ~${available}s available — the video will feel empty`,
    });
  }

  if (!musicRef) {
    violations.push({
      rule: 'music_missing',
      severity: 'warning',
      message: 'No background music track set',
    });
  }

  return violations;
}

/** True when at least one violation is blocking (severity 'error'). */
export function hasLintErrors(violations: LintViolation[]): boolean {
  return violations.some((v) => v.severity === 'error');
}
