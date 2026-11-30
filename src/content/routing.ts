import type {
  AttachmentRef,
  HeartbeatMessage,
  HelloMessage,
  ProviderStatus,
  RuntimeMessage,
  UserSubmitMessage,
} from '../runtime/protocol';
import type { ProviderAdapter } from '../adapters/types';

export function createSubmitId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `submit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  );
}

export function buildHelloMessage(adapter: ProviderAdapter): HelloMessage {
  const status = adapter.session.getStatus();

  return {
    type: 'HELLO',
    provider: status.provider,
    currentUrl: status.currentUrl,
    sessionId: status.sessionId,
    pageState: status.pageState,
    pageKind: status.pageKind,
  };
}

export function buildHeartbeatMessage(adapter: ProviderAdapter): HeartbeatMessage {
  const status = adapter.session.getStatus();

  return {
    type: 'HEARTBEAT',
    provider: status.provider,
    currentUrl: status.currentUrl,
    sessionId: status.sessionId,
    pageState: status.pageState,
    pageKind: status.pageKind,
    timestamp: Date.now(),
  };
}

export function buildUserSubmitMessage(
  status: ProviderStatus,
  content: string,
  allowNewSetCreation: boolean,
  options: {
    attachments?: AttachmentRef[];
    submitId?: string;
  } = {},
): UserSubmitMessage {
  return {
    type: 'USER_SUBMIT',
    provider: status.provider,
    currentUrl: status.currentUrl,
    sessionId: status.sessionId,
    pageKind: status.pageKind,
    allowNewSetCreation,
    content,
    attachments: options.attachments ?? [],
    submitId: options.submitId ?? createSubmitId(),
    timestamp: Date.now(),
  };
}

export async function sendRuntimeMessage<T = unknown>(
  message: RuntimeMessage,
  options?: {
    onError?: (error: unknown) => void;
  },
): Promise<T | null> {
  try {
    return (await chrome.runtime.sendMessage(message)) as T;
  } catch (error) {
    options?.onError?.(error);
    return null;
  }
}

type NavigationApiLike = {
  addEventListener: (type: 'currententrychange', listener: () => void) => void;
  removeEventListener: (type: 'currententrychange', listener: () => void) => void;
};

export function observeUrlChanges(onChange: () => void): () => void {
  let currentUrl = window.location.href;

  const check = () => {
    if (window.location.href !== currentUrl) {
      currentUrl = window.location.href;
      onChange();
    }
  };

  const navigationApi = (window as Window & { navigation?: NavigationApiLike }).navigation;
  const hasNavigationApi =
    typeof navigationApi?.addEventListener === 'function' &&
    typeof navigationApi?.removeEventListener === 'function';

  if (hasNavigationApi) {
    navigationApi.addEventListener('currententrychange', check);
  }

  const intervalId = hasNavigationApi ? null : window.setInterval(check, 1_000);
  window.addEventListener('popstate', check);
  window.addEventListener('hashchange', check);

  return () => {
    if (hasNavigationApi) {
      navigationApi.removeEventListener('currententrychange', check);
    }
    if (intervalId !== null) {
      window.clearInterval(intervalId);
    }
    window.removeEventListener('popstate', check);
    window.removeEventListener('hashchange', check);
  };
}
