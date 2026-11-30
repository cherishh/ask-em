import { toClaimedTabKey, type ClaimedTab } from '../runtime/protocol';
import { getLocalState, getSessionState, updateLocalState, updateSessionState } from '../runtime/storage';
import { cleanupPendingWorkspaces } from '../runtime/workspace';
import { reconcileClaimedTabsWithBrowser } from './tab-runtime';
import { reconcilePendingGroupGc, scheduleGroupGcIfEmpty } from './gc';
import { logDebug } from './debug';

export async function refreshPendingState() {
  await reconcilePendingGroupGc();

  const [initialLocalState, rawSessionState] = await Promise.all([
    getLocalState(),
    getSessionState(),
  ]);
  const reconciliation = await reconcileClaimedTabsWithBrowser(rawSessionState);

  let sessionState = reconciliation.sessionState;
  const actuallyRemovedClaimedTabs: ClaimedTab[] = [];

  if (reconciliation.removedClaimedTabs.length > 0) {
    sessionState = await updateSessionState((current) => {
      const nextClaimedTabs = { ...current.claimedTabs };
      let changed = false;

      for (const removed of reconciliation.removedClaimedTabs) {
        const key = toClaimedTabKey(removed.workspaceId, removed.provider);
        const existing = nextClaimedTabs[key];
        if (existing && existing.tabId === removed.tabId) {
          delete nextClaimedTabs[key];
          actuallyRemovedClaimedTabs.push(existing);
          changed = true;
        }
      }

      return changed ? { ...current, claimedTabs: nextClaimedTabs } : current;
    });

    for (const claimedTab of actuallyRemovedClaimedTabs) {
      await logDebug({
        level: 'info',
        scope: 'background',
        workspaceId: claimedTab.workspaceId,
        provider: claimedTab.provider,
        message: 'Reconciled missing claimed tab',
      });
      await scheduleGroupGcIfEmpty(claimedTab.workspaceId);
    }
  }

  let localState = initialLocalState;
  let removedWorkspaces: ReturnType<typeof cleanupPendingWorkspaces>['removedWorkspaces'] = [];
  const initialCleanup = cleanupPendingWorkspaces(initialLocalState, sessionState);

  if (initialCleanup.removedWorkspaceIds.length > 0) {
    localState = await updateLocalState((current) => {
      const cleanupResult = cleanupPendingWorkspaces(current, sessionState);
      if (cleanupResult.removedWorkspaceIds.length === 0) {
        return current;
      }

      removedWorkspaces = cleanupResult.removedWorkspaces;
      return cleanupResult.localState;
    });

    for (const removedWorkspace of removedWorkspaces) {
      await logDebug({
        level: 'warn',
        scope: 'background',
        workspaceId: removedWorkspace.workspaceId,
        provider: removedWorkspace.pendingSource,
        message: 'Cleaned pending workspace',
        detail: [
          `reason=${removedWorkspace.reason}`,
          `ageMs=${removedWorkspace.ageMs}`,
          `hasClaimedSourceTab=${removedWorkspace.hasClaimedSourceTab}`,
          `hasBoundTargets=${removedWorkspace.hasBoundTargets}`,
        ].join('; '),
      });
    }
  }

  return {
    localState,
    sessionState,
  };
}
