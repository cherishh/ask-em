import type { ProviderAdapter } from '../adapters/types';
import type {
  Provider,
  ShortcutConfig,
  WorkspaceContextResponseMessage,
} from '../runtime/protocol';
import { DEFAULT_SHORTCUTS, resolveShortcutConfig } from '../runtime/protocol';
import { getVisibleWorkspaceProviders } from '../runtime/workspace';
import {
  clampIndicatorPixels,
  getDefaultIndicatorPlacement,
  getPanelPlacement,
  loadIndicatorPlacement,
  pixelsToPlacement,
  placementToPixels,
  saveIndicatorPlacement,
} from './position';
import { renderContentTooltipHtml, type ContentTooltipSpec } from './tooltip';
import type { IndicatorAlertLevel, IndicatorUiState, SyncIndicatorTone } from './indicator';
import { createUiDragController } from './ui-drag';
import {
  formatBindingKeys,
  getStandaloneTooltipSpec,
  renderPillCopyHtml,
  renderWorkspacePanelHtml,
} from './ui-render';
import { matchesShortcut } from './ui-shortcuts';
import { createUiToastController } from './ui-toast';

export type UiState = IndicatorUiState | 'listening';

export type UiContext = {
  workspaceId: string | null;
  providerEnabled: boolean;
  globalSyncEnabled: boolean;
  standaloneReady: boolean;
  standaloneCreateSetEnabled: boolean;
  standaloneFanOutTargetCount: number | null;
  canStartNewSet: boolean;
  shortcuts: ShortcutConfig;
};

export type UiHandlers = {
  onWorkspaceProviderToggle: (provider: Provider, nextEnabled: boolean) => Promise<void>;
  onWorkspaceProvidersToggle: (providers: Provider[], nextEnabled: boolean) => Promise<void>;
  onStandaloneSetCreationToggle: (nextEnabled: boolean) => Promise<void>;
  onProviderTabSwitch: (direction: 'next' | 'previous') => Promise<{
    ok?: boolean;
    switched?: boolean;
    provider?: Provider;
    reason?: string;
  } | null>;
  loadWorkspaceContext: (workspaceId: string) => Promise<WorkspaceContextResponseMessage | null>;
  onRefreshContext: () => Promise<void>;
};

const FALLBACK_PILL_WIDTH = 260;
const FALLBACK_PILL_HEIGHT = 44;

export type ContentUiOptions = {
  container?: HTMLElement;
};

