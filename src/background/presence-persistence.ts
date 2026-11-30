import type { HeartbeatMessage, HelloMessage } from '../runtime/protocol';
import { updateLocalState, upsertClaimedTab } from '../runtime/storage';
import type { LocalState, SessionState } from '../runtime/types';
import { bindWorkspaceMember } from '../runtime/workspace';
import { logDebug } from './debug';
import { applyPresenceWorkspaceIssue } from './presence-issues';

type PersistPresenceObservationInput = {
  localState: LocalState;
  sessionState: SessionState;
  workspaceId: string;
  tabId: number;
  message: HelloMessage | HeartbeatMessage;
};

export async function persistPresenceObservation({
  sessionState,
  workspaceId,
  tabId,
  message,
}: PersistPresenceObservationInput): Promise<LocalState> {
  const previousClaimedTab = sessionState.claimedTabs[`${workspaceId}:${message.provider}`];
  if (message.pageState === 'login-required' && previousClaimedTab?.pageState !== 'login-required') {
    await logDebug({
      level: 'warn',
      scope: 'background',
      workspaceId,
      provider: message.provider,
      message: 'Provider login required',
      detail: `${previousClaimedTab?.pageState ?? 'unknown'} -> login-required @ ${message.currentUrl}`,
    });
  }

  await upsertClaimedTab(workspaceId, message.provider, {
    provider: message.provider,
    workspaceId,
    tabId,
    lastSeenAt: 'timestamp' in message ? message.timestamp : Date.now(),
    pageState: message.pageState,
    currentUrl: message.currentUrl,
    sessionId: message.sessionId,
  });

  let recoveredLogDetail: string | null = null;
  const nextLocalState = await updateLocalState((currentState) => {
    const workspace = currentState.workspaces[workspaceId];
    if (!workspace) {
      return currentState;
    }

    const previousMemberSessionId = workspace.members[message.provider]?.sessionId ?? null;
    const previousIssue = workspace.memberIssues?.[message.provider] ?? null;

    let updated = currentState;
    const shouldBindWorkspaceMember = Boolean(message.sessionId) && message.pageState !== 'read-only';
    if (shouldBindWorkspaceMember) {
      updated = bindWorkspaceMember(updated, {
        workspaceId,
        member: {
          provider: message.provider,
          sessionId: message.sessionId,
          url: message.currentUrl,
        },
      });
    }

    const issueUpdate = applyPresenceWorkspaceIssue(
      updated,
      workspaceId,
      message.provider,
      message.pageState,
      {
        sessionId: message.sessionId,
        previousMemberSessionId,
      },
    );
    updated = issueUpdate.localState;

    const nextIssue = updated.workspaces[workspaceId]?.memberIssues?.[message.provider] ?? null;
    if (previousIssue === 'delivery-failed' && nextIssue === null && message.sessionId) {
      recoveredLogDetail = `${previousMemberSessionId ?? 'unbound'} -> ${message.sessionId} @ ${message.currentUrl}`;
    }

    if (!shouldBindWorkspaceMember && !issueUpdate.shouldPersist) {
      return currentState;
    }

    return updated;
  });

  if (recoveredLogDetail) {
    await logDebug({
      level: 'info',
      scope: 'background',
      workspaceId,
      provider: message.provider,
      message: 'Recovered unconfirmed delivery from provider presence',
      detail: recoveredLogDetail,
    });
  }

  return nextLocalState;
}
