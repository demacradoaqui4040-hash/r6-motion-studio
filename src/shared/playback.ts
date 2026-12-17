export interface PlaybackStepResult {
  frame: number;
  reachedEnd: boolean;
}

/**
 * Resolves which frame playback should start from when pressing Play.
 * - Forward playback starting at (or past) `durationFrames` auto-rewinds to `0`.
 * - Reverse playback starting at `0` auto-rewinds to `durationFrames`.
 * - Returns `null` when the clip has zero duration (`durationFrames <= 0`).
 */
export function resolvePlayStartFrame(
  currentFrame: number,
  durationFrames: number,
  playbackSpeed: number
): number | null {
  if (!Number.isFinite(durationFrames) || durationFrames <= 0) return null;
  const max = Math.round(durationFrames);
  const clamped = Math.max(0, Math.min(max, Math.round(currentFrame)));

  if (playbackSpeed >= 0) {
    return clamped >= max ? 0 : clamped;
  }
  return clamped <= 0 ? max : clamped;
}

/**
 * Advances the playhead by `steps` frames with circular loop wrapping (`0..durationFrames-1`,
 * avoiding duplicate `f[dur]`/`f0` stutter) or exact end/start clamping when looping is disabled.
 */
export function advancePlaybackFrame(
  currentFrame: number,
  steps: number,
  durationFrames: number,
  loop: boolean
): PlaybackStepResult {
  if (!Number.isFinite(durationFrames) || durationFrames <= 0) {
    return { frame: 0, reachedEnd: true };
  }
  const max = Math.round(durationFrames);
  const rawNext = currentFrame + steps;

  if (loop) {
    const span = Math.max(1, max);
    const wrapped = ((rawNext % span) + span) % span;
    return { frame: wrapped, reachedEnd: false };
  }

  if (steps > 0 && rawNext >= max) {
    return { frame: max, reachedEnd: true };
  }
  if (steps < 0 && rawNext <= 0) {
    return { frame: 0, reachedEnd: true };
  }
  return { frame: Math.max(0, Math.min(max, rawNext)), reachedEnd: false };
}
