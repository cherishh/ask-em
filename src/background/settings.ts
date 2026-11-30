import {
  ALL_PROVIDERS,
  createDefaultEnabledProviders,
  normalizePopupProviderOrder,
  STORAGE_KEYS,
  toClaimedTabKey,
  type ClaimedTab,
  type DefaultEnabledProviders,
  type Provider,
  type RuntimeMessage,
} from '../runtime/protocol';
import {
  clearDebugLogs,
  clearLocalState,
  clearSessionState,
  getSessionState,
  updateLocalState,
  updateSessionState,
} from '../runtime/storage';
import { clearAllAttachments } from '../runtime/attachment-store';
import {
  clearWorkspace,
  clearWorkspaceProvider,
  setWorkspaceEnabledProviders,
  setWorkspaceProviderEnabled,
} from '../runtime/workspace';
import { removeClaimedTabsForWorkspace } from './claimed-tabs';
import { logDebug } from './debug';
import {
  cancelAllScheduledGroupGc,
  cancelScheduledGroupGc,
  scheduleEmptyGroupDeletion,
} from './gc';
import {
  getClaimedTabIdsForWorkspace,
  notifyAllTabsToRefreshContext,
  notifyAllTabsToResetIndicatorPosition,
  notifyTabsToRefreshContext,
} from './tabs';

function toEnabledProviderList(defaultEnabledProviders: DefaultEnabledProviders): Provider[] {
  return ALL_PROVIDERS.filter((provider) => defaultEnabledProviders[provider]);
}

function reconcileDefaultFanOutProviders(
  selectedFanOutProviders: Provider[] | null | undefined,
  previousEnabledProviders: Provider[],
  enabledProviders: Provider[],
): Provider[] | null {
  if (!selectedFanOutProviders) {
    return null;
  }

  const previousEnabledSet = new Set(previousEnabledProviders);
  const enabledSet = new Set(enabledProviders);
  const selectedSet = new Set(selectedFanOutProviders);
  const normalized = enabledProviders.filter(
    (provider) => selectedSet.has(provider) || !previousEnabledSet.has(provider),
  );

  if (normalized.length === 0) {
    return null;
  }

  return normalized.length === enabledSet.size ? null : normalized;
}

export async function handleWorkspaceClear(
  message: Extract<RuntimeMessage, { type: 'CLEAR_WORKSPACE' | 'CLEAR_WORKSPACE_PROVIDER' }>,
) {
  if (message.type === 'CLEAR_WORKSPACE') {
    await cancelScheduledGroupGc(message.workspaceId);

    let closeTabsOnDeleteSet = false;
    let targetTabIds: number[] = [];

    await Promise.all([
      updateLocalState((current) => {
        closeTabsOnDeleteSet = current.closeTabsOnDeleteSet ?? false;
        return clearWorkspace(current, message.workspaceId);
      }),
      updateSessionState((current) => {
        targetTabIds = getClaimedTabIdsForWorkspace(current, message.workspaceId);
        return removeClaimedTabsForWorkspace(current, message.workspaceId);
      }),
    ]);

    if (closeTabsOnDeleteSet && targetTabIds.length > 0) {
      await Promise.allSettled(targetTabIds.map(async (tabId) => chrome.tabs.remove(tabId)));
    } else {
      await notifyTabsToRefreshContext(targetTabIds);
    }

    await logDebug({
      level: 'info',
      scope: 'background',
      workspaceId: message.workspaceId,
      message: 'Cleared workspace',
      detail: `${targetTabIds.length} claimed tabs ${
        closeTabsOnDeleteSet ? 'closed' : 'refreshed'
      }`,
    });

    return { ok: true };
  }

  const claimedTabKey = toClaimedTabKey(message.workspaceId, message.provider);
  let claimedTab: ClaimedTab | undefined;

  const [nextLocalState] = await Promise.all([
    updateLocalState((current) =>
      clearWorkspaceProvider(current, message.workspaceId, message.provider),
    ),
    updateSessionState((current) => {
      claimedTab = current.claimedTabs[claimedTabKey];
      if (!claimedTab) {
        return current;
      }

      const nextClaimedTabs = { ...current.claimedTabs };
      delete nextClaimedTabs[claimedTabKey];
      return {
        ...current,
        claimedTabs: nextClaimedTabs,
      };
    }),
  ]);

  if (claimedTab) {
    await notifyTabsToRefreshContext([claimedTab.tabId]);
  }
  await logDebug({
    level: 'info',
    scope: 'background',
    workspaceId: message.workspaceId,
    provider: message.provider,
    message: 'Removed provider from workspace',
    detail: claimedTab ? `refreshed tab ${claimedTab.tabId}` : 'no claimed tab',
  });

  const nextWorkspace = nextLocalState.workspaces[message.workspaceId];
  const isEmptyGroup =
    nextWorkspace &&
    nextWorkspace.enabledProviders.length === 0 &&
    Object.keys(nextWorkspace.members).length === 0;

  if (isEmptyGroup) {
    await scheduleEmptyGroupDeletion(message.workspaceId);
  }

  return { ok: true };
}

