import { STORAGE_KEYS, toClaimedTabKey, type ClaimedTab } from '../runtime/protocol';
import { getSessionState, updateLocalState, updateSessionState } from '../runtime/storage';
import { clearWorkspace } from '../runtime/workspace';
import { countClaimedTabsForWorkspace, removeClaimedTabsForWorkspace } from './claimed-tabs';
import { logDebug } from './debug';
import { reconcileClaimedTabsWithBrowser } from './tab-runtime';

export type GroupGcKind = 'no-claimed-tabs' | 'empty-group';

export type PendingGcEntry = {
  workspaceId: string;
  kind: GroupGcKind;
  dueAt: number;
};

type PendingGcState = Record<string, PendingGcEntry>;

const AUTO_CLEAR_GROUP_DELAY_MS = 7_000;
const EMPTY_GROUP_DELETE_DELAY_MS = 2_000;
const ALL_GC_KINDS: readonly GroupGcKind[] = ['no-claimed-tabs', 'empty-group'];
const pendingGroupGcTimers = new Map<string, ReturnType<typeof setTimeout>>();

function createQueue() {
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

const pendingGcStorageQueue = createQueue();

function toGcKey(workspaceId: string, kind: GroupGcKind): string {
  return `${workspaceId}:${kind}`;
}

function unrefTimer(timeoutId: ReturnType<typeof setTimeout>) {
  if (typeof timeoutId === 'object' && 'unref' in timeoutId) {
    timeoutId.unref();
  }
}

function getLocalStorageArea(): chrome.storage.StorageArea | null {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return null;
  }

  return chrome.storage.local;
}

