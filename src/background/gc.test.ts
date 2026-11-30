import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_POPUP_PROVIDER_ORDER,
  DEFAULT_SHORTCUTS,
  STORAGE_KEYS,
  createDefaultEnabledProviders,
  type LocalState,
  type SessionState,
} from '../runtime/protocol';

function makeLocalState(): LocalState {
  return {
    workspaces: {},
    workspaceIndex: {},
    defaultEnabledProviders: createDefaultEnabledProviders(),
    defaultFanOutProviders: ['claude', 'chatgpt'],
    popupProviderOrder: [...DEFAULT_POPUP_PROVIDER_ORDER],
    globalSyncEnabled: true,
    autoSyncNewChatsEnabled: true,
    pauseAfterFirstFanOutEnabled: false,
    closeTabsOnDeleteSet: false,
    shortcuts: { ...DEFAULT_SHORTCUTS },
    debugLoggingEnabled: false,
    showDiagnostics: false,
    debugLogs: [],
  };
}

function makeSessionState(): SessionState {
  return {
    claimedTabs: {},
  };
}

const storageMocks = vi.hoisted(() => ({
  getLocalState: vi.fn(),
  setLocalState: vi.fn(),
  updateLocalState: vi.fn(),
  getSessionState: vi.fn(),
  setSessionState: vi.fn(),
  updateSessionState: vi.fn(),
  appendDebugLog: vi.fn(),
}));

vi.mock('../runtime/storage', () => storageMocks);

function createStorageArea() {
  const store = new Map<string, unknown>();

  return {
    store,
    area: {
      get: vi.fn(async (key: string) => ({ [key]: store.get(key) })),
      set: vi.fn(async (values: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(values)) {
          store.set(key, value);
        }
      }),
      remove: vi.fn(async (key: string) => {
        store.delete(key);
      }),
    },
  };
}

describe('background group GC persistence', () => {
  let localArea: ReturnType<typeof createStorageArea>;
  let localState: LocalState;
  let sessionState: SessionState;

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);

    localArea = createStorageArea();
    localState = makeLocalState();
    sessionState = makeSessionState();

    storageMocks.getLocalState.mockImplementation(async () => localState);
    storageMocks.setLocalState.mockImplementation(async (next: LocalState) => {
      localState = next;
      return next;
    });
    storageMocks.updateLocalState.mockImplementation(async (updater: (s: LocalState) => LocalState) => {
      localState = await updater(localState);
      return localState;
    });
    storageMocks.getSessionState.mockImplementation(async () => sessionState);
    storageMocks.setSessionState.mockImplementation(async (next: SessionState) => {
      sessionState = next;
      return next;
    });
    storageMocks.updateSessionState.mockImplementation(
      async (updater: (s: SessionState) => SessionState) => {
        sessionState = await updater(sessionState);
        return sessionState;
      },
    );
    storageMocks.appendDebugLog.mockResolvedValue([]);

    vi.stubGlobal('chrome', {
      storage: {
        local: localArea.area,
      },
      tabs: {
        get: vi.fn().mockRejectedValue(new Error('No tab')),
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('persists GC deadlines and executes overdue entries after a service worker restart', async () => {
    localState.workspaces.w1 = {
      id: 'w1',
      members: {
        claude: { provider: 'claude', sessionId: 'c-1', url: 'https://claude.ai/chat/c-1' },
      },
      enabledProviders: ['claude'],
      createdAt: 1,
      updatedAt: 1,
    };

    const gcBeforeRestart = await import('./gc');
    await gcBeforeRestart.scheduleGroupGcIfEmpty('w1');

    expect(localArea.store.has(STORAGE_KEYS.pendingGc)).toBe(true);

    // Simulate SW termination by resetting modules so in-memory timers are lost.
    vi.resetModules();
    const gcAfterRestart = await import('./gc');

    // Reconcile after the 7s deadline has elapsed.
    const executed = await gcAfterRestart.reconcilePendingGroupGc(1_000_000 + 8_000);

    expect(executed).toBe(1);
    expect(localState.workspaces.w1).toBeUndefined();
    expect(localArea.store.has(STORAGE_KEYS.pendingGc)).toBe(false);
  });

  it('re-arms unexpired persisted timers after a service worker restart', async () => {
    localState.workspaces.w1 = {
      id: 'w1',
      members: {},
      enabledProviders: [],
      createdAt: 1,
      updatedAt: 1,
    };

    const gcBeforeRestart = await import('./gc');
    await gcBeforeRestart.scheduleEmptyGroupDeletion('w1');

    vi.resetModules();
    const gcAfterRestart = await import('./gc');

    const executed = await gcAfterRestart.reconcilePendingGroupGc(1_000_000 + 500);
    expect(executed).toBe(0);
    expect(localState.workspaces.w1).toBeDefined();

    await vi.advanceTimersByTimeAsync(1_600);
    expect(localState.workspaces.w1).toBeUndefined();
  });

  it('keeps no-claimed-tabs and empty-group GC schedules independent', async () => {
    localState.workspaces.w1 = {
      id: 'w1',
      members: {},
      enabledProviders: [],
      createdAt: 1,
      updatedAt: 1,
    };

    const gc = await import('./gc');
    await gc.scheduleEmptyGroupDeletion('w1');
    await gc.scheduleGroupGcIfEmpty('w1');

    const stored = localArea.store.get(STORAGE_KEYS.pendingGc) as Record<string, unknown>;
    expect(Object.keys(stored).sort()).toEqual(['w1:empty-group', 'w1:no-claimed-tabs']);

    // Empty-group deletion (2s) must still fire even though no-claimed-tabs (7s) was scheduled after it.
    await vi.advanceTimersByTimeAsync(2_100);
    expect(localState.workspaces.w1).toBeUndefined();
    expect(localArea.store.has(STORAGE_KEYS.pendingGc)).toBe(false);
  });

  it('clears persisted deadlines on cancelAllScheduledGroupGc', async () => {
    const gc = await import('./gc');
    await gc.scheduleEmptyGroupDeletion('w1');
    expect(localArea.store.has(STORAGE_KEYS.pendingGc)).toBe(true);

    await gc.cancelAllScheduledGroupGc();
    expect(localArea.store.has(STORAGE_KEYS.pendingGc)).toBe(false);
  });
});
