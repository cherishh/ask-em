import type { ShortcutConfig } from './shortcuts';
import type {
  AttachmentRef,
  DebugLogEntry,
  DefaultEnabledProviders,
  PageKind,
  PageState,
  Provider,
  WorkspaceIssue,
  WorkspaceSummary,
} from './types';

export type HelloMessage = {
  type: 'HELLO';
  provider: Provider;
  currentUrl: string;
  sessionId: string | null;
  pageState: PageState;
  pageKind: PageKind;
};

export type HeartbeatMessage = {
  type: 'HEARTBEAT';
  provider: Provider;
  currentUrl: string;
  sessionId: string | null;
  pageState: PageState;
  pageKind: PageKind;
  timestamp: number;
};

export type UserSubmitMessage = {
  type: 'USER_SUBMIT';
  provider: Provider;
  currentUrl: string;
  sessionId: string | null;
  pageKind: PageKind;
  allowNewSetCreation: boolean;
  content: string;
  attachments: AttachmentRef[];
  submitId: string;
  timestamp: number;
};

export type DeliverPromptMessage = {
  type: 'DELIVER_PROMPT';
  workspaceId: string;
  provider: Provider;
  content: string;
  attachments: AttachmentRef[];
  expectedSessionId: string | null;
  expectedUrl: string | null;
  timestamp: number;
};

export type AttachmentCreateMessage = {
  type: 'ATTACHMENT_CREATE';
  submitId: string;
  id: string;
  name: string;
  mime: string;
  size: number;
};

export type AttachmentAppendChunkMessage = {
  type: 'ATTACHMENT_APPEND_CHUNK';
  submitId: string;
  attachmentId: string;
  offset: number;
  chunkBase64: string;
};

export type AttachmentFinalizeMessage = {
  type: 'ATTACHMENT_FINALIZE';
  submitId: string;
  attachmentId: string;
};

export type AttachmentReadChunkMessage = {
  type: 'ATTACHMENT_READ_CHUNK';
  attachmentId: string;
  offset: number;
  maxBytes: number;
};

export type AttachmentAbortMessage =
  | {
      type: 'ATTACHMENT_ABORT';
      submitId: string;
      ids?: never;
    }
  | {
      type: 'ATTACHMENT_ABORT';
      submitId?: never;
      ids: string[];
    };

export type AttachmentReadChunkResponse = {
  attachmentId: string;
  offset: number;
  nextOffset: number;
  chunkBase64: string;
  done: boolean;
};

export type ProviderDeliveryResult = {
  provider: Provider;
  ok: boolean;
  accepted?: boolean;
  confirmed?: boolean;
  blocked?: boolean;
  reason?: string;
  issueCode?: WorkspaceIssue;
  skippedAttachmentCount?: number;
};

export type SyncProgressMessage = {
  type: 'SYNC_PROGRESS';
  workspaceId: string;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
};

export type PingMessage = {
  type: 'PING';
};

export type PingResponseMessage = {
  type: 'PING_RESPONSE';
  provider: Provider;
  currentUrl: string;
  sessionId: string | null;
  pageState: PageState;
  pageKind: PageKind;
};

export type GetStatusMessage = {
  type: 'GET_STATUS';
};

export type StatusResponseMessage = {
  type: 'STATUS_RESPONSE';
  globalSyncEnabled: boolean;
  autoSyncNewChatsEnabled: boolean;
  pauseAfterFirstFanOutEnabled: boolean;
  debugLoggingEnabled: boolean;
  showDiagnostics: boolean;
  closeTabsOnDeleteSet: boolean;
  workspaceLimit: number;
  defaultEnabledProviders: DefaultEnabledProviders;
  defaultFanOutProviders?: Provider[] | null;
  popupProviderOrder?: Provider[];
  shortcuts: ShortcutConfig;
  workspaces: WorkspaceSummary[];
  recentLogs: DebugLogEntry[];
};

export type GetDebugLogsMessage = {
  type: 'GET_DEBUG_LOGS';
};

export type GetWorkspaceContextMessage = {
  type: 'GET_WORKSPACE_CONTEXT';
  workspaceId: string;
};

export type WorkspaceContextResponseMessage = {
  type: 'WORKSPACE_CONTEXT_RESPONSE';
  globalSyncEnabled: boolean;
  autoSyncNewChatsEnabled: boolean;
  workspaceSummary: WorkspaceSummary | null;
};

export type DebugLogsResponseMessage = {
  type: 'DEBUG_LOGS_RESPONSE';
  logs: DebugLogEntry[];
};

export type ClearDebugLogsMessage = {
  type: 'CLEAR_DEBUG_LOGS';
};

export type ClearWorkspaceMessage = {
  type: 'CLEAR_WORKSPACE';
  workspaceId: string;
};

export type ClearWorkspaceProviderMessage = {
  type: 'CLEAR_WORKSPACE_PROVIDER';
  workspaceId: string;
  provider: Provider;
};

