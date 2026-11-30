import '../styles/content-ui.css';
import { getSiteInfoByProvider } from '../adapters/sites';
import type { ProviderAdapter } from '../adapters/types';
import { bootstrapContentScript } from './bootstrap';

export function createProviderContentScript(adapter: ProviderAdapter) {
  const site = getSiteInfoByProvider(adapter.name);

  return defineContentScript({
    matches: site.matches,
    runAt: 'document_idle',
    cssInjectionMode: 'ui',
    async main(ctx) {
      const ui = await createShadowRootUi(ctx, {
        name: 'ask-em-ui',
        position: 'overlay',
        zIndex: 2147483647,
        onMount(container) {
          return bootstrapContentScript(adapter, { ctx, container });
        },
        onRemove(cleanup) {
          cleanup?.();
        },
      });

      ui.mount();
    },
  });
}
