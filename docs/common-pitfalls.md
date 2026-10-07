last modified: 2026-10-07 +08

# Common Pitfalls

## Popup polling must be silent

`refresh()` takes `{ silent?: boolean }`. Polling and side-effects must use `silent: true` — otherwise popup refreshes briefly flip `loading` and any `disabled={loading}` control flickers.

## Provider selectors break silently

Provider sites change their composer markup without notice. When that happens, the adapter never
finds a composer, the page stays `not-ready`, and every delivery to that provider times out after
40 seconds with `prompt was not sent`.

Example (2026-10-07): ChatGPT removed `#prompt-textarea` and the send button's id/test id. The
composer became `form[data-chatgpt-composer] div[role="textbox"]`, and the send button became
`button[type="submit"][aria-label="Send"]`, which only appears once the composer has text.

When a provider is stuck `not-ready`:

1. Inspect the live page DOM before changing timeouts or retry logic.
2. Keep the old selectors when adding new ones; sites often roll out markup changes gradually.
3. Prefer structural attributes over `aria-label` text, which changes with the UI language.
4. Add a regression test using the captured markup.
