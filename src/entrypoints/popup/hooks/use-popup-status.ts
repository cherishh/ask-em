import { startTransition, useCallback, useEffect, useMemo, useState } from 'react';
import {
  ALL_PROVIDERS as PROVIDERS,
  DEFAULT_ENABLED_PROVIDER_LIST,
  DEFAULT_POPUP_PROVIDER_ORDER,
  DEFAULT_SHORTCUTS,
  STORAGE_KEYS,
  normalizePopupProviderOrder,
  resolveShortcutConfig,
} from '../../../runtime/protocol';
import type {
  BackgroundRequestMessage,
  Provider,
  ShortcutBinding,
  ShortcutConfig,
  ShortcutId,
  StatusResponseMessage,
} from '../../../runtime/protocol';
import { requestStatus } from '../popup-runtime';

const POPUP_STATUS_FALLBACK_POLL_MS = 15_000;
const POPUP_STATUS_LEGACY_POLL_MS = 3_000;
const RELEVANT_STORAGE_KEYS = new Set<string>([
  STORAGE_KEYS.local,
  STORAGE_KEYS.session,
  STORAGE_KEYS.debugLogs,
]);

export function usePopupStatus() {
  const [status, setStatus] = useState<StatusResponseMessage | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [fallbackDefaultProviders, setFallbackDefaultProviders] = useState<Provider[]>(
    DEFAULT_ENABLED_PROVIDER_LIST,
  );
  const [defaultFanOutProviders, setDefaultFanOutProviders] = useState<Provider[] | null>(null);
  const [popupProviderOrder, setPopupProviderOrder] = useState<Provider[]>(
    DEFAULT_POPUP_PROVIDER_ORDER,
  );
  const [shortcuts, setShortcuts] = useState<ShortcutConfig>(DEFAULT_SHORTCUTS);
  const resolvedShortcuts = useMemo(() => resolveShortcutConfig(shortcuts), [shortcuts]);
  const defaultFanOutSelectedProviders = useMemo(
    () => defaultFanOutProviders ?? fallbackDefaultProviders,
    [defaultFanOutProviders, fallbackDefaultProviders],
  );

  const refresh = useCallback(async (options: { silent?: boolean } = {}) => {
    if (!options.silent) {
      setLoading(true);
    }

    try {
      const nextStatus = await requestStatus();
      startTransition(() => {
        if (nextStatus) {
          setStatus(nextStatus);
          setFallbackDefaultProviders(
            PROVIDERS.filter((provider) => nextStatus.defaultEnabledProviders[provider]),
          );
          setDefaultFanOutProviders(nextStatus.defaultFanOutProviders ?? null);
          setPopupProviderOrder(normalizePopupProviderOrder(nextStatus.popupProviderOrder));
          setShortcuts(resolveShortcutConfig(nextStatus.shortcuts));
        }
      });
    } finally {
      if (!options.silent) {
        startTransition(() => {
          setLoading(false);
        });
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const refreshIfVisible = useCallback(async () => {
    if (document.visibilityState === 'hidden') {
      return;
    }

    await refresh({ silent: true });
  }, [refresh]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void refresh({ silent: true });
      }
    };

    const handleStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      if (areaName !== 'local' && areaName !== 'session') {
        return;
      }

      if (Object.keys(changes).some((key) => RELEVANT_STORAGE_KEYS.has(key))) {
        void refreshIfVisible();
      }
    };

    const storageOnChanged =
      typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined;
    const hasStorageEvents = Boolean(storageOnChanged?.addListener);
    if (hasStorageEvents) {
      storageOnChanged?.addListener(handleStorageChange);
    }

    const intervalId = window.setInterval(
      () => {
        void refreshIfVisible();
      },
      hasStorageEvents ? POPUP_STATUS_FALLBACK_POLL_MS : POPUP_STATUS_LEGACY_POLL_MS,
    );

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      if (hasStorageEvents) {
        storageOnChanged?.removeListener(handleStorageChange);
      }
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [refresh, refreshIfVisible]);

  const sendRuntimeMessage = useCallback(
    async (message: BackgroundRequestMessage, options: { silentRefresh?: boolean } = {}) => {
      await chrome.runtime.sendMessage(message);
      await refresh(options.silentRefresh ? { silent: true } : undefined);
    },
    [refresh],
  );

  const runBusyAction = useCallback(
    async (key: string, action: () => Promise<void>) => {
      setBusyKey(key);
      try {
        await action();
      } finally {
        setBusyKey(null);
      }
    },
    [],
  );

  const clearWorkspace = useCallback(async (workspaceId: string) => {
    await runBusyAction(workspaceId, async () => {
      await sendRuntimeMessage({ type: 'CLEAR_WORKSPACE', workspaceId });
    });
  }, [runBusyAction, sendRuntimeMessage]);

  const clearProvider = useCallback(async (workspaceId: string, provider: Provider) => {
    await runBusyAction(`${workspaceId}:${provider}`, async () => {
      await sendRuntimeMessage({ type: 'CLEAR_WORKSPACE_PROVIDER', workspaceId, provider });
    });
  }, [runBusyAction, sendRuntimeMessage]);

  const toggleDefaultFanOutProvider = useCallback(async (provider: Provider) => {
    if (!PROVIDERS.includes(provider)) {
      return;
    }

    const currentProviders = defaultFanOutProviders ?? fallbackDefaultProviders;
    if (currentProviders.includes(provider) && currentProviders.length <= 1) {
      return;
    }

    const nextProviders = currentProviders.includes(provider)
      ? currentProviders.filter((item) => item !== provider)
      : PROVIDERS.filter((item) => currentProviders.includes(item) || item === provider);
    const normalizedNextProviders = PROVIDERS.filter((item) => nextProviders.includes(item));
    const matchesDefaults =
      normalizedNextProviders.length === fallbackDefaultProviders.length &&
      fallbackDefaultProviders.every((item) => normalizedNextProviders.includes(item));
    const overrideProviders = matchesDefaults ? null : normalizedNextProviders;

    setDefaultFanOutProviders(overrideProviders);
    await sendRuntimeMessage({
      type: 'SET_DEFAULT_FAN_OUT_PROVIDERS',
      providers: overrideProviders,
    }, { silentRefresh: true });
  }, [defaultFanOutProviders, fallbackDefaultProviders, sendRuntimeMessage]);

  const toggleGlobalSync = useCallback(async () => {
    const nextEnabled = !status?.globalSyncEnabled;
    await sendRuntimeMessage({
      type: 'SET_GLOBAL_SYNC_ENABLED',
      enabled: nextEnabled,
    }, { silentRefresh: true });
  }, [sendRuntimeMessage, status?.globalSyncEnabled]);

  const updatePopupProviderOrder = useCallback(async (providers: Provider[]) => {
    const normalized = normalizePopupProviderOrder(providers);
    setPopupProviderOrder(normalized);
    await sendRuntimeMessage({
      type: 'SET_POPUP_PROVIDER_ORDER',
      providers: normalized,
    }, { silentRefresh: true });
  }, [sendRuntimeMessage]);

  const resetPopupProviderOrder = useCallback(async () => {
    await updatePopupProviderOrder(DEFAULT_POPUP_PROVIDER_ORDER);
  }, [updatePopupProviderOrder]);

  const togglePauseAfterFirstFanOut = useCallback(async () => {
    const nextEnabled = !(status?.pauseAfterFirstFanOutEnabled ?? false);
    await sendRuntimeMessage({
      type: 'SET_PAUSE_AFTER_FIRST_FAN_OUT_ENABLED',
      enabled: nextEnabled,
    }, { silentRefresh: true });
  }, [sendRuntimeMessage, status?.pauseAfterFirstFanOutEnabled]);

  const toggleCloseTabsOnDeleteSet = useCallback(async () => {
    const nextEnabled = !status?.closeTabsOnDeleteSet;
    await sendRuntimeMessage({
      type: 'SET_CLOSE_TABS_ON_DELETE_SET',
      enabled: nextEnabled,
    }, { silentRefresh: true });
  }, [sendRuntimeMessage, status?.closeTabsOnDeleteSet]);

  const toggleShowDiagnostics = useCallback(async () => {
    const nextEnabled = !status?.showDiagnostics;
    await sendRuntimeMessage({
      type: 'SET_SHOW_DIAGNOSTICS',
      enabled: nextEnabled,
    }, { silentRefresh: true });
  }, [sendRuntimeMessage, status?.showDiagnostics]);

  const updateShortcut = useCallback(async (id: ShortcutId, binding: ShortcutBinding) => {
    const next = { ...resolvedShortcuts, [id]: binding };
    setShortcuts(next);
    await chrome.runtime.sendMessage({ type: 'SET_SHORTCUTS', shortcuts: next });
  }, [resolvedShortcuts]);

  const resetShortcuts = useCallback(async () => {
    setShortcuts(DEFAULT_SHORTCUTS);
    await chrome.runtime.sendMessage({ type: 'SET_SHORTCUTS', shortcuts: DEFAULT_SHORTCUTS });
  }, []);

  const resetIndicatorPositions = useCallback(async () => {
    await sendRuntimeMessage({ type: 'RESET_INDICATOR_POSITIONS' }, { silentRefresh: true });
  }, [sendRuntimeMessage]);

  const clearPersistentStorage = useCallback(async () => {
    await sendRuntimeMessage({ type: 'CLEAR_PERSISTENT_STORAGE' });
  }, [sendRuntimeMessage]);

  return {
    status,
    loading,
    busyKey,
    providerOptions: popupProviderOrder,
    defaultFanOutSelectedProviders,
    shortcuts,
    resolvedShortcuts,
    refresh,
    clearWorkspace,
    clearProvider,
    toggleDefaultFanOutProvider,
    toggleGlobalSync,
    updatePopupProviderOrder,
    resetPopupProviderOrder,
    togglePauseAfterFirstFanOut,
    toggleCloseTabsOnDeleteSet,
    toggleShowDiagnostics,
    updateShortcut,
    resetShortcuts,
    resetIndicatorPositions,
    clearPersistentStorage,
  };
}
