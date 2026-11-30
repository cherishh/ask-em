export type ProviderUploadCapabilitySpec = {
  maxFiles: number;
} | null;

// Temporary product switch for Kimi image/file fan-out.
//
// Known issues while this is enabled:
// 1. A ready image or same-named file already present in the target composer can
//    make the attachment-presence delta stay at zero until delivery times out.
// 2. A restored attachment-only source draft has no captured bytes or prompt
//    text, so submit-controller returns before showing the skipped-sync warning.
export const KIMI_ATTACHMENT_FANOUT_ENABLED = false;

export const PROVIDER_DEFINITIONS = [
  {
    id: 'claude',
    label: 'Claude',
    origin: 'https://claude.ai',
    matches: ['*://claude.ai/*'],
    hostPermission: 'https://claude.ai/*',
    uploadCapability: { maxFiles: 20 } as ProviderUploadCapabilitySpec,
    usesTransientFileInputHook: false,
  },
  {
    id: 'chatgpt',
    label: 'ChatGPT',
    origin: 'https://chatgpt.com',
    matches: ['*://chatgpt.com/*'],
    hostPermission: 'https://chatgpt.com/*',
    uploadCapability: { maxFiles: 20 } as ProviderUploadCapabilitySpec,
    usesTransientFileInputHook: false,
  },
  {
    id: 'gemini',
    label: 'Gemini',
    origin: 'https://gemini.google.com',
    matches: ['*://gemini.google.com/*'],
    hostPermission: 'https://gemini.google.com/*',
    uploadCapability: { maxFiles: 10 } as ProviderUploadCapabilitySpec,
    usesTransientFileInputHook: true,
  },
  {
    id: 'kimi',
    label: 'Kimi',
    origin: 'https://www.kimi.com',
    matches: ['*://www.kimi.com/*'],
    hostPermission: 'https://www.kimi.com/*',
    uploadCapability: { maxFiles: KIMI_ATTACHMENT_FANOUT_ENABLED ? 20 : 0 } as ProviderUploadCapabilitySpec,
    usesTransientFileInputHook: false,
  },
  {
    id: 'grok',
    label: 'Grok',
    origin: 'https://grok.com',
    matches: ['*://grok.com/*'],
    hostPermission: 'https://grok.com/*',
    // Grok web accepts larger batches; ask'em's own transport caps a submit at 20 files.
    uploadCapability: { maxFiles: 20 } as ProviderUploadCapabilitySpec,
    usesTransientFileInputHook: false,
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    origin: 'https://chat.deepseek.com',
    matches: ['*://chat.deepseek.com/*'],
    hostPermission: 'https://chat.deepseek.com/*',
    uploadCapability: { maxFiles: 10 } as ProviderUploadCapabilitySpec,
    usesTransientFileInputHook: false,
  },
  {
    id: 'manus',
    label: 'Manus',
    origin: 'https://manus.im',
    matches: ['*://manus.im/*'],
    hostPermission: 'https://manus.im/*',
    // Manus free plan renders a multiple file input, but rejects batches with an upgrade modal.
    uploadCapability: { maxFiles: 1 } as ProviderUploadCapabilitySpec,
    usesTransientFileInputHook: true,
  },
] as const;

export type ProviderDefinition = (typeof PROVIDER_DEFINITIONS)[number];
export type Provider = ProviderDefinition['id'];

export const ALL_PROVIDERS: Provider[] = PROVIDER_DEFINITIONS.map((provider) => provider.id);

export const PROVIDER_BY_ID: Record<Provider, ProviderDefinition> = Object.fromEntries(
  PROVIDER_DEFINITIONS.map((provider) => [provider.id, provider]),
) as Record<Provider, ProviderDefinition>;

export const PROVIDER_LABELS: Record<Provider, string> = Object.fromEntries(
  PROVIDER_DEFINITIONS.map((provider) => [provider.id, provider.label]),
) as Record<Provider, string>;

export const PROVIDER_HOST_PERMISSIONS: string[] = PROVIDER_DEFINITIONS.map(
  (provider) => provider.hostPermission,
);

export const PROVIDER_UPLOAD_CAPABILITIES: Record<Provider, ProviderUploadCapabilitySpec> =
  Object.fromEntries(
    PROVIDER_DEFINITIONS.map((provider) => [provider.id, provider.uploadCapability]),
  ) as Record<Provider, ProviderUploadCapabilitySpec>;

export const TRANSIENT_FILE_INPUT_PROVIDERS: Provider[] = PROVIDER_DEFINITIONS.filter(
  (provider) => provider.usesTransientFileInputHook,
).map((provider) => provider.id);
