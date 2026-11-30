import { kimiAdapter } from '../adapters/kimi';
import { createProviderContentScript } from '../content/provider-content-script';

export default createProviderContentScript(kimiAdapter);
