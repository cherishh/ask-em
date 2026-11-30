import {
  ASK_EM_BRIDGE_SOURCE,
  ASK_EM_FILE_INPUT_DELIVERY_RESULT,
  ASK_EM_FILE_INPUT_TOKEN_ATTRIBUTE,
  type AskEmFileInputDeliveryMessage,
  type AskEmFileInputDeliveryResultMessage,
  type AskEmSerializedFile,
  isAskEmFileInputDeliveryMessage,
} from '../runtime/protocol';
import {
  getPostMessageTargetOrigin,
  isSameWindowMessageEvent,
  setNativeFileInputFiles,
} from './native-file-input';

type FileInputDeliveryBridgeState = {
  installed: boolean;
  listener: (event: MessageEvent) => void;
};

declare global {
  interface Window {
    __ASK_EM_FILE_INPUT_DELIVERY_BRIDGE__?: FileInputDeliveryBridgeState;
  }
}

function findTokenizedFileInput(inputToken: string): HTMLInputElement | null {
  return Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]'))
    .find((input) => input.getAttribute(ASK_EM_FILE_INPUT_TOKEN_ATTRIBUTE) === inputToken) ?? null;
}

function reconstructMainWorldFiles(files: AskEmSerializedFile[]): File[] {
  return files.map((file) => new File([file.bytes], file.name, {
    type: file.type,
    lastModified: file.lastModified,
  }));
}

function getDeliveryFiles(message: AskEmFileInputDeliveryMessage): File[] {
  return message.encoding === 'serialized'
    ? reconstructMainWorldFiles(message.files)
    : message.files;
}

function postResult(requestId: string, result: Omit<AskEmFileInputDeliveryResultMessage, 'source' | 'type' | 'requestId'>) {
  window.postMessage({
    source: ASK_EM_BRIDGE_SOURCE,
    type: ASK_EM_FILE_INPUT_DELIVERY_RESULT,
    requestId,
    ...result,
  } satisfies AskEmFileInputDeliveryResultMessage, getPostMessageTargetOrigin());
}

export function installFileInputDeliveryBridge(): () => void {
  const existing = window.__ASK_EM_FILE_INPUT_DELIVERY_BRIDGE__;
  if (existing?.installed) {
    return () => undefined;
  }

  const listener = (event: MessageEvent) => {
    if (!isSameWindowMessageEvent(event) || !isAskEmFileInputDeliveryMessage(event.data)) {
      return;
    }

    const input = findTokenizedFileInput(event.data.inputToken);
    if (!input) {
      postResult(event.data.requestId, {
        ok: false,
        error: 'upload input not found',
      });
      return;
    }

    try {
      setNativeFileInputFiles(input, getDeliveryFiles(event.data));
      postResult(event.data.requestId, { ok: true });
    } catch (error) {
      postResult(event.data.requestId, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const state: FileInputDeliveryBridgeState = {
    installed: true,
    listener,
  };
  window.__ASK_EM_FILE_INPUT_DELIVERY_BRIDGE__ = state;
  window.addEventListener('message', listener);

  return () => {
    if (window.__ASK_EM_FILE_INPUT_DELIVERY_BRIDGE__ !== state) {
      return;
    }

    window.removeEventListener('message', listener);
    state.installed = false;
    delete window.__ASK_EM_FILE_INPUT_DELIVERY_BRIDGE__;
  };
}
