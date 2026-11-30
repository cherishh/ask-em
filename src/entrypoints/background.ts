import type { BackgroundRequestMessage, ClaimedTab } from '../runtime/protocol';
import { updateSessionState } from '../runtime/storage';
import { startupSweepAttachments, sweepAttachmentsByOwnerTab } from '../runtime/attachment-store';
import { removeClaimedTabsForTabId } from '../background/claimed-tabs';
import { reconcilePendingGroupGc, scheduleGroupGcIfEmpty } from '../background/gc';
import { logDebug } from '../background/debug';
import { handleAttachmentMessage } from '../background/attachment-messages';
import { handlePresenceMessage } from '../background/presence';
import {
  deliverPromptToWorkspaceTargets,
  handleUserSubmit,
} from '../background/delivery';
import { handleSwitchProviderTab } from '../background/provider-switch';
import {
  buildWorkspaceSummary,
  canStartNewSet,
  handleGetDebugLogs,
  handleGetStatus,
  handleGetWorkspaceContext,
} from '../background/status';
import {
  handleClearDebugLogs,
  handleDebugLog,
  handleSetCloseTabsOnDeleteSet,
  handleClearPersistentStorage,
  handleSetAutoSyncNewChatsEnabled,
  handleSetDebugLoggingEnabled,
  handleSetDefaultEnabledProviders,
  handleSetDefaultFanOutProviders,
  handleSetGlobalSyncEnabled,
  handleSetPauseAfterFirstFanOutEnabled,
  handleSetPopupProviderOrder,
  handleSetShowDiagnostics,
  handleResetIndicatorPositions,
  handleSetShortcuts,
  handleSetWorkspaceProviderEnabled,
  handleSetWorkspaceProvidersEnabled,
  handleWorkspaceClear,
} from '../background/settings';
import {
  detachClaimedTabForForeignSession,
  detachClaimedTabForNewChat,
  detachClaimedTabForUnresolvedExistingSession,
  reconcileClaimedTabContext,
  transferClaimedTabToWorkspace,
} from '../background/presence-reconciliation';
import { refreshPendingState } from '../background/state';

export {
  buildWorkspaceSummary,
  canStartNewSet,
  deliverPromptToWorkspaceTargets,
  detachClaimedTabForForeignSession,
  detachClaimedTabForNewChat,
  detachClaimedTabForUnresolvedExistingSession,
  reconcileClaimedTabContext,
  handleGetDebugLogs,
  handleGetStatus,
  handleGetWorkspaceContext,
  handleSetCloseTabsOnDeleteSet,
  handleClearPersistentStorage,
  handleSetAutoSyncNewChatsEnabled,
  handleSetDebugLoggingEnabled,
  handleSetDefaultEnabledProviders,
  handleSetDefaultFanOutProviders,
  handleSetGlobalSyncEnabled,
  handleSetPauseAfterFirstFanOutEnabled,
  handleSetPopupProviderOrder,
  handleSetShowDiagnostics,
  handleResetIndicatorPositions,
  handleSetShortcuts,
  handleSetWorkspaceProviderEnabled,
  handleSetWorkspaceProvidersEnabled,
  handleSwitchProviderTab,
  handleUserSubmit,
  handleWorkspaceClear,
  refreshPendingState,
  transferClaimedTabToWorkspace,
};

export async function handleTabRemoved(tabId: number) {
  try {
    const sweptAttachments = await sweepAttachmentsByOwnerTab(tabId);
    if (sweptAttachments > 0) {
      await logDebug({
        level: 'info',
        scope: 'background',
        message: 'Swept attachments for closed tab',
        detail: `tab=${tabId}; removed=${sweptAttachments}`,
      });
    }
  } catch (error) {
    console.warn('ask-em: failed to sweep attachment store for closed tab', error);
  }

  let removedClaimedTabs: ClaimedTab[] = [];
  await updateSessionState((current) => {
    const result = removeClaimedTabsForTabId(current, tabId);
    if (result.removedClaimedTabs.length === 0) {
      return current;
    }

    removedClaimedTabs = result.removedClaimedTabs;
    return result.sessionState;
  });

  if (removedClaimedTabs.length === 0) {
    return;
  }

  const affectedWorkspaceIds = new Set<string>();
  for (const claimedTab of removedClaimedTabs) {
    affectedWorkspaceIds.add(claimedTab.workspaceId);
    await logDebug({
      level: 'info',
      scope: 'background',
      workspaceId: claimedTab.workspaceId,
      provider: claimedTab.provider,
      message: 'Observed provider tab close',
    });
  }

  for (const workspaceId of affectedWorkspaceIds) {
    await scheduleGroupGcIfEmpty(workspaceId);
  }
}

