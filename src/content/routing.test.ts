import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildUserSubmitMessage, observeUrlChanges, sendRuntimeMessage } from './routing';
import type { ProviderStatus } from '../runtime/protocol';

describe('content routing', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('builds text-only submit messages with empty attachment defaults', () => {
    vi.stubGlobal('crypto', {
      randomUUID: vi.fn(() => 'submit-1'),
    });

    const status: ProviderStatus = {
      provider: 'claude',
      currentUrl: 'https://claude.ai/chat/c-1',
      sessionId: 'c-1',
      pageKind: 'existing-session',
      pageState: 'ready',
    };

    expect(buildUserSubmitMessage(status, 'hello', true)).toMatchObject({
      type: 'USER_SUBMIT',
      provider: 'claude',
      currentUrl: 'https://claude.ai/chat/c-1',
      sessionId: 'c-1',
      pageKind: 'existing-session',
      allowNewSetCreation: true,
      content: 'hello',
      attachments: [],
      submitId: 'submit-1',
    });
  });

  it('returns null and invokes onError when runtime messaging throws', async () => {
    const onError = vi.fn();

    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn().mockRejectedValue(new Error('runtime unavailable')),
      },
    });

    const result = await sendRuntimeMessage({ type: 'PING' }, { onError });

    expect(result).toBeNull();
    expect(onError).toHaveBeenCalledWith(expect.any(Error));
  });

  it('uses window.navigation currententrychange without polling when Navigation API is available', () => {
    const currentEntryListeners: Array<() => void> = [];
    const addNavigationListener = vi.fn((event: string, listener: () => void) => {
      if (event === 'currententrychange') {
        currentEntryListeners.push(listener);
      }
    });
    const removeNavigationListener = vi.fn();
    const setIntervalMock = vi.fn();
    const clearIntervalMock = vi.fn();
    const location = { href: 'https://claude.ai/new' };

    vi.stubGlobal('window', {
      location,
      navigation: {
        addEventListener: addNavigationListener,
        removeEventListener: removeNavigationListener,
      },
      setInterval: setIntervalMock,
      clearInterval: clearIntervalMock,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    const onChange = vi.fn();
    const stop = observeUrlChanges(onChange);

    expect(setIntervalMock).not.toHaveBeenCalled();
    expect(addNavigationListener).toHaveBeenCalledWith('currententrychange', expect.any(Function));

    location.href = 'https://claude.ai/chat/c-1';
    currentEntryListeners[0]?.();
    expect(onChange).toHaveBeenCalledTimes(1);

    // Same URL should not re-trigger onChange.
    currentEntryListeners[0]?.();
    expect(onChange).toHaveBeenCalledTimes(1);

    stop();
    expect(removeNavigationListener).toHaveBeenCalledWith('currententrychange', expect.any(Function));
    expect(clearIntervalMock).not.toHaveBeenCalled();
  });

  it('falls back to 1s interval polling when window.navigation is unavailable', () => {
    const intervalCallbacks: Array<() => void> = [];
    const setIntervalMock = vi.fn((callback: () => void) => {
      intervalCallbacks.push(callback);
      return 42;
    });
    const clearIntervalMock = vi.fn();
    const location = { href: 'https://chatgpt.com/' };

    vi.stubGlobal('window', {
      location,
      setInterval: setIntervalMock,
      clearInterval: clearIntervalMock,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    const onChange = vi.fn();
    const stop = observeUrlChanges(onChange);

    expect(setIntervalMock).toHaveBeenCalledWith(expect.any(Function), 1_000);

    location.href = 'https://chatgpt.com/c/g-1';
    intervalCallbacks[0]?.();
    expect(onChange).toHaveBeenCalledTimes(1);

    stop();
    expect(clearIntervalMock).toHaveBeenCalledWith(42);
  });
});
