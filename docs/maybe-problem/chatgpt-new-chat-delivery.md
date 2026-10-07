last modified: 2026-10-07 +08

# ChatGPT new-chat delivery failures

Two different failures have shown up as "ChatGPT did not sync". Check which one a log shows before
debugging.

| Log signature | Meaning | Status |
| --- | --- | --- |
| `chatgpt readiness timed out after 40s (last state: not-ready); prompt was not sent` | The adapter never found the composer | Fixed 2026-10-07 (selector update) |
| `Prompt submit action dispatched`, then `Timed out waiting for session ref update` | Prompt was submitted, but no `/c/<id>` URL appeared | Open, root cause unknown |

## 1. Composer not found (fixed 2026-10-07)

ChatGPT shipped new composer markup:

- The textbox lost `#prompt-textarea`. It is now
  `form[data-chatgpt-composer] div.ProseMirror[role="textbox"][aria-label="Ask ChatGPT"]`.
- The send button lost its id and test ids. It is now
  `form[data-chatgpt-composer] button[type="submit"][aria-label="Send"]`, rendered only once the
  composer has text.

Every selector in `src/adapters/chatgpt.ts` missed. The page never became `ready`, and every
fan-out to ChatGPT failed after the 40-second readiness window. The fix added structural selectors
next to the legacy ones. `src/adapters/chatgpt.test.ts` covers readiness and submit with the
captured markup.

In the same release, user message bubbles changed from `[data-message-author-role="user"]` to
`[data-user-message-bubble="true"]`. The adapter still finds them through its sr-only `You said:`
heading fallback, so this was not changed.

## 2. Submitted but no formal session (open)

Observed on 2026-09-25 in several new-chat deliveries. At that time the composer was found and the
page reported ready.

- The target reported ready (6–10 s after the tab opened), the payload was injected, and the submit
  action was dispatched.
- About 25 s later the content script logged `Timed out waiting for session ref update`, and
  the background recorded delivery accepted but unconfirmed (`0/1 ok`).
- In some runs the page went `ready -> error` during submission, then reached
  `/c/WEB:<uuid>`. A `WEB:` id is provisional; `src/adapters/sites.ts` correctly refuses to treat
  it as confirmation.
- One run ended with `A listener indicated an asynchronous response by returning true, but the
  message channel closed before a response was received`, which means the content side was torn
  down or navigated before it replied.

The log does not show whether ChatGPT's server accepted, rejected, or never received the
generation request. Screenshots from the same day showed a user message stuck on "Thinking" and a
`Failed to load subscription` banner. Both are ChatGPT-side errors, but they were not tied to a
specific request.

### What was checked

- Manual ChatGPT sends and a real Claude → ChatGPT fan-out both succeeded on the same day, so
  this is intermittent.
- Another installed extension wrapped `window.fetch` and threw its own errors on ChatGPT pages.
  Its presence in stack traces does not prove it caused the failures.
- No extension A/B test (disabling other extensions) was done.

### Next experiment

On a failing cold load, before refreshing, capture the subscription request status and the
conversation request/stream result (no credentials). Compare manual sending with ask'em disabled
against sending through ask'em, changing one variable at a time. Do not add a generic delay or an
automatic resend: the prompt may already have been submitted.