async function readPendingGcState(): Promise<PendingGcState> {
  const storageArea = getLocalStorageArea();
  if (!storageArea) {
    return {};
  }

  const result = await storageArea.get(STORAGE_KEYS.pendingGc);
  const raw = result[STORAGE_KEYS.pendingGc];
  if (!raw || typeof raw !== 'object') {
    return {};
  }

  const valid: PendingGcState = {};
  for (const [key, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (
      entry &&
      typeof entry === 'object' &&
      typeof (entry as PendingGcEntry).workspaceId === 'string' &&
      ((entry as PendingGcEntry).kind === 'no-claimed-tabs' ||
        (entry as PendingGcEntry).kind === 'empty-group') &&
      typeof (entry as PendingGcEntry).dueAt === 'number' &&
      Number.isFinite((entry as PendingGcEntry).dueAt)
    ) {
      valid[key] = entry as PendingGcEntry;
    }
  }

  return valid;
}

async function writePendingGcState(state: PendingGcState): Promise<void> {
  const storageArea = getLocalStorageArea();
  if (!storageArea) {
    return;
  }

  if (Object.keys(state).length === 0) {
    await storageArea.remove(STORAGE_KEYS.pendingGc);
    return;
  }

  await storageArea.set({ [STORAGE_KEYS.pendingGc]: state });
}

async function persistPendingGcEntry(entry: PendingGcEntry): Promise<void> {
  await pendingGcStorageQueue.run(async () => {
    const state = await readPendingGcState();
    state[toGcKey(entry.workspaceId, entry.kind)] = entry;
    await writePendingGcState(state);
  });
}

async function removePersistedPendingGcKeys(keys: string[]): Promise<void> {
  if (keys.length === 0) {
    return;
  }

  await pendingGcStorageQueue.run(async () => {
    const state = await readPendingGcState();
    let changed = false;
    for (const key of keys) {
      if (key in state) {
        delete state[key];
        changed = true;
      }
    }

    if (changed) {
      await writePendingGcState(state);
    }
  });
}

function clearTimerForKey(key: string) {
  const timeoutId = pendingGroupGcTimers.get(key);
  if (timeoutId !== undefined) {
    clearTimeout(timeoutId);
    pendingGroupGcTimers.delete(key);
  }
}

export async function cancelScheduledGroupGc(workspaceId: string, kind?: GroupGcKind) {
  const kinds = kind ? [kind] : ALL_GC_KINDS;
  const keys = kinds.map((item) => toGcKey(workspaceId, item));

  for (const key of keys) {
    clearTimerForKey(key);
  }

  await removePersistedPendingGcKeys(keys);
}

export async function cancelAllScheduledGroupGc() {
  for (const timeoutId of pendingGroupGcTimers.values()) {
    clearTimeout(timeoutId);
  }
  pendingGroupGcTimers.clear();

  await pendingGcStorageQueue.run(async () => {
    const storageArea = getLocalStorageArea();
    if (storageArea) {
      await storageArea.remove(STORAGE_KEYS.pendingGc);
    }
  });
}

async function getReconciledSessionStateForGroupGc() {
  const sessionState = await getSessionState();
  if (typeof chrome === 'undefined' || !chrome.tabs?.get) {
    return sessionState;
  }

  const reconciliation = await reconcileClaimedTabsWithBrowser(sessionState);
  if (reconciliation.removedClaimedTabs.length === 0) {
    return reconciliation.sessionState;
  }

  const actuallyRemoved: ClaimedTab[] = [];
  const nextSessionState = await updateSessionState((current) => {
    const nextClaimedTabs = { ...current.claimedTabs };
    let changed = false;

    for (const removed of reconciliation.removedClaimedTabs) {
      const key = toClaimedTabKey(removed.workspaceId, removed.provider);
      const existing = nextClaimedTabs[key];
      if (existing && existing.tabId === removed.tabId) {
        delete nextClaimedTabs[key];
        actuallyRemoved.push(existing);
        changed = true;
      }
    }

    return changed ? { ...current, claimedTabs: nextClaimedTabs } : current;
  });

  for (const claimedTab of actuallyRemoved) {
    await logDebug({
      level: 'info',
      scope: 'background',
      workspaceId: claimedTab.workspaceId,
      provider: claimedTab.provider,
      message: 'Reconciled missing claimed tab before group cleanup',
    });
  }

  return nextSessionState;
}

export async function clearGroupIfNoClaimedTabs(workspaceId: string): Promise<boolean> {
  await cancelScheduledGroupGc(workspaceId, 'no-claimed-tabs');

  const latestSessionState = await getReconciledSessionStateForGroupGc();
  if (countClaimedTabsForWorkspace(latestSessionState, workspaceId) > 0) {
    return false;
  }

  let shouldClear = false;
  await updateSessionState((current) => {
    if (countClaimedTabsForWorkspace(current, workspaceId) > 0) {
      return current;
    }

    shouldClear = true;
    return removeClaimedTabsForWorkspace(current, workspaceId);
  });

  if (!shouldClear) {
    return false;
  }

  let clearedWorkspace = false;
  await updateLocalState((current) => {
    if (!current.workspaces[workspaceId]) {
      return current;
    }

    clearedWorkspace = true;
    return clearWorkspace(current, workspaceId);
  });

  if (!clearedWorkspace) {
    return false;
  }

  await cancelScheduledGroupGc(workspaceId);
  await logDebug({
    level: 'info',
    scope: 'background',
    workspaceId,
    message: 'Auto-cleared group after all tabs closed',
  });
  return true;
}

export async function deleteEmptyGroupIfStillEmpty(workspaceId: string): Promise<boolean> {
  await cancelScheduledGroupGc(workspaceId, 'empty-group');

  let deletedWorkspace = false;
  await updateLocalState((current) => {
    const workspace = current.workspaces[workspaceId];
    if (!workspace) {
      return current;
    }

    const hasVisibleProviders =
      workspace.enabledProviders.length > 0 || Object.keys(workspace.members).length > 0;
    if (hasVisibleProviders) {
      return current;
    }

    deletedWorkspace = true;
    return clearWorkspace(current, workspaceId);
  });

  if (!deletedWorkspace) {
    return false;
  }

  await cancelScheduledGroupGc(workspaceId);
  await updateSessionState((current) => removeClaimedTabsForWorkspace(current, workspaceId));
  await logDebug({
    level: 'info',
    scope: 'background',
    workspaceId,
    message: 'Deleted empty group after provider removal',
  });
  return true;
}

function armGroupGcTimer(workspaceId: string, kind: GroupGcKind, delayMs: number) {
  const key = toGcKey(workspaceId, kind);
  clearTimerForKey(key);

  const timeoutId = setTimeout(() => {
    pendingGroupGcTimers.delete(key);
    if (kind === 'no-claimed-tabs') {
      void clearGroupIfNoClaimedTabs(workspaceId);
    } else {
      void deleteEmptyGroupIfStillEmpty(workspaceId);
    }
  }, Math.max(0, delayMs));
  unrefTimer(timeoutId);
  pendingGroupGcTimers.set(key, timeoutId);
}

export async function scheduleGroupGcIfEmpty(workspaceId: string) {
  await cancelScheduledGroupGc(workspaceId, 'no-claimed-tabs');

  const sessionState = await getReconciledSessionStateForGroupGc();
  if (countClaimedTabsForWorkspace(sessionState, workspaceId) > 0) {
    return;
  }

  const dueAt = Date.now() + AUTO_CLEAR_GROUP_DELAY_MS;
  await persistPendingGcEntry({
    workspaceId,
    kind: 'no-claimed-tabs',
    dueAt,
  });
  armGroupGcTimer(workspaceId, 'no-claimed-tabs', AUTO_CLEAR_GROUP_DELAY_MS);
}

export async function scheduleEmptyGroupDeletion(workspaceId: string) {
  await cancelScheduledGroupGc(workspaceId, 'empty-group');

  const dueAt = Date.now() + EMPTY_GROUP_DELETE_DELAY_MS;
  await persistPendingGcEntry({
    workspaceId,
    kind: 'empty-group',
    dueAt,
  });
  armGroupGcTimer(workspaceId, 'empty-group', EMPTY_GROUP_DELETE_DELAY_MS);
}

export async function reconcilePendingGroupGc(now = Date.now()): Promise<number> {
  const entries = await pendingGcStorageQueue.run(async () => Object.values(await readPendingGcState()));
  if (entries.length === 0) {
    return 0;
  }

  let executed = 0;

  for (const entry of entries) {
    const remainingMs = entry.dueAt - now;
    if (remainingMs <= 0) {
      executed += 1;
      if (entry.kind === 'no-claimed-tabs') {
        await clearGroupIfNoClaimedTabs(entry.workspaceId);
      } else {
        await deleteEmptyGroupIfStillEmpty(entry.workspaceId);
      }
      continue;
    }

    const key = toGcKey(entry.workspaceId, entry.kind);
    if (!pendingGroupGcTimers.has(key)) {
      armGroupGcTimer(entry.workspaceId, entry.kind, remainingMs);
    }
  }

  return executed;
}
