import type { ProviderAdapter } from '../adapters/types';
import type { WorkspaceContextResponseMessage } from '../runtime/protocol';
import { sendRuntimeMessage } from './routing';
import { createDeliveryController } from './delivery-controller';
import { createPresenceController } from './presence-controller';
import { createContentState } from './state';
import { createSubmitController } from './submit-controller';
import { createContentUi } from './ui';

export type BootstrapContentScriptOptions = {
  ctx?: {
    onInvalidated(callback: () => void): () => void;
  };
  container?: HTMLElement;
};

export function bootstrapContentScript(
  adapter: ProviderAdapter,
  options: BootstrapContentScriptOptions = {},
): () => void {
  const ui = createContentUi(
    adapter,
    {
      async onWorkspaceProviderToggle(provider, nextEnabled) {
        const workspaceId = state.getUiContext().workspaceId;
        if (!workspaceId) {
          return;
        }

        await sendRuntimeMessage({
          type: 'SET_WORKSPACE_PROVIDER_ENABLED',
          workspaceId,
          provider,
          enabled: nextEnabled,
        });

        const response = await sendRuntimeMessage<WorkspaceContextResponseMessage>({
          type: 'GET_WORKSPACE_CONTEXT',
          workspaceId,
        });
        state.setWorkspaceSummary(response?.workspaceSummary ?? state.getWorkspaceSummary());

        if (provider === adapter.name) {
          state.setProviderEnabled(nextEnabled);
        }

        state.applyIndicatorPresentation();
      },
      async onWorkspaceProvidersToggle(providers, nextEnabled) {
        const workspaceId = state.getUiContext().workspaceId;
        if (!workspaceId) {
          return;
        }

        await sendRuntimeMessage({
          type: 'SET_WORKSPACE_PROVIDERS_ENABLED',
          workspaceId,
          providers,
          enabled: nextEnabled,
        });

        const response = await sendRuntimeMessage<WorkspaceContextResponseMessage>({
          type: 'GET_WORKSPACE_CONTEXT',
          workspaceId,
        });
        const workspaceSummary = response?.workspaceSummary ?? state.getWorkspaceSummary();
        state.setWorkspaceSummary(workspaceSummary);
        state.setProviderEnabled(
          workspaceSummary?.workspace.enabledProviders.includes(adapter.name) ??
            state.getUiContext().providerEnabled,
        );
        state.applyIndicatorPresentation();
      },
      async onStandaloneSetCreationToggle(nextEnabled) {
        await sendRuntimeMessage({
          type: 'SET_AUTO_SYNC_NEW_CHATS_ENABLED',
          enabled: nextEnabled,
        });
        state.setStandaloneCreateSetEnabled(nextEnabled);
        state.applyIndicatorPresentation();
      },
      async onProviderTabSwitch(direction) {
        return await sendRuntimeMessage<{
          ok?: boolean;
          switched?: boolean;
          provider?: typeof adapter.name;
          reason?: string;
        }>({
          type: 'SWITCH_PROVIDER_TAB',
          provider: adapter.name,
          direction,
        });
      },
      async loadWorkspaceContext(workspaceId) {
        return await sendRuntimeMessage<WorkspaceContextResponseMessage>({
          type: 'GET_WORKSPACE_CONTEXT',
          workspaceId,
        });
      },
      async onRefreshContext() {
        await presenceController.reportPresence('HELLO');
      },
    },
    options.container ? { container: options.container } : undefined,
  );

  const state = createContentState(adapter, ui);

  const logDebug = async (entry: {
    level: 'info' | 'warn' | 'error';
    message: string;
    detail?: string;
    workspaceId?: string;
  }) => {
    await sendRuntimeMessage({
      type: 'LOG_DEBUG',
      level: entry.level,
      scope: 'content',
      provider: adapter.name,
      workspaceId: entry.workspaceId ?? state.getUiContext().workspaceId ?? undefined,
      message: entry.message,
      detail: entry.detail,
    });
  };

  const presenceController = createPresenceController(adapter, state, {
    logDebug,
  });
  const submitController = createSubmitController(adapter, state, {
    reportPresence: presenceController.reportPresence,
    logDebug,
  });
  const deliveryController = createDeliveryController(adapter, state, submitController, {
    reportPresence: presenceController.reportPresence,
    async resetIndicatorPosition() {
      await ui.resetPosition?.();
    },
    logDebug,
  });

  const unsubscribe = adapter.composer?.subscribeToUserSubmissions?.((payload) => {
    void submitController.reportUserSubmit(payload);
  });

  const handleRuntimeMessage = (
    message: unknown,
    _sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void,
  ) => deliveryController.handleRuntimeMessage(message as Parameters<typeof deliveryController.handleRuntimeMessage>[0], sendResponse);

  chrome.runtime.onMessage.addListener(handleRuntimeMessage);

  presenceController.start();

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) {
      return;
    }
    cleanedUp = true;

    chrome.runtime.onMessage.removeListener?.(handleRuntimeMessage);
    unsubscribe?.();
    presenceController.destroy();
    ui.destroy?.();
    if (!options.ctx) {
      window.removeEventListener('beforeunload', cleanup);
    }
  };

  if (options.ctx) {
    options.ctx.onInvalidated(cleanup);
  } else {
    window.addEventListener('beforeunload', cleanup);
  }

  return cleanup;
}
