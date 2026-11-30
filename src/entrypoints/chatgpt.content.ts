import { chatgptAdapter } from '../adapters/chatgpt';
import { createProviderContentScript } from '../content/provider-content-script';

export default createProviderContentScript(chatgptAdapter);
