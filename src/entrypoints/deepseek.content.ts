import { deepseekAdapter } from '../adapters/deepseek';
import { createProviderContentScript } from '../content/provider-content-script';

export default createProviderContentScript(deepseekAdapter);
