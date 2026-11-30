import {
  KIMI_ATTACHMENT_FANOUT_ENABLED,
  PROVIDER_UPLOAD_CAPABILITIES,
} from './providers';
import type { AttachmentRef, Provider } from './types';

export { KIMI_ATTACHMENT_FANOUT_ENABLED, PROVIDER_UPLOAD_CAPABILITIES };

export function getProviderDeliveryAttachments<T extends AttachmentRef>(
  provider: Provider,
  attachments: T[],
): T[] {
  return PROVIDER_UPLOAD_CAPABILITIES[provider]?.maxFiles === 0
    ? []
    : attachments;
}

export function getAttachmentExtension(name: string): string | null {
  const lastSegment = name.trim().split(/[\\/]/).at(-1) ?? '';
  const dotIndex = lastSegment.lastIndexOf('.');

  if (dotIndex <= 0 || dotIndex === lastSegment.length - 1) {
    return null;
  }

  return lastSegment.slice(dotIndex + 1).toLowerCase();
}
