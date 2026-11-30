import type { ConversationRef, PageKind, Provider } from '../runtime/protocol';
import type { LocalState, SessionState } from '../runtime/types';
import { clearClaimedTab } from '../runtime/storage';
import { lookupWorkspaceBySession } from '../runtime/workspace';
import { getClaimedTabByTabId } from './claimed-tabs';
import { scheduleGroupGcIfEmpty } from './gc';
import { logDebug } from './debug';

async function detachClaimedTabIf(input: {
  localState: LocalState;
  sessionState: SessionState;
  tabId: number;
  provider: Provider;
  logMessage: string;
  shouldKeep?: (member: ConversationRef) => boolean;
  getDetail?: (member: ConversationRef) => string | undefined;
}) {
  const claimedTab = getClaimedTabByTabId(input.sessionState, input.tabId, input.provider);
  const claimedWorkspace = claimedTab ? input.localState.workspaces[claimedTab.workspaceId] : null;
  const member = claimedWorkspace?.members[input.provider];
  const isPendingSourceBinding = Boolean(
    claimedWorkspace &&
    claimedWorkspace.pendingSource === input.provider &&
    claimedWorkspace.members[input.provider]?.sessionId === null,
  );
  const hasBoundMemberSession = Boolean(member?.sessionId);

  if (
    !claimedTab ||
    !claimedWorkspace ||
    !member ||
    isPendingSourceBinding ||
    !hasBoundMemberSession ||
    input.shouldKeep?.(member)
  ) {
    return {
      sessionState: input.sessionState,
      detachedWorkspaceId: null,
    };
  }

  const nextSessionState = await clearClaimedTab(claimedTab.workspaceId, input.provider);

  await logDebug({
    level: 'info',
    scope: 'background',
    workspaceId: claimedTab.workspaceId,
    provider: input.provider,
    message: input.logMessage,
    detail: input.getDetail?.(member),
  });

  await scheduleGroupGcIfEmpty(claimedTab.workspaceId);

  return {
    sessionState: nextSessionState,
    detachedWorkspaceId: claimedTab.workspaceId,
  };
}

export async function detachClaimedTabForNewChat(
  localState: LocalState,
  sessionState: SessionState,
  tabId: number,
  provider: Provider,
  currentUrl: string,
  logMessage: string,
) {
  return detachClaimedTabIf({
    localState,
    sessionState,
    tabId,
    provider,
    logMessage,
    shouldKeep: (member) => Boolean(member.url && currentUrl === member.url),
  });
}

export async function detachClaimedTabForForeignSession(
  localState: LocalState,
  sessionState: SessionState,
  tabId: number,
  provider: Provider,
  sessionId: string | null,
  logMessage: string,
) {
  if (!sessionId) {
    return {
      sessionState,
      detachedWorkspaceId: null,
    };
  }

  return detachClaimedTabIf({
    localState,
    sessionState,
    tabId,
    provider,
    logMessage,
    shouldKeep: (member) => member.sessionId === sessionId,
    getDetail: (member) => `${member.sessionId ?? 'unbound'} -> ${sessionId}`,
  });
}

export async function detachClaimedTabForUnresolvedExistingSession(
  localState: LocalState,
  sessionState: SessionState,
  tabId: number,
  provider: Provider,
  logMessage: string,
) {
  return detachClaimedTabIf({
    localState,
    sessionState,
    tabId,
    provider,
    logMessage,
    getDetail: (member) => `${member.sessionId ?? 'unbound'} -> unresolved existing-session`,
  });
}

export async function transferClaimedTabToWorkspace(
  localState: LocalState,
  sessionState: SessionState,
  tabId: number,
  provider: Provider,
  targetWorkspaceId: string,
) {
  const claimedTab = getClaimedTabByTabId(sessionState, tabId, provider);

  if (!claimedTab || claimedTab.workspaceId === targetWorkspaceId) {
    return sessionState;
  }

  const nextSessionState = await clearClaimedTab(claimedTab.workspaceId, provider);

  await logDebug({
    level: 'info',
    scope: 'background',
    workspaceId: claimedTab.workspaceId,
    provider,
    message: 'Transferred claimed tab to matching workspace session',
    detail: `${claimedTab.workspaceId} -> ${targetWorkspaceId}`,
  });

  if (localState.workspaces[claimedTab.workspaceId]) {
    await scheduleGroupGcIfEmpty(claimedTab.workspaceId);
  }

  return nextSessionState;
}

type ClaimedTabReconciliationInput = {
  localState: LocalState;
  sessionState: SessionState;
  tabId: number;
  provider: Provider;
  pageKind: PageKind;
  sessionId: string | null;
  currentUrl: string;
  allowClaimedFallback: boolean;
  logMessages: {
    newChat: string;
    foreignSession: string;
    unresolvedExistingSession: string;
  };
};

export async function reconcileClaimedTabContext(input: ClaimedTabReconciliationInput) {
  const { localState } = input;
  let { sessionState } = input;

  if (input.pageKind === 'new-chat' && input.sessionId === null) {
    const detachResult = await detachClaimedTabForNewChat(
      localState,
      sessionState,
      input.tabId,
      input.provider,
      input.currentUrl,
      input.logMessages.newChat,
    );
    sessionState = detachResult.sessionState;
  }

  let workspaceLookup = lookupWorkspaceBySession(localState, input.provider, input.sessionId);

  if (workspaceLookup) {
    sessionState = await transferClaimedTabToWorkspace(
      localState,
      sessionState,
      input.tabId,
      input.provider,
      workspaceLookup.workspaceId,
    );
  }

  if (!workspaceLookup && input.sessionId) {
    const detachResult = await detachClaimedTabForForeignSession(
      localState,
      sessionState,
      input.tabId,
      input.provider,
      input.sessionId,
      input.logMessages.foreignSession,
    );
    sessionState = detachResult.sessionState;
  }

  if (!workspaceLookup && input.pageKind === 'existing-session' && input.sessionId === null) {
    const detachResult = await detachClaimedTabForUnresolvedExistingSession(
      localState,
      sessionState,
      input.tabId,
      input.provider,
      input.logMessages.unresolvedExistingSession,
    );
    sessionState = detachResult.sessionState;
  }

  if (!workspaceLookup && input.allowClaimedFallback) {
    const claimedTab = getClaimedTabByTabId(sessionState, input.tabId, input.provider);
    const claimedWorkspace = claimedTab ? localState.workspaces[claimedTab.workspaceId] : null;

    if (claimedTab && claimedWorkspace) {
      workspaceLookup = {
        workspaceId: claimedTab.workspaceId,
        workspace: claimedWorkspace,
      };
    }
  }

  return {
    localState,
    sessionState,
    workspaceLookup,
  };
}
