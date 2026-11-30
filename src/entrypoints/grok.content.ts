import { grokAdapter } from '../adapters/grok';
import { createProviderContentScript } from '../content/provider-content-script';

export default createProviderContentScript(grokAdapter);