export type SetDefaultEnabledProvidersMessage = {
  type: 'SET_DEFAULT_ENABLED_PROVIDERS';
  providers: Provider[];
};

export type SetDefaultFanOutProvidersMessage = {
  type: 'SET_DEFAULT_FAN_OUT_PROVIDERS';
  providers: Provider[] | null;
};

export type SetPopupProviderOrderMessage = {
  type: 'SET_POPUP_PROVIDER_ORDER';
  providers: Provider[];
};

export type SetWorkspaceProviderEnabledMessage = {
  type: 'SET_WORKSPACE_PROVIDER_ENABLED';
  workspaceId: string;
  provider: Provider;
  enabled: boolean;
};

export type SetWorkspaceProvidersEnabledMessage = {
  type: 'SET_WORKSPACE_PROVIDERS_ENABLED';
  workspaceId: string;
  providers: Provider[];
  enabled: boolean;
};

export type SetDebugLoggingEnabledMessage = {
  type: 'SET_DEBUG_LOGGING_ENABLED';
  enabled: boolean;
};

export type SetShowDiagnosticsMessage = {
  type: 'SET_SHOW_DIAGNOSTICS';
  enabled: boolean;
};

export type SetCloseTabsOnDeleteSetMessage = {
  type: 'SET_CLOSE_TABS_ON_DELETE_SET';
  enabled: boolean;
};

export type SetGlobalSyncEnabledMessage = {
  type: 'SET_GLOBAL_SYNC_ENABLED';
  enabled: boolean;
};

export type SetAutoSyncNewChatsEnabledMessage = {
  type: 'SET_AUTO_SYNC_NEW_CHATS_ENABLED';
  enabled: boolean;
};

export type SetPauseAfterFirstFanOutEnabledMessage = {
  type: 'SET_PAUSE_AFTER_FIRST_FAN_OUT_ENABLED';
  enabled: boolean;
};

export type SetShortcutsMessage = {
  type: 'SET_SHORTCUTS';
  shortcuts: ShortcutConfig;
};

export type SwitchProviderTabMessage = {
  type: 'SWITCH_PROVIDER_TAB';
  provider: Provider;
  direction: 'next' | 'previous';
};

export type DebugLogMessage = {
  type: 'LOG_DEBUG';
  level: DebugLogEntry['level'];
  scope: DebugLogEntry['scope'];
  provider?: Provider;
  workspaceId?: string;
  message: string;
  detail?: string;
};

export type RefreshContentContextMessage = {
  type: 'REFRESH_CONTENT_CONTEXT';
};

export type ResetIndicatorPositionMessage = {
  type: 'RESET_INDICATOR_POSITION';
};

export type ResetIndicatorPositionsMessage = {
  type: 'RESET_INDICATOR_POSITIONS';
};

export type ClearPersistentStorageMessage = {
  type: 'CLEAR_PERSISTENT_STORAGE';
};

// Messages sent from content scripts or the popup to the background service worker.
export type BackgroundRequestMessage =
  | HelloMessage
  | HeartbeatMessage
  | UserSubmitMessage
  | AttachmentCreateMessage
  | AttachmentAppendChunkMessage
  | AttachmentFinalizeMessage
  | AttachmentReadChunkMessage
  | AttachmentAbortMessage
  | SwitchProviderTabMessage
  | GetStatusMessage
  | GetDebugLogsMessage
  | GetWorkspaceContextMessage
  | ClearWorkspaceMessage
  | ClearWorkspaceProviderMessage
  | ClearDebugLogsMessage
  | SetDefaultEnabledProvidersMessage
  | SetDefaultFanOutProvidersMessage
  | SetPopupProviderOrderMessage
  | SetWorkspaceProviderEnabledMessage
  | SetWorkspaceProvidersEnabledMessage
  | SetAutoSyncNewChatsEnabledMessage
  | SetPauseAfterFirstFanOutEnabledMessage
  | SetGlobalSyncEnabledMessage
  | SetShowDiagnosticsMessage
  | SetCloseTabsOnDeleteSetMessage
  | SetShortcutsMessage
  | SetDebugLoggingEnabledMessage
  | DebugLogMessage
  | ResetIndicatorPositionsMessage
  | ClearPersistentStorageMessage;

// Messages sent from the background service worker to provider content scripts.
export type ContentRequestMessage =
  | PingMessage
  | DeliverPromptMessage
  | SyncProgressMessage
  | RefreshContentContextMessage
  | ResetIndicatorPositionMessage;

// Structured response payloads carrying an explicit discriminant `type`.
export type RuntimeResponseMessage =
  | PingResponseMessage
  | DebugLogsResponseMessage
  | WorkspaceContextResponseMessage
  | StatusResponseMessage;

export type RuntimeMessage =
  | BackgroundRequestMessage
  | ContentRequestMessage
  | RuntimeResponseMessage;
