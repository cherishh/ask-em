export type SubmitSuppressionState = {
  suppressSubmissionsUntil: number;
};

export function isSubmissionSuppressed(
  state: SubmitSuppressionState,
  now = Date.now(),
): boolean {
  return now < state.suppressSubmissionsUntil;
}

export function suppressObservedSubmissions(
  state: SubmitSuppressionState,
  durationMs: number,
  now = Date.now(),
) {
  state.suppressSubmissionsUntil = Math.max(state.suppressSubmissionsUntil, now + durationMs);
}

export function setSubmissionSuppressionGrace(
  state: SubmitSuppressionState,
  graceMs: number,
  now = Date.now(),
) {
  if (state.suppressSubmissionsUntil <= now) {
    return;
  }

  state.suppressSubmissionsUntil = Math.min(state.suppressSubmissionsUntil, now + graceMs);
}
