import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DebugLogEntry, LocalState, SessionState } from './protocol';

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

function createStorageArea() {
  const state = new Map<string, unknown>();

  return {
    state,
    area: {
      async get(key: string) {
        return { [key]: state.get(key) };
      },
      async set(value: Record<string, unknown>) {
        for (const [key, nextValue] of Object.entries(value)) {
          state.set(key, nextValue);
        }
      },
      async remove(key: string) {
        state.delete(key);
      },
    } as unknown as chrome.storage.StorageArea,
  };
}

describe('storage update queues', () => {
  beforeEach(() => {
    vi.resetModules();

    const local = createStorageArea();
    const session = createStorageArea();

    vi.stubGlobal('chrome', {
      storage: {
        local: local.area,
        session: session.area,
      },
    });
  });

  it('defaults diagnostics visibility from the product flag', async () => {
    const storage = await import('./storage');
    const { DEFAULT_SHOW_DIAGNOSTICS, STORAGE_KEYS } = await import('./protocol');

    expect(storage.DEFAULT_LOCAL_STATE.showDiagnostics).toBe(DEFAULT_SHOW_DIAGNOSTICS);

    const legacyLocalState: Partial<LocalState> = { ...storage.DEFAULT_LOCAL_STATE };
    delete legacyLocalState.showDiagnostics;
    await chrome.storage.local.set({ [STORAGE_KEYS.local]: legacyLocalState });

    const normalizedState = await storage.getLocalState();
    expect(normalizedState.showDiagnostics).toBe(DEFAULT_SHOW_DIAGNOSTICS);
  });

  it('adds newer providers as disabled when normalizing storage from an older extension version', async () => {
    const storage = await import('./storage');
    const { STORAGE_KEYS } = await import('./protocol');
    const legacyLocalState = {
      ...storage.DEFAULT_LOCAL_STATE,
      defaultEnabledProviders: {
        claude: true,
        chatgpt: false,
        gemini: true,
        deepseek: false,
        manus: true,
      },
    };
    await chrome.storage.local.set({ [STORAGE_KEYS.local]: legacyLocalState });

    const normalizedState = await storage.getLocalState();

    expect(normalizedState.defaultEnabledProviders).toEqual({
      claude: true,
      chatgpt: false,
      gemini: true,
      kimi: false,
      deepseek: false,
      manus: true,
      grok: false,
    });
  });

  it('adds and normalizes popup provider order for older extension state', async () => {
    const storage = await import('./storage');
    const { STORAGE_KEYS } = await import('./protocol');
    const legacyLocalState: Partial<LocalState> = { ...storage.DEFAULT_LOCAL_STATE };
    delete legacyLocalState.popupProviderOrder;
    await chrome.storage.local.set({ [STORAGE_KEYS.local]: legacyLocalState });

    const normalizedState = await storage.getLocalState();
    expect(normalizedState.popupProviderOrder).toEqual([
      'claude',
      'chatgpt',
      'gemini',
      'kimi',
      'grok',
      'deepseek',
      'manus',
    ]);
  });

  it('stores debug logs independently so concurrent local state updates do not clobber them', async () => {
    const storage = await import('./storage');
    const { STORAGE_KEYS } = await import('./protocol');
    const deferred = createDeferred<void>();

    await storage.setLocalState({
      ...storage.DEFAULT_LOCAL_STATE,
      debugLoggingEnabled: true,
      showDiagnostics: false,
    });

    const first = storage.updateLocalState(async (state) => {
      await deferred.promise;
      return {
        ...state,
        globalSyncEnabled: false,
      };
    });

    const second = storage.appendDebugLog({
      id: 'log-1',
      timestamp: 1,
      level: 'info',
      scope: 'background',
      message: 'first',
    });

    const third = storage.appendDebugLog({
      id: 'log-2',
      timestamp: 2,
      level: 'info',
      scope: 'background',
      message: 'second',
    });

    deferred.resolve();
    await Promise.all([first, second, third]);

    const finalState = await storage.getLocalState();
    const finalLogs = await storage.getDebugLogs();
    expect(finalState.globalSyncEnabled).toBe(false);
    expect(finalState.debugLogs).toEqual([]);
    expect(finalLogs.map((log) => log.id)).toEqual(['log-1', 'log-2']);
    const rawLogs = await chrome.storage.local.get(STORAGE_KEYS.debugLogs);
    expect(Array.isArray(rawLogs[STORAGE_KEYS.debugLogs])).toBe(true);
  });

  it('migrates legacy debug logs stored inside local state into the dedicated key', async () => {
    const storage = await import('./storage');
    const { STORAGE_KEYS } = await import('./protocol');
    const legacyLog: DebugLogEntry = {
      id: 'legacy-1',
      timestamp: 10,
      level: 'info',
      scope: 'background',
      message: 'from older version',
    };

    await chrome.storage.local.set({
      [STORAGE_KEYS.local]: {
        ...storage.DEFAULT_LOCAL_STATE,
        debugLogs: [legacyLog],
      },
    });

    const normalizedState = await storage.getLocalState();
    const migratedLogs = await storage.getDebugLogs();

    expect(normalizedState.debugLogs).toEqual([]);
    expect(migratedLogs.map((log) => log.id)).toEqual(['legacy-1']);
  });

  it('bounds stored debug logs by entry count and serialized size', async () => {
    const storage = await import('./storage');
    const {
      DEBUG_LOG_MAX_BYTES,
      DEBUG_LOG_MAX_ENTRIES,
      getDebugLogsByteLength,
    } = await import('./debug-log-retention');

    await storage.setLocalState({
      ...storage.DEFAULT_LOCAL_STATE,
      debugLoggingEnabled: true,
      showDiagnostics: false,
    });

    for (let index = 0; index < DEBUG_LOG_MAX_ENTRIES + 50; index += 1) {
      await storage.appendDebugLog({
        id: `log-${index}`,
        timestamp: index,
        level: 'info',
        scope: 'background',
        message: `message-${index}`,
        detail: 'x'.repeat(10_000),
      });
    }

    const finalLogs = await storage.getDebugLogs();
    expect(finalLogs.length).toBeLessThanOrEqual(DEBUG_LOG_MAX_ENTRIES);
    expect(getDebugLogsByteLength(finalLogs)).toBeLessThanOrEqual(DEBUG_LOG_MAX_BYTES);
    expect(finalLogs.at(-1)?.id).toBe(`log-${DEBUG_LOG_MAX_ENTRIES + 49}`);
    expect(finalLogs.at(-1)?.detail).toContain('...[truncated ');
  }, 20_000);

  it('serializes session state updates so concurrent claimed-tab writes are merged', async () => {
    const storage = await import('./storage');
    const deferred = createDeferred<SessionState>();

    await storage.setSessionState(storage.DEFAULT_SESSION_STATE);

    const first = storage.updateSessionState(async (state) => {
      const next = await deferred.promise;
      return {
        ...state,
        claimedTabs: {
          ...state.claimedTabs,
          ...next.claimedTabs,
        },
      };
    });

    const second = storage.upsertClaimedTab('w2', 'chatgpt', {
      provider: 'chatgpt',
      workspaceId: 'w2',
      tabId: 22,
      lastSeenAt: 22,
      pageState: 'ready',
      currentUrl: 'https://chatgpt.com/c/g-2',
      sessionId: 'g-2',
    });

    deferred.resolve({
      claimedTabs: {
        'w1:claude': {
          provider: 'claude',
          workspaceId: 'w1',
          tabId: 11,
          lastSeenAt: 11,
          pageState: 'ready',
          currentUrl: 'https://claude.ai/chat/c-1',
          sessionId: 'c-1',
        },
      },
    });

    await Promise.all([first, second]);

    const finalState = await storage.getSessionState();
    expect(Object.keys(finalState.claimedTabs).sort()).toEqual(['w1:claude', 'w2:chatgpt']);
  });
});
