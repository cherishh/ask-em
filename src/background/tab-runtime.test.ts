import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pingContentTab, waitForContentStatus, waitForTabLoad } from './tab-runtime';

describe('tab-runtime', () => {
  let onUpdatedListeners: Array<(tabId: number, changeInfo: { status?: string }) => void>;
  let onRemovedListeners: Array<(tabId: number) => void>;

  beforeEach(() => {
    vi.useFakeTimers();
    onUpdatedListeners = [];
    onRemovedListeners = [];

    vi.stubGlobal('chrome', {
      tabs: {
        get: vi.fn(),
        sendMessage: vi.fn(),
        onUpdated: {
          addListener: vi.fn((listener) => {
            onUpdatedListeners.push(listener);
          }),
          removeListener: vi.fn((listener) => {
            onUpdatedListeners = onUpdatedListeners.filter((item) => item !== listener);
          }),
        },
        onRemoved: {
          addListener: vi.fn((listener) => {
            onRemovedListeners.push(listener);
          }),
          removeListener: vi.fn((listener) => {
            onRemovedListeners = onRemovedListeners.filter((item) => item !== listener);
          }),
        },
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('returns null from pingContentTab when response is not a valid PING_RESPONSE', async () => {
    vi.mocked(chrome.tabs.sendMessage)
      .mockResolvedValueOnce({ ok: false } as never)
      .mockResolvedValueOnce(undefined as never)
      .mockResolvedValueOnce({
        type: 'PING_RESPONSE',
        provider: 'claude',
        currentUrl: 'https://claude.ai/chat/c-1',
        sessionId: 'c-1',
        pageState: 'ready',
        pageKind: 'existing-session',
      } as never);

    expect(await pingContentTab(1)).toBeNull();
    expect(await pingContentTab(1)).toBeNull();
    expect(await pingContentTab(1)).toMatchObject({
      type: 'PING_RESPONSE',
      provider: 'claude',
      pageState: 'ready',
    });
  });

  it('resolves waitForTabLoad false immediately when the tab closes while loading', async () => {
    vi.mocked(chrome.tabs.get).mockResolvedValue({ id: 7, status: 'loading' } as never);

    const promise = waitForTabLoad(7, 30_000);
    await Promise.resolve();

    expect(onUpdatedListeners).toHaveLength(1);
    expect(onRemovedListeners).toHaveLength(1);

    onRemovedListeners[0]?.(7);
    await expect(promise).resolves.toBe(false);

    expect(onUpdatedListeners).toHaveLength(0);
    expect(onRemovedListeners).toHaveLength(0);
  });

  it('resolves waitForTabLoad false immediately when chrome.tabs.get rejects for a closed tab', async () => {
    vi.mocked(chrome.tabs.get).mockRejectedValue(new Error('No tab with id: 7'));

    await expect(waitForTabLoad(7, 30_000)).resolves.toBe(false);
    expect(onUpdatedListeners).toHaveLength(0);
    expect(onRemovedListeners).toHaveLength(0);
  });

  it('catches complete transitions that fire while chrome.tabs.get is still pending', async () => {
    let resolveGet!: (tab: chrome.tabs.Tab) => void;
    vi.mocked(chrome.tabs.get).mockReturnValue(
      new Promise<chrome.tabs.Tab>((resolve) => {
        resolveGet = resolve;
      }) as never,
    );

    const promise = waitForTabLoad(7, 30_000);
    expect(onUpdatedListeners).toHaveLength(1);

    onUpdatedListeners[0]?.(7, { status: 'complete' });
    resolveGet({ id: 7, status: 'loading' } as chrome.tabs.Tab);

    await expect(promise).resolves.toBe(true);
    expect(onUpdatedListeners).toHaveLength(0);
    expect(onRemovedListeners).toHaveLength(0);
  });

  it('aborts waitForContentStatus immediately when the target tab closes', async () => {
    vi.mocked(chrome.tabs.sendMessage).mockResolvedValue({
      type: 'PING_RESPONSE',
      provider: 'gemini',
      currentUrl: 'https://gemini.google.com/app',
      sessionId: null,
      pageState: 'not-ready',
      pageKind: 'new-chat',
    } as never);

    const promise = waitForContentStatus(9, 'gemini', 40_000);
    await Promise.resolve();
    await Promise.resolve();

    expect(onRemovedListeners).toHaveLength(1);
    onRemovedListeners[0]?.(9);

    const result = await promise;
    expect(result?.pageState).toBe('not-ready');
    expect(onRemovedListeners).toHaveLength(0);
  });
});
