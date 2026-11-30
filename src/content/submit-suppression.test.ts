import { describe, expect, it } from 'vitest';
import {
  isSubmissionSuppressed,
  setSubmissionSuppressionGrace,
  suppressObservedSubmissions,
} from './submit-suppression';

describe('submit-suppression', () => {
  it('suppresses submits until the window expires without shortening an active window', () => {
    const state = { suppressSubmissionsUntil: 0 };

    suppressObservedSubmissions(state, 2_500, 1_000);
    suppressObservedSubmissions(state, 500, 1_100);
    expect(isSubmissionSuppressed(state, 1_100)).toBe(true);
    expect(isSubmissionSuppressed(state, 3_499)).toBe(true);
    expect(isSubmissionSuppressed(state, 3_500)).toBe(false);
  });

  it('shortens an active suppression window to a brief post-delivery grace period', () => {
    const state = { suppressSubmissionsUntil: 0 };

    suppressObservedSubmissions(state, 40_000, 1_000);
    setSubmissionSuppressionGrace(state, 1_500, 2_000);

    expect(isSubmissionSuppressed(state, 3_499)).toBe(true);
    expect(isSubmissionSuppressed(state, 3_500)).toBe(false);
  });
});