export async function handleSetDefaultEnabledProviders(
  message: Extract<RuntimeMessage, { type: 'SET_DEFAULT_ENABLED_PROVIDERS' }>,
) {
  const nextProviders = createDefaultEnabledProviders(message.providers);
  const enabledProviders = toEnabledProviderList(nextProviders);

  if (enabledProviders.length === 0) {
    return { ok: false, reason: 'At least one enabled provider is required' };
  }

  await updateLocalState((current) => {
    const previousEnabledProviders = toEnabledProviderList(current.defaultEnabledProviders);
    return {
      ...current,
      defaultEnabledProviders: nextProviders,
      defaultFanOutProviders: reconcileDefaultFanOutProviders(
        current.defaultFanOutProviders,
        previousEnabledProviders,
        enabledProviders,
      ),
    };
  });
  await logDebug({
    level: 'info',
    scope: 'background',
    message: 'Updated enabled providers',
    detail: enabledProviders.join(', '),
  });
  return { ok: true };
}

export async function handleSetDefaultFanOutProviders(
  message: Extract<RuntimeMessage, { type: 'SET_DEFAULT_FAN_OUT_PROVIDERS' }>,
) {
  const providers = message.providers
    ? ALL_PROVIDERS.filter((provider) => message.providers?.includes(provider))
    : null;

  if (message.providers && providers?.length === 0) {
    return { ok: false, reason: 'At least one default fan-out provider is required' };
  }

  await updateLocalState((current) => ({
    ...current,
    defaultFanOutProviders: providers,
  }));
  await logDebug({
    level: 'info',
    scope: 'background',
    message: providers
      ? 'Updated default fan-out providers'
      : 'Reset default fan-out providers to defaults',
    detail: providers?.join(', ') ?? 'default',
  });
  return { ok: true };
}

export async function handleSetPopupProviderOrder(
  message: Extract<RuntimeMessage, { type: 'SET_POPUP_PROVIDER_ORDER' }>,
) {
  const popupProviderOrder = normalizePopupProviderOrder(message.providers);

  await updateLocalState((current) => ({
    ...current,
    popupProviderOrder,
  }));
  await logDebug({
    level: 'info',
    scope: 'background',
    message: 'Updated popup provider order',
    detail: popupProviderOrder.join(', '),
  });
  return { ok: true };
}

export async function handleSetWorkspaceProviderEnabled(
  message: Extract<RuntimeMessage, { type: 'SET_WORKSPACE_PROVIDER_ENABLED' }>,
) {
  const [, sessionState] = await Promise.all([
    updateLocalState((current) =>
      setWorkspaceProviderEnabled(
        current,
        message.workspaceId,
        message.provider,
        message.enabled,
      ),
    ),
    getSessionState(),
  ]);
  await notifyTabsToRefreshContext(getClaimedTabIdsForWorkspace(sessionState, message.workspaceId));
  await logDebug({
    level: 'info',
    scope: 'background',
    workspaceId: message.workspaceId,
    provider: message.provider,
    message: message.enabled ? 'Provider rejoined workspace sync' : 'Provider paused for workspace sync',
  });
  return { ok: true };
}

export async function handleSetWorkspaceProvidersEnabled(
  message: Extract<RuntimeMessage, { type: 'SET_WORKSPACE_PROVIDERS_ENABLED' }>,
) {
  const providers = ALL_PROVIDERS.filter((provider) => message.providers.includes(provider));
  const providerSet = new Set(providers);
  let updated = false;

  const [, sessionState] = await Promise.all([
    updateLocalState((current) => {
      const workspace = current.workspaces[message.workspaceId];
      if (!workspace) {
        return current;
      }

      updated = true;
      const enabledProviders = message.enabled
        ? Array.from(new Set([...workspace.enabledProviders, ...providers]))
        : workspace.enabledProviders.filter((provider) => !providerSet.has(provider));

      return setWorkspaceEnabledProviders(current, message.workspaceId, enabledProviders);
    }),
    getSessionState(),
  ]);

  if (!updated) {
    return { ok: true };
  }

  await notifyTabsToRefreshContext(getClaimedTabIdsForWorkspace(sessionState, message.workspaceId));
  await logDebug({
    level: 'info',
    scope: 'background',
    workspaceId: message.workspaceId,
    message: message.enabled
      ? 'All workspace providers resumed sync'
      : 'All workspace providers paused sync',
    detail: providers.join(', '),
  });
  return { ok: true };
}

