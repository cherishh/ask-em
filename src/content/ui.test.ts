// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SHORTCUTS, type WorkspaceContextResponseMessage } from '../runtime/protocol';
import type { ProviderAdapter } from '../adapters/types';

const positionMocks = vi.hoisted(() => ({
  loadIndicatorPlacement: vi.fn(),
  saveIndicatorPlacement: vi.fn(),
}));

vi.mock('./position', async () => {
  const actual = await vi.importActual<typeof import('./position')>('./position');
  return {
    ...actual,
    loadIndicatorPlacement: positionMocks.loadIndicatorPlacement,
    saveIndicatorPlacement: positionMocks.saveIndicatorPlacement,
  };
});

function createAdapter(): ProviderAdapter {
  return {
    name: 'claude',
    getUiSpec() {
      return {
        mountId: 'ask-em-claude-ui',
        className: 'ask-em-provider-ui ask-em-provider-ui-claude',
      };
    },
    session: {
      getStatus: () => ({
        provider: 'claude',
        currentUrl: 'https://claude.ai/chat/c-1',
        sessionId: 'c-1',
        pageKind: 'existing-session',
        pageState: 'ready',
      }),
      getCurrentUrl: () => 'https://claude.ai/chat/c-1',
      canDeliverPrompt: () => true,
    },
  };
}

function createWorkspaceResponse(): WorkspaceContextResponseMessage {
  return {
    type: 'WORKSPACE_CONTEXT_RESPONSE',
    globalSyncEnabled: true,
    autoSyncNewChatsEnabled: true,
    workspaceSummary: {
      workspace: {
        id: 'w1',
        members: {
          claude: { provider: 'claude', sessionId: 'c-1', url: 'https://claude.ai/chat/c-1' },
        },
        enabledProviders: ['claude'],
        createdAt: 1,
        updatedAt: 1,
      },
      memberStates: {
        claude: 'ready',
      },
      memberIssues: {
        claude: null,
      },
    },
  };
}

describe('content UI shadow DOM & lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = '';
    positionMocks.loadIndicatorPlacement.mockResolvedValue(null);
    positionMocks.saveIndicatorPlacement.mockResolvedValue(undefined);
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('mounts inside a ShadowRoot container and keeps pinned panel open on inside clicks via composedPath', async () => {
    const host = document.createElement('ask-em-ui');
    const shadow = host.attachShadow({ mode: 'open' });
    const container = document.createElement('div');
    shadow.appendChild(container);
    document.body.appendChild(host);

    const { createContentUi } = await import('./ui');
    const ui = createContentUi(
      createAdapter(),
      {
        onWorkspaceProviderToggle: vi.fn().mockResolvedValue(undefined),
        onWorkspaceProvidersToggle: vi.fn().mockResolvedValue(undefined),
        onStandaloneSetCreationToggle: vi.fn().mockResolvedValue(undefined),
        onProviderTabSwitch: vi.fn().mockResolvedValue(null),
        loadWorkspaceContext: vi.fn().mockResolvedValue(createWorkspaceResponse()),
        onRefreshContext: vi.fn().mockResolvedValue(undefined),
      },
      { container },
    );

    const shell = container.querySelector('#ask-em-claude-ui-shell');
    const mount = container.querySelector('#ask-em-claude-ui') as HTMLButtonElement;
    const panel = container.querySelector('.ask-em-sync-panel') as HTMLDivElement;

    expect(shell).not.toBeNull();
    expect(document.getElementById('ask-em-claude-ui-shell')).toBeNull();

    ui.setContext({
      workspaceId: 'w1',
      providerEnabled: true,
      globalSyncEnabled: true,
      standaloneReady: false,
      standaloneCreateSetEnabled: true,
      standaloneFanOutTargetCount: null,
      canStartNewSet: true,
      shortcuts: DEFAULT_SHORTCUTS,
    });
    ui.setVisible(true);

    mount.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(panel.dataset.visible).toBe('true');

    // Simulate a pointerdown inside the Shadow DOM panel where document sees event.target retargeted to `host`.
    const insideEvent = new Event('pointerdown', { bubbles: true, composed: true });
    Object.defineProperty(insideEvent, 'target', { value: host });
    Object.defineProperty(insideEvent, 'composedPath', {
      value: () => [panel, shell, container, shadow, host, document.body, document, window],
    });
    document.dispatchEvent(insideEvent);

    expect(panel.dataset.visible).toBe('true');

    // Simulate a pointerdown outside the Shadow DOM UI.
    const outsideEvent = new Event('pointerdown', { bubbles: true, composed: true });
    Object.defineProperty(outsideEvent, 'target', { value: document.body });
    Object.defineProperty(outsideEvent, 'composedPath', {
      value: () => [document.body, document, window],
    });
    document.dispatchEvent(outsideEvent);

    expect(panel.dataset.visible).toBe('false');

    ui.destroy();
    expect(container.querySelector('#ask-em-claude-ui-shell')).toBeNull();
  });

  it('shows tooltip on mouseenter and ignores stale async placement after resetPosition or destroy', async () => {
    let resolvePlacement!: (placement: { horizontalEdge: 'left' | 'right'; verticalEdge: 'top' | 'bottom'; xOffset: number; yOffset: number } | null) => void;
    positionMocks.loadIndicatorPlacement.mockReturnValue(
      new Promise((resolve) => {
        resolvePlacement = resolve;
      }),
    );

    const container = document.createElement('div');
    document.body.appendChild(container);

    const { createContentUi } = await import('./ui');
    const ui = createContentUi(
      createAdapter(),
      {
        onWorkspaceProviderToggle: vi.fn().mockResolvedValue(undefined),
        onWorkspaceProvidersToggle: vi.fn().mockResolvedValue(undefined),
        onStandaloneSetCreationToggle: vi.fn().mockResolvedValue(undefined),
        onProviderTabSwitch: vi.fn().mockResolvedValue(null),
        loadWorkspaceContext: vi.fn().mockResolvedValue(null),
        onRefreshContext: vi.fn().mockResolvedValue(undefined),
      },
      { container },
    );

    const mount = container.querySelector('#ask-em-claude-ui') as HTMLButtonElement;
    const panel = container.querySelector('.ask-em-sync-panel') as HTMLDivElement;

    ui.setContext({
      workspaceId: 'w1',
      providerEnabled: true,
      globalSyncEnabled: true,
      standaloneReady: false,
      standaloneCreateSetEnabled: true,
      standaloneFanOutTargetCount: null,
      canStartNewSet: true,
      shortcuts: DEFAULT_SHORTCUTS,
    });
    ui.setVisible(true);

    mount.dispatchEvent(new MouseEvent('mouseenter'));
    expect(panel.dataset.mode).toBe('tooltip');
    expect(panel.dataset.visible).toBe('true');

    await ui.resetPosition();
    const leftAfterReset = mount.style.left;
    const topAfterReset = mount.style.top;

    // Resolving initial load after resetPosition must not overwrite the reset placement.
    resolvePlacement({
      horizontalEdge: 'left',
      verticalEdge: 'top',
      xOffset: 12,
      yOffset: 12,
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(mount.style.left).toBe(leftAfterReset);
    expect(mount.style.top).toBe(topAfterReset);

    ui.destroy();
    expect(container.querySelector('#ask-em-claude-ui-shell')).toBeNull();
  });
});
