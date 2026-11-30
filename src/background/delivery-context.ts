import type { LocalState, SessionState, UserSubmitMessage } from '../runtime/protocol';
import {
  bindWorkspaceMember,
  createPendingWorkspace,
  getDefaultFanOutEnabledProviderList,
  type WorkspaceLookupResult,
} from '../runtime/workspace';
import { updateLocalState, upsertClaimedTab } from '../runtime/storage';
import { logDebug } from './debug';
import { reconcileClaimedTabContext } from './presence-reconciliation';
import { refreshPendingState } from './state';

type PrepareSubmitWorkspaceContextInput = {
  tabId?: number;
  message: UserSubmitMessage;
  canCreateWorkspace: (state: LocalState, message: UserSubmitMessage) => boolean;
};

type PrepareSubmitWorkspaceContextResult = {
  localState: LocalState;
  sessionState: SessionState;
  workspaceLookup: WorkspaceLookupResult;
  createdWorkspace: boolean;
};

export async function prepareSubmitWorkspaceContext({
  tabId,
  message,
  canCreateWorkspace,
}: PrepareSubmitWorkspaceContextInput): Promise<PrepareSubmitWorkspaceContextResult> {
  const refreshedState = await refreshPendingState();
  let { localState } = refreshedState;
  let createdWorkspace = false;
  const reconciled = tabId
    ? await reconcileClaimedTabContext({
        localState,
        sessionState: refreshedState.sessionState,
        tabId,
        provider: message.provider,
        pageKind: message.pageKind,
        sessionId: message.sessionId,
        currentUrl: message.currentUrl,
        allowClaimedFallback: false,
        logMessages: {
          newChat: 'Detached claimed tab from previous group on new-chat submit',
          foreignSession: 'Detached claimed tab from previous group on existing-session submit',
          unresolvedExistingSession:
            'Detached claimed tab from previous group on unresolved existing-session submit',
        },
      })
    : {
        localState,
        sessionState: refreshedState.sessionState,
        workspaceLookup: null,
      };

  localState = reconciled.localState;
  let workspaceLookup = reconciled.workspaceLookup;

  if (!workspaceLookup && canCreateWorkspace(localState, message)) {
    const label = message.content.trim().slice(0, 80) || undefined;
    const newWorkspaceId = crypto.randomUUID();
    let createdEnabledProviders: ReturnType<typeof getDefaultFanOutEnabledProviderList> = [];

    localState = await updateLocalState((currentState) => {
      if (!canCreateWorkspace(currentState, message)) {
        return currentState;
      }

      const enabledProviders = getDefaultFanOutEnabledProviderList(currentState, message.provider);
      if (enabledProviders.length === 0) {
        return currentState;
      }

      createdEnabledProviders = enabledProviders;
      return createPendingWorkspace(currentState, {
        workspaceId: newWorkspaceId,
        sourceProvider: message.provider,
        sourceUrl: message.currentUrl,
        enabledProviders,
        label,
      });
    });

    const workspace = localState.workspaces[newWorkspaceId];
    if (!workspace) {
      return {
        localState,
        sessionState: reconciled.sessionState,
        workspaceLookup: null,
        createdWorkspace: false,
      };
    }

    workspaceLookup = { workspaceId: workspace.id, workspace };
    createdWorkspace = true;
    await logDebug({
      level: 'info',
      scope: 'background',
      provider: message.provider,
      workspaceId: workspaceLookup.workspaceId,
      message: 'Created workspace from new-chat submit',
      detail: createdEnabledProviders.join(', '),
    });
  }

  return {
    localState,
    sessionState: reconciled.sessionState,
    workspaceLookup,
    createdWorkspace,
  };
}

type PersistSourceSubmitContextInput = {
  localState: LocalState;
  workspaceLookup: NonNullable<WorkspaceLookupResult>;
  tabId?: number;
  message: UserSubmitMessage;
};

export async function persistSourceSubmitContext({
  localState,
  workspaceLookup,
  tabId,
  message,
}: PersistSourceSubmitContextInput): Promise<LocalState> {
  let nextLocalState = localState;

  if (message.sessionId) {
    nextLocalState = await updateLocalState((currentState) => {
      if (!currentState.workspaces[workspaceLookup.workspaceId]) {
        return currentState;
      }

      return bindWorkspaceMember(currentState, {
        workspaceId: workspaceLookup.workspaceId,
        member: {
          provider: message.provider,
          sessionId: message.sessionId,
          url: message.currentUrl,
        },
      });
    });
  }

  if (tabId) {
    await upsertClaimedTab(workspaceLookup.workspaceId, message.provider, {
      provider: message.provider,
      workspaceId: workspaceLookup.workspaceId,
      tabId,
      lastSeenAt: Date.now(),
      pageState: 'ready',
      currentUrl: message.currentUrl,
      sessionId: message.sessionId,
    });
  }

  await logDebug({
    level: 'info',
    scope: 'background',
    provider: message.provider,
    workspaceId: workspaceLookup.workspaceId,
    message: 'User submit routed',
    detail: message.content.slice(0, 120),
  });

  return nextLocalState;
}