export async function handleSetShortcuts(
  message: Extract<RuntimeMessage, { type: 'SET_SHORTCUTS' }>,
) {
  await updateLocalState((current) => ({
    ...current,
    shortcuts: message.shortcuts,
  }));
  await notifyAllTabsToRefreshContext();
  return { ok: true };
}

export async function handleSetGlobalSyncEnabled(
  message: Extract<RuntimeMessage, { type: 'SET_GLOBAL_SYNC_ENABLED' }>,
) {
  await updateLocalState((current) => ({
    ...current,
    globalSyncEnabled: message.enabled,
  }));
  await notifyAllTabsToRefreshContext();
  await logDebug({
    level: 'info',
    scope: 'background',
    message: message.enabled ? 'Global sync resumed' : 'Global sync paused',
  });
  return { ok: true };
}

export async function handleSetAutoSyncNewChatsEnabled(
  message: Extract<RuntimeMessage, { type: 'SET_AUTO_SYNC_NEW_CHATS_ENABLED' }>,
) {
  await updateLocalState((current) => ({
    ...current,
    autoSyncNewChatsEnabled: message.enabled,
  }));
  await notifyAllTabsToRefreshContext();
  await logDebug({
    level: 'info',
    scope: 'background',
    message: message.enabled ? 'Auto-sync new chats enabled' : 'Auto-sync new chats disabled',
  });
  return { ok: true };
}

export async function handleSetPauseAfterFirstFanOutEnabled(
  message: Extract<RuntimeMessage, { type: 'SET_PAUSE_AFTER_FIRST_FAN_OUT_ENABLED' }>,
) {
  await updateLocalState((current) => ({
    ...current,
    pauseAfterFirstFanOutEnabled: message.enabled,
  }));
  await logDebug({
    level: 'info',
    scope: 'background',
    message: message.enabled
      ? 'Pause after first fan-out enabled'
      : 'Pause after first fan-out disabled',
  });
  return { ok: true };
}

export async function handleSetDebugLoggingEnabled(
  message: Extract<RuntimeMessage, { type: 'SET_DEBUG_LOGGING_ENABLED' }>,
) {
  await updateLocalState((current) => ({
    ...current,
    debugLoggingEnabled: message.enabled,
  }));

  if (message.enabled) {
    await logDebug({
      level: 'info',
      scope: 'background',
      message: 'Debug logging enabled',
    });
  } else {
    await clearDebugLogs();
  }

  return { ok: true };
}

export async function handleSetShowDiagnostics(
  message: Extract<RuntimeMessage, { type: 'SET_SHOW_DIAGNOSTICS' }>,
) {
  await updateLocalState((current) => ({
    ...current,
    showDiagnostics: message.enabled,
  }));
  return { ok: true };
}

export async function handleSetCloseTabsOnDeleteSet(
  message: Extract<RuntimeMessage, { type: 'SET_CLOSE_TABS_ON_DELETE_SET' }>,
) {
  await updateLocalState((current) => ({
    ...current,
    closeTabsOnDeleteSet: message.enabled,
  }));
  return { ok: true };
}

export async function handleDebugLog(
  message: Extract<RuntimeMessage, { type: 'LOG_DEBUG' }>,
) {
  await logDebug(message);
  return { ok: true };
}

export async function handleClearDebugLogs() {
  await clearDebugLogs();
  return { ok: true };
}

export async function handleResetIndicatorPositions() {
  await chrome.storage.local.remove(STORAGE_KEYS.indicatorPositions);
  await notifyAllTabsToResetIndicatorPosition();
  return { ok: true };
}

export async function handleClearPersistentStorage() {
  await cancelAllScheduledGroupGc();

  await Promise.all([
    clearLocalState(),
    clearDebugLogs(),
    clearSessionState(),
    chrome.storage.local.remove(STORAGE_KEYS.indicatorPositions),
    clearAllAttachments(),
  ]);

  await Promise.all([
    notifyAllTabsToRefreshContext(),
    notifyAllTabsToResetIndicatorPosition(),
  ]);

  return { ok: true };
}
