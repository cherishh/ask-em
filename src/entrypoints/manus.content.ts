import { manusAdapter } from '../adapters/manus';
import { createProviderContentScript } from '../content/provider-content-script';

export default createProviderContentScript(manusAdapter);
