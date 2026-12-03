/**
 * The rule the whole app exists for, kept pure so it can be tested on its own:
 *
 *   - A confident SOS held for `hold` consecutive frames raises the alarm.
 *   - Once raised, nothing lowers it but a confident thumbs up held for
 *     `hold` consecutive frames. More SOS frames change nothing.
 *   - Any frame that is not the gesture being counted, or that falls below the
 *     confidence threshold, breaks that gesture's streak.
 */

export type Frame = { label: string; confidence: number };

export type RuleConfig = {
  sosLabel: string;
  thumbLabel: string;
  /** Minimum top-class probability for a frame to count at all. */
  threshold: number;
  /** Consecutive qualifying frames needed to act. */
  hold: number;
};

export type AlarmState = {
  alarming: boolean;
  sosStreak: number;
  thumbStreak: number;
};

/** `raise` = buzzer on, `clear` = buzzer off, `null` = nothing changed. */
export type AlarmEvent = "raise" | "clear" | null;

export const initialAlarmState: AlarmState = {
  alarming: false,
  sosStreak: 0,
  thumbStreak: 0,
};

export function step(
  state: AlarmState,
  frame: Frame,
  config: RuleConfig,
): { state: AlarmState; event: AlarmEvent } {
  const confident = frame.confidence >= config.threshold;
  const isSos = confident && frame.label === config.sosLabel;
  const isThumb = confident && frame.label === config.thumbLabel;

  const sosStreak = isSos ? state.sosStreak + 1 : 0;
  const thumbStreak = isThumb ? state.thumbStreak + 1 : 0;

  if (!state.alarming && sosStreak >= config.hold) {
    return {
      state: { alarming: true, sosStreak: 0, thumbStreak: 0 },
      event: "raise",
    };
  }

  if (state.alarming && thumbStreak >= config.hold) {
    return {
      state: { alarming: false, sosStreak: 0, thumbStreak: 0 },
      event: "clear",
    };
  }

  return { state: { alarming: state.alarming, sosStreak, thumbStreak }, event: null };
}
