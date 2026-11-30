import { claudeAdapter } from '../adapters/claude';
import { createProviderContentScript } from '../content/provider-content-script';

export default createProviderContentScript(claudeAdapter);