export default defineBackground(() => {
  void reconcilePendingGroupGc().catch((error) => {
    console.warn('ask-em: failed to reconcile pending group GC on startup', error);
  });

  void startupSweepAttachments()
    .then(({ expired, orphaned }) => {
      if (expired + orphaned === 0) {
        return;
      }

      void logDebug({
        level: 'info',
        scope: 'background',
        message: 'Swept attachment store on startup',
        detail: `expired=${expired}; orphaned=${orphaned}`,
      }).catch((error) => {
        console.warn('ask-em: failed to append attachment startup sweep log', error);
      });
    })
    .catch((error) => {
      console.warn('ask-em: failed to sweep attachment store on startup', error);
    });

  chrome.tabs.onRemoved.addListener((tabId) => {
    void handleTabRemoved(tabId);
  });

  chrome.runtime.onMessage.addListener((message: BackgroundRequestMessage, sender, sendResponse) => {
    if (!message || typeof message !== 'object' || typeof message.type !== 'string') {
      return false;
    }

    void (async () => {
      try {
        switch (message.type) {
          case 'HELLO':
          case 'HEARTBEAT':
            sendResponse(await handlePresenceMessage(message, sender));
            return;
          case 'USER_SUBMIT':
            sendResponse(await handleUserSubmit(message, sender));
            return;
          case 'ATTACHMENT_CREATE':
          case 'ATTACHMENT_APPEND_CHUNK':
          case 'ATTACHMENT_FINALIZE':
          case 'ATTACHMENT_READ_CHUNK':
          case 'ATTACHMENT_ABORT':
            sendResponse(await handleAttachmentMessage(message, sender));
            return;
          case 'SWITCH_PROVIDER_TAB':
            sendResponse(await handleSwitchProviderTab(message, sender));
            return;
          case 'GET_STATUS':
            sendResponse(await handleGetStatus());
            return;
          case 'GET_WORKSPACE_CONTEXT':
            sendResponse(await handleGetWorkspaceContext(message));
            return;
          case 'GET_DEBUG_LOGS':
            sendResponse(await handleGetDebugLogs());
            return;
          case 'SET_DEFAULT_ENABLED_PROVIDERS':
            sendResponse(await handleSetDefaultEnabledProviders(message));
            return;
          case 'SET_DEFAULT_FAN_OUT_PROVIDERS':
            sendResponse(await handleSetDefaultFanOutProviders(message));
            return;
          case 'SET_POPUP_PROVIDER_ORDER':
            sendResponse(await handleSetPopupProviderOrder(message));
            return;
          case 'SET_WORKSPACE_PROVIDER_ENABLED':
            sendResponse(await handleSetWorkspaceProviderEnabled(message));
            return;
          case 'SET_WORKSPACE_PROVIDERS_ENABLED':
            sendResponse(await handleSetWorkspaceProvidersEnabled(message));
            return;
          case 'SET_GLOBAL_SYNC_ENABLED':
            sendResponse(await handleSetGlobalSyncEnabled(message));
            return;
          case 'SET_AUTO_SYNC_NEW_CHATS_ENABLED':
            sendResponse(await handleSetAutoSyncNewChatsEnabled(message));
            return;
          case 'SET_PAUSE_AFTER_FIRST_FAN_OUT_ENABLED':
            sendResponse(await handleSetPauseAfterFirstFanOutEnabled(message));
            return;
          case 'SET_CLOSE_TABS_ON_DELETE_SET':
            sendResponse(await handleSetCloseTabsOnDeleteSet(message));
            return;
          case 'SET_SHORTCUTS':
            sendResponse(await handleSetShortcuts(message));
            return;
          case 'SET_DEBUG_LOGGING_ENABLED':
            sendResponse(await handleSetDebugLoggingEnabled(message));
            return;
          case 'SET_SHOW_DIAGNOSTICS':
            sendResponse(await handleSetShowDiagnostics(message));
            return;
          case 'LOG_DEBUG':
            sendResponse(await handleDebugLog(message));
            return;
          case 'CLEAR_DEBUG_LOGS':
            sendResponse(await handleClearDebugLogs());
            return;
          case 'CLEAR_PERSISTENT_STORAGE':
            sendResponse(await handleClearPersistentStorage());
            return;
          case 'RESET_INDICATOR_POSITIONS':
            sendResponse(await handleResetIndicatorPositions());
            return;
          case 'CLEAR_WORKSPACE':
          case 'CLEAR_WORKSPACE_PROVIDER':
            sendResponse(await handleWorkspaceClear(message));
            return;
          default: {
            const exhaustiveCheck: never = message;
            const unknownType = (exhaustiveCheck as { type?: string })?.type ?? 'unknown';
            sendResponse({ ok: false, reason: `Unhandled message type: ${unknownType}` });
          }
        }
      } catch (error) {
        console.warn('ask-em: unhandled background message error', message.type, error);
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })();

    return true;
  });
});
