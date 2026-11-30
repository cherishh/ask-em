import type { ClaimedTab, PingResponseMessage, Provider, SessionState } from '../runtime/protocol';
import { isTerminalRecoveryPageState } from './recovery-semantics';

export async function reconcileClaimedTabsWithBrowser(
  sessionState: SessionState,
): Promise<{
  sessionState: SessionState;
  removedClaimedTabs: ClaimedTab[];
}> {
  const removedClaimedTabs: ClaimedTab[] = [];
  const claimedTabs = Object.fromEntries(
    await Promise.all(
      Object.entries(sessionState.claimedTabs).map(async ([key, claimedTab]) => {
        try {
          await chrome.tabs.get(claimedTab.tabId);
          return [key, claimedTab] as const;
        } catch {
          removedClaimedTabs.push(claimedTab);
          return null;
        }
      }),
    ).then((entries) =>
      entries.filter((entry): entry is readonly [string, ClaimedTab] => entry !== null),
    ),
  );

  return {
    sessionState: {
      ...sessionState,
      claimedTabs,
    },
    removedClaimedTabs,
  };
}

export async function pingContentTab(tabId: number): Promise<PingResponseMessage | null> {
  try {
    const response = (await chrome.tabs.sendMessage(tabId, { type: 'PING' })) as
      | Partial<PingResponseMessage>
      | null
      | undefined;
    if (
      !response ||
      typeof response !== 'object' ||
      (response.type !== undefined && response.type !== 'PING_RESPONSE') ||
      typeof response.provider !== 'string' ||
      typeof response.pageState !== 'string'
    ) {
      return null;
    }

    return response as PingResponseMessage;
  } catch {
    return null;
  }
}

export async function waitForContentReady(
  tabId: number,
  provider: Provider,
  timeoutMs = 15_000,
): Promise<PingResponseMessage | null> {
  const response = await waitForContentStatus(tabId, provider, timeoutMs);
  return response?.pageState === 'ready' ? response : null;
}

export async function waitForContentStatus(
  tabId: number,
  provider: Provider,
  timeoutMs = 15_000,
): Promise<PingResponseMessage | null> {
  const startedAt = Date.now();
  let latestResponse: PingResponseMessage | null = null;
  let tabClosed = false;
  let wakeSleep: (() => void) | null = null;

  const onRemovedListener = (removedTabId: number) => {
    if (removedTabId === tabId) {
      tabClosed = true;
      wakeSleep?.();
    }
  };

  chrome.tabs.onRemoved?.addListener(onRemovedListener);

  try {
    while (!tabClosed && Date.now() - startedAt < timeoutMs) {
      const response = await pingContentTab(tabId);
      if (tabClosed) {
        return latestResponse;
      }

      if (response?.provider === provider) {
        latestResponse = response;

        if (isTerminalRecoveryPageState(response.pageState)) {
          return response;
        }
      }

      const remainingMs = timeoutMs - (Date.now() - startedAt);
      if (tabClosed || remainingMs <= 0) {
        break;
      }

      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          wakeSleep = null;
          resolve();
        }, Math.min(250, remainingMs));

        wakeSleep = () => {
          clearTimeout(timer);
          wakeSleep = null;
          resolve();
        };
      });
    }

    return latestResponse;
  } finally {
    wakeSleep = null;
    chrome.tabs.onRemoved?.removeListener(onRemovedListener);
  }
}

export async function waitForTabLoad(tabId: number, timeoutMs = 15_000): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;

    const finish = (loaded: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      chrome.tabs.onUpdated?.removeListener(onUpdatedListener);
      chrome.tabs.onRemoved?.removeListener(onRemovedListener);
      resolve(loaded);
    };

    const timeout = setTimeout(() => {
      finish(false);
    }, timeoutMs);

    const onUpdatedListener = (updatedTabId: number, changeInfo: { status?: string }) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') {
        finish(true);
      }
    };

    const onRemovedListener = (removedTabId: number) => {
      if (removedTabId === tabId) {
        finish(false);
      }
    };

    // Register listeners before checking current tab status so a `complete` or
    // `removed` transition between `tabs.get` and `addListener` is never missed.
    chrome.tabs.onUpdated?.addListener(onUpdatedListener);
    chrome.tabs.onRemoved?.addListener(onRemovedListener);

    void chrome.tabs
      .get(tabId)
      .then((current) => {
        if (current?.status === 'complete') {
          finish(true);
        }
      })
      .catch(() => {
        finish(false);
      });
  });
}
