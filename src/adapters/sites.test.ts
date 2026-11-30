import { describe, expect, it } from 'vitest';
import { getSiteInfo, getSiteInfoByProvider } from './sites';

describe('chatgpt site info', () => {
  it('keeps provisional local-chatgpt sessions on the new-chat surface', () => {
    const site = getSiteInfoByProvider('chatgpt');
    const encodedProvisionalUrl =
      'https://chatgpt.com/c/local-chatgpt%3A5537eba2-5408-44e2-bbe0-350a293462be';
    const rawProvisionalUrl =
      'https://chatgpt.com/c/local-chatgpt:5537eba2-5408-44e2-bbe0-350a293462be';

    expect(site.isBlankChatUrl('https://chatgpt.com/')).toBe(true);
    expect(site.isBlankChatUrl(encodedProvisionalUrl)).toBe(true);
    expect(site.extractSessionId(encodedProvisionalUrl)).toBeNull();
    expect(site.isBlankChatUrl(rawProvisionalUrl)).toBe(true);
    expect(site.extractSessionId(rawProvisionalUrl)).toBeNull();
  });

  it('extracts the canonical session after ChatGPT replaces a provisional session', () => {
    const site = getSiteInfoByProvider('chatgpt');
    const canonicalUrl = 'https://chatgpt.com/c/6b0ba318-64d4-83ea-a4fc-dc58ec98cbd5';

    expect(site.isBlankChatUrl(canonicalUrl)).toBe(false);
    expect(site.extractSessionId(canonicalUrl)).toBe('6b0ba318-64d4-83ea-a4fc-dc58ec98cbd5');
    expect(getSiteInfo(canonicalUrl)?.name).toBe('chatgpt');
  });
});

describe('manus site info', () => {
  it('treats /app as a blank chat url', () => {
    const site = getSiteInfoByProvider('manus');

    expect(site.isBlankChatUrl('https://manus.im/')).toBe(true);
    expect(site.isBlankChatUrl('https://manus.im/app')).toBe(true);
    expect(site.isBlankChatUrl('https://manus.im/app/')).toBe(true);
    expect(site.isBlankChatUrl('https://manus.im/app/WtMh6KGvNUEHcW7ctGo2Ko')).toBe(false);
  });

  it('extracts a session id from /app/:id urls', () => {
    const site = getSiteInfoByProvider('manus');

    expect(site.extractSessionId('https://manus.im/app/WtMh6KGvNUEHcW7ctGo2Ko')).toBe(
      'WtMh6KGvNUEHcW7ctGo2Ko',
    );
    expect(site.extractSessionId('https://manus.im/app')).toBeNull();
  });

  it('recognizes manus origins', () => {
    expect(getSiteInfo('https://manus.im/app')?.name).toBe('manus');
  });
});

describe('grok site info', () => {
  it('distinguishes blank chat routes from conversation routes', () => {
    const site = getSiteInfoByProvider('grok');

    expect(site.isBlankChatUrl('https://grok.com/')).toBe(true);
    expect(site.isBlankChatUrl('https://grok.com/c')).toBe(true);
    expect(site.isBlankChatUrl('https://grok.com/c/')).toBe(true);
    expect(site.isBlankChatUrl('https://grok.com/c/conversation-id')).toBe(false);
  });

  it('extracts conversation ids and recognizes the Grok origin', () => {
    const site = getSiteInfoByProvider('grok');

    expect(site.extractSessionId('https://grok.com/c/conversation-id?rid=request-id')).toBe(
      'conversation-id',
    );
    expect(site.extractSessionId('https://grok.com/c')).toBeNull();
    expect(getSiteInfo('https://grok.com/')?.name).toBe('grok');
  });
});

describe('kimi site info', () => {
  it('distinguishes blank chat routes from conversation routes', () => {
    const site = getSiteInfoByProvider('kimi');

    expect(site.isBlankChatUrl('https://www.kimi.com/')).toBe(true);
    expect(site.isBlankChatUrl('https://www.kimi.com/chat')).toBe(true);
    expect(site.isBlankChatUrl('https://www.kimi.com/chat/conversation-id')).toBe(false);
  });

  it('extracts conversation ids without treating history as a session', () => {
    const site = getSiteInfoByProvider('kimi');

    expect(site.extractSessionId('https://www.kimi.com/chat/conversation-id?chat_enter_method=history')).toBe(
      'conversation-id',
    );
    expect(site.extractSessionId('https://www.kimi.com/chat/history')).toBeNull();
    expect(getSiteInfo('https://www.kimi.com/')?.name).toBe('kimi');
  });
});
