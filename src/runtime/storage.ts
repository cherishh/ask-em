import {
  ALL_PROVIDERS,
  createDefaultEnabledProviders,
  DEFAULT_POPUP_PROVIDER_ORDER,
  DEFAULT_SHOW_DIAGNOSTICS,
  DEFAULT_SHORTCUTS,
  normalizePopupProviderOrder,
  type DebugLogEntry,
  STORAGE_KEYS,
  type ClaimedTab,
  type LocalState,
  type Provider,
  type SessionState,
} from './protocol';
import { toClaimedTabKey } from './protocol';
import { appendDebugLogForStorage, trimDebugLogsForStorage } from './debug-log-retention';
import { rebuildWorkspaceIndex } from './workspace';

export function createDefaultLocalState(): LocalState {
  return {
    globalSyncEnabled: true,
    autoSyncNewChatsEnabled: true,
    pauseAfterFirstFanOutEnabled: false,
    debugLoggingEnabled: true,
    showDiagnostics: DEFAULT_SHOW_DIAGNOSTICS,
    closeTabsOnDeleteSet: false,
    defaultEnabledProviders: createDefaultEnabledProviders(),
    defaultFanOutProviders: null,
    popupProviderOrder: [...DEFAULT_POPUP_PROVIDER_ORDER],
    shortcuts: { ...DEFAULT_SHORTCUTS },
    workspaces: {},
    workspaceIndex: {},
    debugLogs: [],
  };
}

export function createDefaultSessionState(): SessionState {
  return {
    claimedTabs: {},
  };
}

export const DEFAULT_LOCAL_STATE: LocalState = createDefaultLocalState();

export const DEFAULT_SESSION_STATE: SessionState = createDefaultSessionState();

type StorageArea = Pick<
  chrome.storage.StorageArea,
  'get' | 'set' | 'remove'
>;

type LegacyLocalState = LocalState & {
  firstFanOutProviders?: Provider[] | null;
};

function createStorageQueue() {
  let tail = Promise.resolve();

  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      const result = tail.then(task, task);
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  };
}

const localStateQueue = createStorageQueue();
const sessionStateQueue = createStorageQueue();
const debugLogQueue = createStorageQueue();

async function readState<T>(area: StorageArea, key: string, fallback: () => T): Promise<T> {
  const result = await area.get(key);
  return (result[key] as T | undefined) ?? fallback();
}

async function writeState<T>(area: StorageArea, key: string, value: T): Promise<T> {
  await area.set({ [key]: value });
  return value;
}

function isWorkspaceIndexEqual(left: LocalState['workspaceIndex'], right: LocalState['workspaceIndex']): boolean {
  const leftEntries = Object.entries(left);
  const rightEntries = Object.entries(right);

  if (leftEntries.length !== rightEntries.length) {
    return false;
  }

  return leftEntries.every(([key, value]) => right[key] === value);
}

function isProviderOrderEqual(left: Provider[] | undefined, right: Provider[]): boolean {
  return left?.length === right.length && left.every((provider, index) => provider === right[index]);
}