export function createContentUi(
  adapter: ProviderAdapter,
  handlers: UiHandlers,
  options: ContentUiOptions = {},
) {
  const { mountId, className } = adapter.getUiSpec();
  const shellId = `${mountId}-shell`;
  const hostContainer = options.container ?? document.body;

  let shell = hostContainer.querySelector<HTMLDivElement>(`#${shellId}`);
  if (!shell) {
    shell = document.createElement('div');
    shell.id = shellId;
    shell.className = 'ask-em-sync-shell';
    shell.dataset.dragging = 'false';
    hostContainer.appendChild(shell);
  }

  let panel = shell.querySelector('.ask-em-sync-panel') as HTMLDivElement | null;
  if (!panel) {
    panel = document.createElement('div');
    panel.className = 'ask-em-sync-panel';
    panel.dataset.visible = 'false';
    panel.dataset.side = 'up';
    shell.appendChild(panel);
  }

  const toastController = createUiToastController(shell);

  let mount = hostContainer.querySelector<HTMLButtonElement>(`#${mountId}`);
  if (!mount) {
    mount = document.createElement('button');
    mount.type = 'button';
    mount.id = mountId;
    mount.className = className;
    mount.classList.add('ask-em-sync-pill');
    mount.dataset.state = 'idle';
    mount.dataset.providerEnabled = 'true';
    mount.dataset.globalSyncEnabled = 'true';
    mount.dataset.standaloneCreateSetEnabled = 'true';
    mount.dataset.interactive = 'false';
    mount.dataset.visible = 'false';
    mount.dataset.syncTone = 'neutral';
    mount.dataset.alertLevel = 'normal';
    mount.innerHTML = renderPillCopyHtml();
    shell.appendChild(mount);
  } else if (mount.parentElement !== shell) {
    shell.appendChild(mount);
  }

  if (!mount.querySelector('.ask-em-pill-sync')) {
    mount.dataset.syncTone = 'neutral';
    mount.dataset.alertLevel = 'normal';
    mount.innerHTML = renderPillCopyHtml();
  }

  const label = mount.querySelector('.ask-em-pill-label');
  const syncLabel = mount.querySelector('.ask-em-pill-sync');
  const context: UiContext = {
    workspaceId: null,
    providerEnabled: true,
    globalSyncEnabled: true,
    standaloneReady: false,
    standaloneCreateSetEnabled: true,
    standaloneFanOutTargetCount: null,
    canStartNewSet: true,
    shortcuts: DEFAULT_SHORTCUTS,
  };

  let panelPinned = false;
  let providerToggleBusy = false;
  let currentPlacement = getDefaultIndicatorPlacement();
  let destroyed = false;
  let placementGeneration = 0;
  let lastTooltipHtml: string | null = null;

  const getViewportSize = () => ({
    width: window.innerWidth,
    height: window.innerHeight,
  });

  const getMountSize = () => {
    const rect = mount.getBoundingClientRect();

    return {
      width: rect.width || mount.offsetWidth || FALLBACK_PILL_WIDTH,
      height: rect.height || mount.offsetHeight || FALLBACK_PILL_HEIGHT,
    };
  };

  const closePanel = () => {
    panelPinned = false;
    lastTooltipHtml = null;
    panel.dataset.visible = 'false';
  };

  const applyPanelPlacement = () => {
    if (panel.dataset.visible !== 'true') {
      return;
    }

    const pillRect = mount.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    const placement = getPanelPlacement(
      pillRect,
      {
        width: panelRect.width || panel.offsetWidth || 252,
        height: panelRect.height || panel.offsetHeight || 180,
      },
      getViewportSize(),
    );

    panel.dataset.side = placement.side;
    panel.style.left = `${Math.round(placement.left)}px`;
    panel.style.top = `${Math.round(placement.top)}px`;
  };

  const applyMountPixels = (left: number, top: number) => {
    mount.style.left = `${Math.round(left)}px`;
    mount.style.top = `${Math.round(top)}px`;

    if (panel.dataset.visible === 'true') {
      applyPanelPlacement();
    }
  };

  const applyPlacement = () => {
    const size = getMountSize();
    const viewport = getViewportSize();
    const pixels = placementToPixels(currentPlacement, size, viewport);
    const clampedPixels = clampIndicatorPixels(pixels, size, viewport);

    applyMountPixels(clampedPixels.left, clampedPixels.top);
  };

  const persistCurrentPlacement = async () => {
    const rect = mount.getBoundingClientRect();
    const viewport = getViewportSize();
    currentPlacement = pixelsToPlacement(
      {
        left: rect.left,
        top: rect.top,
      },
      {
        width: rect.width || FALLBACK_PILL_WIDTH,
        height: rect.height || FALLBACK_PILL_HEIGHT,
      },
      viewport,
    );
    await saveIndicatorPlacement(adapter.name, currentPlacement);
  };

  const resetPosition = async () => {
    placementGeneration += 1;
    currentPlacement = getDefaultIndicatorPlacement();
    closePanel();
    applyPlacement();
  };

  const updateLabel = (text: string) => {
    if (label) {
      label.textContent = text;
    }
  };

  const updateSyncLabel = (text: string, tone: SyncIndicatorTone = 'neutral') => {
    mount.dataset.syncTone = tone;
    if (syncLabel) {
      syncLabel.textContent = text;
    }
  };

  const setPanelVisible = (visible: boolean) => {
    const nextVisible = visible && Boolean(context.workspaceId || context.standaloneReady);
    panel.dataset.visible = String(nextVisible);
    if (!nextVisible) {
      lastTooltipHtml = null;
    }

    if (nextVisible) {
      applyPanelPlacement();
    }
  };

  const renderTooltip = (spec: ContentTooltipSpec) => {
    const html = renderContentTooltipHtml(spec);
    if (
      panel.dataset.mode === 'tooltip' &&
      panel.dataset.visible === 'true' &&
      lastTooltipHtml === html
    ) {
      return;
    }

    panel.dataset.mode = 'tooltip';
    panel.innerHTML = html;
    lastTooltipHtml = html;
    setPanelVisible(true);
  };

  const renderStandaloneTooltip = () => {
    renderTooltip(
      getStandaloneTooltipSpec({
        globalSyncEnabled: context.globalSyncEnabled,
        canStartNewSet: context.canStartNewSet,
        standaloneCreateSetEnabled: context.standaloneCreateSetEnabled,
        standaloneFanOutTargetCount: context.standaloneFanOutTargetCount,
        toggleShortcutKeys: formatBindingKeys(context.shortcuts.togglePageParticipation),
      }),
    );
  };

  const renderPanel = (response: WorkspaceContextResponseMessage | null) => {
    const workspaceSummary = response?.workspaceSummary;
    if (!workspaceSummary || !context.workspaceId) {
      if (context.standaloneReady && !context.workspaceId) {
        renderStandaloneTooltip();
        return;
      }

      panel.innerHTML = '';
      panel.dataset.mode = '';
      setPanelVisible(false);
      return;
    }

    panel.dataset.mode = '';
    lastTooltipHtml = null;
    const visibleProviders = getVisibleWorkspaceProviders(workspaceSummary.workspace);
    panel.innerHTML = renderWorkspacePanelHtml({
      response,
      currentProvider: adapter.name,
      visibleProviders,
      toggleShortcutKeys: formatBindingKeys(context.shortcuts.togglePageParticipation),
      previousShortcutKeys: formatBindingKeys(context.shortcuts.previousProviderTab),
      nextShortcutKeys: formatBindingKeys(context.shortcuts.nextProviderTab),
    });
  };

  const dragController = createUiDragController({
    shell,
    mount,
    getMountSize,
    getViewportSize,
    onDragStart: closePanel,
    onDragMove: applyMountPixels,
    onDragCommit() {
      placementGeneration += 1;
      void persistCurrentPlacement();
    },
  });

  const refreshLayout = () => {
    if (dragController.isMoving()) {
      return;
    }

    applyPlacement();
  };

  const setProviderToggleBusy = (busy: boolean) => {
    providerToggleBusy = busy;
    mount.dataset.busy = String(busy);
    panel
      .querySelectorAll<HTMLButtonElement>('.ask-em-panel-switch')
      .forEach((toggle) => (toggle.dataset.busy = String(busy)));
  };

  const toggleCurrentProvider = async () => {
    if (!context.workspaceId || providerToggleBusy) {
      return;
    }

    const nextEnabled = !context.providerEnabled;
    setProviderToggleBusy(true);

    try {
      await handlers.onWorkspaceProviderToggle(adapter.name, nextEnabled);
      context.providerEnabled = nextEnabled;
      mount.dataset.providerEnabled = String(nextEnabled);
      await refreshPanel();
      refreshLayout();
    } finally {
      setProviderToggleBusy(false);
    }
  };

  const toggleStandaloneSetCreation = async () => {
    if (providerToggleBusy || !context.globalSyncEnabled || !context.canStartNewSet) {
      return;
    }

    const nextEnabled = !context.standaloneCreateSetEnabled;
    setProviderToggleBusy(true);

    try {
      await handlers.onStandaloneSetCreationToggle(nextEnabled);
      refreshLayout();

      if (panel.dataset.visible === 'true' && panel.dataset.mode === 'tooltip') {
        renderStandaloneTooltip();
      }
    } finally {
      setProviderToggleBusy(false);
    }
  };

  const refreshPanel = async () => {
    if (!context.workspaceId) {
      renderPanel(null);
      return;
    }

    const response = await handlers.loadWorkspaceContext(context.workspaceId);
    if (!response?.workspaceSummary) {
      await handlers.onRefreshContext();
      renderPanel(null);
      return;
    }

    context.globalSyncEnabled = response.globalSyncEnabled;
    mount.dataset.globalSyncEnabled = String(context.globalSyncEnabled);
    renderPanel(response);
    applyPanelPlacement();
  };

  const openPanel = async (pin = false) => {
    if (!context.workspaceId) {
      return;
    }

    if (pin) {
      panelPinned = true;
    }

    await refreshPanel();
    setPanelVisible(true);
  };

  const handleMountClick = (event: MouseEvent) => {
    if (mount.dataset.interactive !== 'true' || dragController.isClickSuppressed()) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    if (!context.workspaceId && context.standaloneReady) {
      void toggleStandaloneSetCreation();
      return;
    }

    if (panelPinned) {
      closePanel();
      return;
    }

    void openPanel(true);
  };
  mount.addEventListener('click', handleMountClick);

  const handleMountMouseEnter = () => {
    if (dragController.isActive() || panelPinned || (!context.workspaceId && !context.standaloneReady)) {
      return;
    }

    if (context.workspaceId) {
      renderTooltip({
        message: 'Click to manage set.',
      });
      return;
    }

    renderStandaloneTooltip();
  };
  mount.addEventListener('mouseenter', handleMountMouseEnter);

  const handleMountMouseLeave = () => {
    if (!panelPinned) {
      setPanelVisible(false);
    }
  };
  mount.addEventListener('mouseleave', handleMountMouseLeave);

  const handlePanelClick = (event: MouseEvent) => {
    const toggle = (event.target as HTMLElement).closest<HTMLButtonElement>('.ask-em-panel-switch');
    if (!toggle || !context.workspaceId) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    if (providerToggleBusy || toggle.dataset.busy === 'true') {
      return;
    }

    const isAllProvidersToggle = toggle.dataset.allProviders === 'true';
    const providers = isAllProvidersToggle
      ? Array.from(panel.querySelectorAll<HTMLButtonElement>('.ask-em-panel-switch[data-provider]'))
          .map((providerToggle) => providerToggle.dataset.provider)
          .filter((provider): provider is Provider => Boolean(provider))
      : [toggle.dataset.provider as Provider];
    const nextEnabled = toggle.dataset.enabled !== 'true';
    setProviderToggleBusy(true);

    const togglePromise = isAllProvidersToggle
      ? handlers.onWorkspaceProvidersToggle(providers, nextEnabled)
      : handlers.onWorkspaceProviderToggle(providers[0], nextEnabled);

    void togglePromise
      .then(async () => {
        if (providers.includes(adapter.name)) {
          context.providerEnabled = nextEnabled;
          mount.dataset.providerEnabled = String(nextEnabled);
        }
        await refreshPanel();
        if (!isAllProvidersToggle && providers.includes(adapter.name)) {
          updateSyncLabel(nextEnabled ? 'Ready for next prompt' : 'This tab is paused');
        }
        refreshLayout();
      })
      .finally(() => {
        setProviderToggleBusy(false);
      });
  };
  panel.addEventListener('click', handlePanelClick);

  const handleDocumentPointerDown = (event: PointerEvent) => {
    if (!panelPinned) {
      return;
    }

    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const target = event.target as Node | null;
    const insideUi =
      path.length > 0
        ? path.includes(mount) || path.includes(panel)
        : Boolean(target && (mount.contains(target) || panel.contains(target)));

    if (!insideUi) {
      closePanel();
    }
  };
  document.addEventListener('pointerdown', handleDocumentPointerDown);

  const handleDocumentKeyDown = (event: KeyboardEvent) => {
    const switchDirection = matchesShortcut(event, context.shortcuts.previousProviderTab)
      ? 'previous'
      : matchesShortcut(event, context.shortcuts.nextProviderTab)
        ? 'next'
        : null;

    if (switchDirection && context.workspaceId) {
      event.preventDefault();
      event.stopPropagation();
      void handlers.onProviderTabSwitch(switchDirection).then((response) => {
        if (response?.switched === false && response.reason) {
          updateSyncLabel(response.reason, 'neutral');
          refreshLayout();
        }
      });
      return;
    }

    if (!matchesShortcut(event, context.shortcuts.togglePageParticipation)) {
      return;
    }

    if (context.workspaceId) {
      event.preventDefault();
      event.stopPropagation();
      void toggleCurrentProvider();
      return;
    }

    if (context.standaloneReady) {
      event.preventDefault();
      event.stopPropagation();
      void toggleStandaloneSetCreation();
    }
  };
  document.addEventListener('keydown', handleDocumentKeyDown);

  const handleWindowResize = () => {
    applyPlacement();
  };
  window.addEventListener('resize', handleWindowResize);

  applyPlacement();
  const initialPlacementGeneration = placementGeneration;
  void loadIndicatorPlacement(adapter.name).then((savedPlacement) => {
    if (destroyed || placementGeneration !== initialPlacementGeneration || !savedPlacement) {
      return;
    }

    currentPlacement = savedPlacement;
    applyPlacement();
  });

  return {
    setVisible(visible: boolean) {
      mount.dataset.visible = String(visible);
      if (!visible) {
        closePanel();
        return;
      }

      refreshLayout();
    },
    setState(state: UiState, labelText?: string) {
      mount.dataset.state = state;
      if (labelText !== undefined) {
        updateLabel(labelText);
      }

      refreshLayout();
    },
    setSyncStatus(text: string, tone: SyncIndicatorTone = 'neutral') {
      updateSyncLabel(text, tone);
      refreshLayout();
    },
    setAlertLevel(level: IndicatorAlertLevel) {
      mount.dataset.alertLevel = level;
    },
    showToast: toastController.show,
    setContext(nextContext: UiContext) {
      context.workspaceId = nextContext.workspaceId;
      context.providerEnabled = nextContext.providerEnabled;
      context.globalSyncEnabled = nextContext.globalSyncEnabled;
      context.standaloneReady = nextContext.standaloneReady;
      context.standaloneCreateSetEnabled = nextContext.standaloneCreateSetEnabled;
      context.standaloneFanOutTargetCount = nextContext.standaloneFanOutTargetCount;
      context.canStartNewSet = nextContext.canStartNewSet;
      context.shortcuts = resolveShortcutConfig(nextContext.shortcuts);
      mount.dataset.providerEnabled = String(nextContext.providerEnabled);
      mount.dataset.globalSyncEnabled = String(nextContext.globalSyncEnabled);
      mount.dataset.standaloneCreateSetEnabled = String(
        nextContext.workspaceId ? true : nextContext.standaloneCreateSetEnabled,
      );
      mount.dataset.interactive = String(Boolean(nextContext.workspaceId || nextContext.standaloneReady));

      if (!nextContext.workspaceId && !nextContext.standaloneReady) {
        closePanel();
        panel.innerHTML = '';
        panel.dataset.mode = '';
      }

      refreshLayout();
    },
    async resetPosition() {
      await resetPosition();
    },
    destroy() {
      if (destroyed) {
        return;
      }
      destroyed = true;

      dragController.destroy();
      toastController.destroy();
      mount.removeEventListener('click', handleMountClick);
      mount.removeEventListener('mouseenter', handleMountMouseEnter);
      mount.removeEventListener('mouseleave', handleMountMouseLeave);
      panel.removeEventListener('click', handlePanelClick);
      document.removeEventListener('pointerdown', handleDocumentPointerDown);
      document.removeEventListener('keydown', handleDocumentKeyDown);
      window.removeEventListener('resize', handleWindowResize);
      shell.remove();
    },
  };
}
