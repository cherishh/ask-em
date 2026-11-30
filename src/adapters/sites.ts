import { ALL_PROVIDERS, PROVIDER_BY_ID, type Provider } from '../runtime/protocol';

export interface SiteInfo {
  name: Provider;
  origin: string;
  matches: string[];
  isBlankChatUrl(url: string): boolean;
  extractSessionId(url: string): string | null;
}

type SiteRoutingRules = Pick<SiteInfo, 'isBlankChatUrl' | 'extractSessionId'>;

const SITE_ROUTING_BY_PROVIDER: Record<Provider, SiteRoutingRules> = {
  claude: {
    isBlankChatUrl(url) {
      const pathname = new URL(url).pathname;
      return pathname === '/' || pathname.startsWith('/new');
    },
    extractSessionId(url) {
      return extractLastPathSegment(url, '/chat/');
    },
  },
  chatgpt: {
    isBlankChatUrl(url) {
      const pathname = new URL(url).pathname;
      const sessionId = extractLastPathSegment(url, '/c/');
      return pathname === '/' || pathname === '/c' || isChatgptProvisionalSessionId(sessionId);
    },
    extractSessionId(url) {
      const sessionId = extractLastPathSegment(url, '/c/');
      return isChatgptProvisionalSessionId(sessionId) ? null : sessionId;
    },
  },
  gemini: {
    isBlankChatUrl(url) {
      return new URL(url).pathname === '/app';
    },
    extractSessionId(url) {
      return extractLastPathSegment(url, '/app/');
    },
  },
  kimi: {
    isBlankChatUrl(url) {
      const pathname = new URL(url).pathname;
      return pathname === '/' || pathname === '/chat' || pathname === '/chat/';
    },
    extractSessionId(url) {
      const sessionId = extractLastPathSegment(url, '/chat/');
      return sessionId === 'history' ? null : sessionId;
    },
  },
  deepseek: {
    isBlankChatUrl(url) {
      const pathname = new URL(url).pathname;
      return pathname === '/' || pathname.startsWith('/new');
    },
    extractSessionId(url) {
      return extractLastPathSegment(url, '/a/chat/s/');
    },
  },
  manus: {
    isBlankChatUrl(url) {
      const pathname = new URL(url).pathname;
      return pathname === '/' || pathname === '/app' || pathname === '/app/';
    },
    extractSessionId(url) {
      return extractLastPathSegment(url, '/app/');
    },
  },
  grok: {
    isBlankChatUrl(url) {
      const pathname = new URL(url).pathname;
      return pathname === '/' || pathname === '/c' || pathname === '/c/';
    },
    extractSessionId(url) {
      return extractLastPathSegment(url, '/c/');
    },
  },
};

const SITE_INFO_BY_PROVIDER: Record<Provider, SiteInfo> = Object.fromEntries(
  ALL_PROVIDERS.map((provider) => {
    const metadata = PROVIDER_BY_ID[provider];
    const routing = SITE_ROUTING_BY_PROVIDER[provider];

    return [
      provider,
      {
        name: provider,
        origin: metadata.origin,
        matches: [...metadata.matches],
        isBlankChatUrl: routing.isBlankChatUrl,
        extractSessionId: routing.extractSessionId,
      },
    ];
  }),
) as Record<Provider, SiteInfo>;

export const SUPPORTED_SITES: SiteInfo[] = ALL_PROVIDERS.map(
  (provider) => SITE_INFO_BY_PROVIDER[provider],
);

function isChatgptProvisionalSessionId(sessionId: string | null): boolean {
  if (!sessionId) {
    return false;
  }

  try {
    return decodeURIComponent(sessionId).startsWith('local-chatgpt:');
  } catch {
    return sessionId.startsWith('local-chatgpt:');
  }
}

function extractLastPathSegment(url: string, prefix: string): string | null {
  try {
    const pathname = new URL(url).pathname;

    if (!pathname.startsWith(prefix)) {
      return null;
    }

    const value = pathname.slice(prefix.length).split('/')[0];
    return value || null;
  } catch {
    return null;
  }
}

export function getSiteInfo(url: string): SiteInfo | null {
  try {
    const origin = new URL(url).origin;
    return SUPPORTED_SITES.find((site) => site.origin === origin) ?? null;
  } catch {
    return null;
  }
}

export function getSiteInfoByProvider(provider: Provider): SiteInfo {
  const siteInfo = SITE_INFO_BY_PROVIDER[provider];

  if (!siteInfo) {
    throw new Error(`Unknown provider: ${provider}`);
  }

  return siteInfo;
}

export function isSupportedOrigin(url: string): boolean {
  return getSiteInfo(url) !== null;
}