function normalizeLocalState(state: LocalState): LocalState {
  let normalized = state;
  const legacyState = state as LegacyLocalState;

  if ('firstFanOutProviders' in legacyState || legacyState.defaultFanOutProviders === undefined) {
    const {
      firstFanOutProviders,
      ...stateWithoutLegacyFirstFanOut
    } = legacyState;
    normalized = {
      ...stateWithoutLegacyFirstFanOut,
      defaultFanOutProviders:
        stateWithoutLegacyFirstFanOut.defaultFanOutProviders === undefined
          ? firstFanOutProviders ?? null
          : stateWithoutLegacyFirstFanOut.defaultFanOutProviders,
    };
  }

  if (normalized.pauseAfterFirstFanOutEnabled === undefined) {
    normalized = {
      ...normalized,
      pauseAfterFirstFanOutEnabled: false,
    };
  }

  if (normalized.showDiagnostics === undefined) {
    normalized = {
      ...normalized,
      showDiagnostics: DEFAULT_SHOW_DIAGNOSTICS,
    };
  }

  if (normalized.closeTabsOnDeleteSet === undefined) {
    normalized = {
      ...normalized,
      closeTabsOnDeleteSet: false,
    };
  }

  if (normalized.shortcuts === undefined) {
    normalized = {
      ...normalized,
      shortcuts: { ...DEFAULT_SHORTCUTS },
    };
  }

  if (ALL_PROVIDERS.some((provider) => normalized.defaultEnabledProviders[provider] === undefined)) {
    normalized = {
      ...normalized,
      defaultEnabledProviders: {
        ...createDefaultEnabledProviders(),
        ...normalized.defaultEnabledProviders,
      },
    };
  }

  const popupProviderOrder = normalizePopupProviderOrder(normalized.popupProviderOrder);
  if (!isProviderOrderEqual(normalized.popupProviderOrder, popupProviderOrder)) {
    normalized = {
      ...normalized,
      popupProviderOrder,
    };
  }

  if (!Array.isArray(normalized.debugLogs) || normalized.debugLogs.length > 0) {
    normalized = {
      ...normalized,
      debugLogs: [],
    };
  }

  const workspaceIndex = rebuildWorkspaceIndex(normalized.workspaces);

  if (!isWorkspaceIndexEqual(normalized.workspaceIndex, workspaceIndex)) {
    normalized = { ...normalized, workspaceIndex };
  }

  return normalized;
}

async function migrateLegacyDebugLogs(legacyLogs: DebugLogEntry[] | undefined): Promise<void> {
  if (!Array.isArray(legacyLogs) || legacyLogs.length === 0) {
    return;
  }

  await debugLogQueue.run(async () => {
    const existing = await readState<DebugLogEntry[]>(
      chrome.storage.local,
      STORAGE_KEYS.debugLogs,
      () => [],
    );
    const merged = trimDebugLogsForStorage([...legacyLogs, ...existing]);
    await writeState(chrome.storage.local, STORAGE_KEYS.debugLogs, merged);
  });
}

export async function getLocalState(): Promise<LocalState> {
  return localStateQueue.run(async () => {
    const state = await readState(chrome.storage.local, STORAGE_KEYS.local, createDefaultLocalState);
    if (Array.isArray(state.debugLogs) && state.debugLogs.length > 0) {
      await migrateLegacyDebugLogs(state.debugLogs);
    }

    const normalized = normalizeLocalState(state);

    if (normalized !== state) {
      await writeState(chrome.storage.local, STORAGE_KEYS.local, normalized);
    }

    return normalized;
  });
}

export async function setLocalState(state: LocalState): Promise<LocalState> {
  return localStateQueue.run(async () => {
    if (Array.isArray(state.debugLogs) && state.debugLogs.length > 0) {
      await migrateLegacyDebugLogs(state.debugLogs);
    }

    return writeState(chrome.storage.local, STORAGE_KEYS.local, normalizeLocalState(state));
  });
}

export async function updateLocalState(
  updater: (state: LocalState) => LocalState | Promise<LocalState>,
): Promise<LocalState> {
  return localStateQueue.run(async () => {
    const current = await readState(chrome.storage.local, STORAGE_KEYS.local, createDefaultLocalState);
    if (Array.isArray(current.debugLogs) && current.debugLogs.length > 0) {
      await migrateLegacyDebugLogs(current.debugLogs);
    }

    const normalizedCurrent = normalizeLocalState(current);
    const next = await updater(normalizedCurrent);

    if (Array.isArray(next.debugLogs) && next.debugLogs.length > 0) {
      await migrateLegacyDebugLogs(next.debugLogs);
    }

    const normalizedNext = normalizeLocalState(next);

    if (normalizedNext === current) {
      return normalizedNext;
    }

    return writeState(chrome.storage.local, STORAGE_KEYS.local, normalizedNext);
  });
}

export async function clearLocalState(): Promise<void> {
  await localStateQueue.run(async () => {
    await chrome.storage.local.remove(STORAGE_KEYS.local);
  });
}

