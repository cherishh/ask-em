import type { AttachmentRef } from '../runtime/protocol';
import { isVisible, normalizeWhitespace } from './dom';

const ATTACHMENT_LABEL_SELECTORS = [
  '[data-testid*="attachment" i]',
  '[data-testid*="file" i]',
  '[aria-label*="attachment" i]',
  '[aria-label*="file" i]',
  '[class*="attachment" i]',
  '[class*="file" i]',
];

export function getElementAccessibleText(element: HTMLElement): string {
  return normalizeWhitespace(
    [
      element.getAttribute('aria-label'),
      element.getAttribute('title'),
      element.innerText || element.textContent,
    ]
      .filter(Boolean)
      .join(' '),
  );
}

export function compactAttachmentText(value: string): string {
  return normalizeWhitespace(value).replace(/\s+/g, '').toLowerCase();
}

export function containsCapturedAttachmentName(
  text: string,
  capturedAttachments: AttachmentRef[],
): boolean {
  const compactText = compactAttachmentText(text);
  return capturedAttachments.some((attachment) => {
    const compactName = compactAttachmentText(attachment.name);
    return compactName.length > 0 && compactText.includes(compactName);
  });
}

export function isDeferredSubmitLabelOnly(text: string): boolean {
  return /^(you said|user said|你说|你发送了)[:：]?$/i.test(
    normalizeWhitespace(text),
  );
}

export function findGenericAttachmentSnapshotLabels(
  container: ParentNode,
  capturedAttachments: AttachmentRef[],
): string[] {
  if (!(container instanceof Element || container instanceof Document)) {
    return [];
  }

  const candidates = ATTACHMENT_LABEL_SELECTORS.flatMap((selector) =>
    Array.from(container.querySelectorAll<HTMLElement>(selector)),
  )
    .filter((element, index, elements) => elements.indexOf(element) === index)
    .filter(isVisible)
    .filter((element) =>
      containsCapturedAttachmentName(
        getElementAccessibleText(element),
        capturedAttachments,
      ),
    );

  return candidates
    .filter(
      (candidate) =>
        !candidates.some(
          (other) => other !== candidate && candidate.contains(other),
        ),
    )
    .map(getElementAccessibleText)
    .filter(Boolean);
}

export function getAttachmentSnapshotContainer(
  composer: HTMLElement | null,
  sendButton: HTMLElement | null,
): ParentNode {
  const form = composer?.closest('form') ?? sendButton?.closest('form') ?? null;
  if (form) {
    return form;
  }

  return (
    composer?.parentElement?.parentElement?.parentElement ??
    composer?.parentElement?.parentElement ??
    sendButton?.parentElement?.parentElement ??
    document
  );
}
