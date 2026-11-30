import { describe, expect, it } from 'vitest';
import { makeLocalState, makeWorkspace } from '../test/builders';
import { applyDeliveryResultsToWorkspaceIssues, classifyDeliveryIssue } from './delivery-issues';

describe('classifyDeliveryIssue', () => {
  it('maps login-required failures to needs-login', () => {
    expect(
      classifyDeliveryIssue({
        provider: 'chatgpt',
        ok: false,
        reason: 'chatgpt login required',
      }),
    ).toBe('needs-login');
  });

  it('maps explicit error pages to error-page', () => {
    expect(
      classifyDeliveryIssue({
        provider: 'claude',
        ok: false,
        reason: 'claude error page',
      }),
    ).toBe('error-page');
  });

  it('keeps not-ready and blocked failures as loading', () => {
    expect(
      classifyDeliveryIssue({
        provider: 'gemini',
        ok: false,
        reason: 'gemini not ready',
      }),
    ).toBe('loading');

    expect(
      classifyDeliveryIssue({
        provider: 'gemini',
        ok: false,
        reason: 'Prompt delivery blocked',
      }),
    ).toBe('loading');
  });

  it('maps providers without attachment support to unsupported-attachment', () => {
    expect(
      classifyDeliveryIssue({
        provider: 'chatgpt',
        ok: false,
        reason: 'chatgpt attachment not supported',
      }),
    ).toBe('unsupported-attachment');
  });

  it('maps attachment count failures to attachment-limit', () => {
    expect(
      classifyDeliveryIssue({
        provider: 'manus',
        ok: false,
        reason: 'manus attachment count not supported',
      }),
    ).toBe('attachment-limit');
  });

  it('maps target upload failures to upload-failed', () => {
    expect(
      classifyDeliveryIssue({
        provider: 'gemini',
        ok: false,
        reason: 'upload failed: attachment presence timeout expected=1; baseline=0; current=0',
      }),
    ).toBe('upload-failed');
  });

  it('persists upload failures as upload-failed workspace issues', () => {
    const state = makeLocalState({
      workspaces: {
        w1: makeWorkspace({
          id: 'w1',
          enabledProviders: ['claude', 'gemini'],
        }),
      },
    });

    const next = applyDeliveryResultsToWorkspaceIssues(state, 'w1', [
      {
        provider: 'gemini',
        ok: false,
        reason: 'upload failed',
      },
    ]);

    expect(next.workspaces.w1.memberIssues?.gemini).toBe('upload-failed');
  });

  it('prefers explicit structured issueCode over reason string heuristics', () => {
    expect(
      classifyDeliveryIssue({
        provider: 'grok',
        ok: false,
        issueCode: 'private-mode',
        reason: 'some custom detail',
      }),
    ).toBe('private-mode');
  });

  it('maps private chat to private-mode and keeps readiness timeout as delivery-failed', () => {
    expect(
      classifyDeliveryIssue({
        provider: 'grok',
        ok: false,
        reason: 'grok private chat',
      }),
    ).toBe('private-mode');

    expect(
      classifyDeliveryIssue({
        provider: 'grok',
        ok: false,
        reason: 'grok readiness timed out after 40s (last state: not-ready); prompt was not sent',
      }),
    ).toBe('delivery-failed');
  });
});
