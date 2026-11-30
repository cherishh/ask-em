const TOAST_VISIBLE_MS = 20_000;

export function createUiToastController(shell: HTMLDivElement) {
  let toast = shell.querySelector('.ask-em-toast') as HTMLDivElement | null;
  if (!toast) {
    toast = document.createElement('div');
    toast.className = 'ask-em-toast';
    toast.dataset.visible = 'false';
    toast.dataset.tone = 'neutral';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    shell.appendChild(toast);
  }

  let toastMessage = toast.querySelector('.ask-em-toast-message') as HTMLSpanElement | null;
  if (!toastMessage) {
    const existingText = toast.textContent ?? '';
    toast.textContent = '';
    toastMessage = document.createElement('span');
    toastMessage.className = 'ask-em-toast-message';
    toastMessage.textContent = existingText;
    toast.appendChild(toastMessage);
  }

  let toastCloseButton = toast.querySelector('.ask-em-toast-close') as HTMLButtonElement | null;
  if (!toastCloseButton) {
    toastCloseButton = document.createElement('button');
    toastCloseButton.type = 'button';
    toastCloseButton.className = 'ask-em-toast-close';
    toastCloseButton.setAttribute('aria-label', 'Close notification');
    toastCloseButton.textContent = 'x';
    toast.appendChild(toastCloseButton);
  }

  let toastTimer: number | null = null;

  const clearTimer = () => {
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer);
      toastTimer = null;
    }
  };

  const hide = () => {
    clearTimer();
    toast.dataset.visible = 'false';
  };

  const show = (message: string, tone: 'neutral' | 'warning' = 'neutral') => {
    clearTimer();
    toastMessage.textContent = message;
    toast.dataset.tone = tone;
    toast.dataset.visible = 'true';
    toastTimer = window.setTimeout(() => {
      hide();
    }, TOAST_VISIBLE_MS);
  };

  toastCloseButton.addEventListener('click', hide);

  return {
    show,
    hide,
    destroy() {
      clearTimer();
      toastCloseButton.removeEventListener('click', hide);
    },
  };
}
