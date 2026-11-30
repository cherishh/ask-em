import { geminiAdapter } from '../adapters/gemini';
import { createProviderContentScript } from '../content/provider-content-script';

export default createProviderContentScript(geminiAdapter);
