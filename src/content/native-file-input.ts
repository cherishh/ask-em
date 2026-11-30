export function getPostMessageTargetOrigin(): string {
  return window.location.origin && window.location.origin !== 'null'
    ? window.location.origin
    : '*';
}

export function isSameWindowMessageEvent(event: MessageEvent): boolean {
  if (event.source !== null && event.source !== window) {
    return false;
  }

  if (
    event.origin &&
    window.location.origin &&
    window.location.origin !== 'null' &&
    event.origin !== window.location.origin
  ) {
    return false;
  }

  return true;
}

export function createFileList(files: File[]): FileList | File[] {
  if (typeof DataTransfer !== 'function') {
    return files;
  }

  const dataTransfer = new DataTransfer();
  for (const file of files) {
    dataTransfer.items.add(file);
  }

  return dataTransfer.files;
}

export function setNativeFileInputFiles(input: HTMLInputElement, files: File[]): void {
  const fileList = createFileList(files);

  try {
    input.files = fileList as FileList;
  } catch {
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: fileList,
    });
  }

  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
}
