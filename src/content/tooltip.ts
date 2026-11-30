export type ContentTooltipSpec = {
  message: string;
  secondaryHtml?: string;
};

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderContentTooltipHtml(spec: ContentTooltipSpec): string {
  return `
    <p class="ask-em-panel-note">${escapeHtml(spec.message)}</p>
    ${
      spec.secondaryHtml
        ? `<div class="ask-em-panel-tooltip-secondary">
            ${spec.secondaryHtml}
          </div>`
        : ''
    }
  `;
}