export async function getSessionState(): Promise<SessionState> {
  return sessionStateQueue.run(async () =>
    readState(chrome.storage.session, STORAGE_KEYS.session, createDefaultSessionState),
  );
}

export async function setSessionState(state: SessionState): Promise<SessionState> {
  return sessionStateQueue.run(async () =>
    writeState(chrome.storage.session, STORAGE_KEYS.session, state),
  );
}

export async function updateSessionState(
  updater: (state: SessionState) => SessionState | Promise<SessionState>,
): Promise<SessionState> {
  return sessionStateQueue.run(async () => {
    const current = await readState(chrome.storage.session, STORAGE_KEYS.session, createDefaultSessionState);
    const next = await updater(current);
    if (next === current) {
      return next;
    }

    return writeState(chrome.storage.session, STORAGE_KEYS.session, next);
  });
}

export async function clearSessionState(): Promise<void> {
  await sessionStateQueue.run(async () => {
    await chrome.storage.session.remove(STORAGE_KEYS.session);
  });
}

export async function getDebugLogs(): Promise<DebugLogEntry[]> {
  return debugLogQueue.run(async () => {
    const result = await chrome.storage.local.get(STORAGE_KEYS.debugLogs);
    const stored = result[STORAGE_KEYS.debugLogs] as DebugLogEntry[] | undefined;

    if (Array.isArray(stored)) {
      return stored;
    }

    const localResult = await chrome.storage.local.get(STORAGE_KEYS.local);
    const legacy = localResult[STORAGE_KEYS.local] as Partial<LocalState> | undefined;
    if (Array.isArray(legacy?.debugLogs) && legacy.debugLogs.length > 0) {
      const migrated = trimDebugLogsForStorage(legacy.debugLogs);
      await writeState(chrome.storage.local, STORAGE_KEYS.debugLogs, migrated);
      return migrated;
    }

    return [];
  });
}

export async function appendDebugLog(
  entry: Omit<DebugLogEntry, 'id' | 'timestamp'> & Partial<Pick<DebugLogEntry, 'id' | 'timestamp'>>,
): Promise<DebugLogEntry[]> {
  const localState = await getLocalState();
  if (!localState.debugLoggingEnabled) {
    return getDebugLogs();
  }

  const debugLog: DebugLogEntry = {
    id: entry.id ?? crypto.randomUUID(),
    timestamp: entry.timestamp ?? Date.now(),
    level: entry.level,
    scope: entry.scope,
    provider: entry.provider,
    workspaceId: entry.workspaceId,
    message: entry.message,
    detail: entry.detail,
  };

  return debugLogQueue.run(async () => {
    const currentLogs = await readState<DebugLogEntry[]>(
      chrome.storage.local,
      STORAGE_KEYS.debugLogs,
      () => [],
    );
    const nextLogs = appendDebugLogForStorage(currentLogs, debugLog);
    return writeState(chrome.storage.local, STORAGE_KEYS.debugLogs, nextLogs);
  });
}

export async function clearDebugLogs(): Promise<DebugLogEntry[]> {
  return debugLogQueue.run(async () =>
    writeState(chrome.storage.local, STORAGE_KEYS.debugLogs, []),
  );
}

export async function upsertClaimedTab(
  workspaceId: string,
  provider: Provider,
  claimedTab: ClaimedTab,
): Promise<SessionState> {
  return updateSessionState((state) => ({
    ...state,
    claimedTabs: {
      ...state.claimedTabs,
      [toClaimedTabKey(workspaceId, provider)]: claimedTab,
    },
  }));
}

export async function clearClaimedTab(
  workspaceId: string,
  provider: Provider,
): Promise<SessionState> {
  return updateSessionState((state) => {
    const nextClaimedTabs = { ...state.claimedTabs };
    delete nextClaimedTabs[toClaimedTabKey(workspaceId, provider)];

    return {
      ...state,
      claimedTabs: nextClaimedTabs,
    };
  });
}
