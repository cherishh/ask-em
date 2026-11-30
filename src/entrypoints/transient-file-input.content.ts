import { getSiteInfoByProvider } from '../adapters/sites';
import { installTransientFileInputHook } from '../content/transient-file-input-main';
import { TRANSIENT_FILE_INPUT_PROVIDERS } from '../runtime/protocol';

const matches = Array.from(
  new Set(TRANSIENT_FILE_INPUT_PROVIDERS.flatMap((provider) => getSiteInfoByProvider(provider).matches)),
);

export default defineContentScript({
  matches,
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    installTransientFileInputHook();
  },
});
