# Bug Triage set-bot

Lark bot that edits the Jira card linked in a Lark thread, using @mention commands and one interactive dropdown card.

## Run
1. `npm install`
2. Copy `.env.example` to `.env` and fill it in (or copy your existing `.env` here)
3. `node index.js`  (look for "set-bot started" + "ws client ready")

Bot only works while `node index.js` is running. Run only ONE bot per Lark app at a time.

## Commands (always @mention the bot, inside a thread)
- `find jira link`
- `set` + lines:
  - text fields: `device : iPhone 16`, `reporter email : x@go-jek.com`, `labels : ios, shakebugs` (labels are added, not overwritten)
  - dropdown fields (name only): `platform type`, `bug category`, `bug source`, `priority`, `product name`, `stream` -> one card with all dropdowns
- `link PRE-1045`  (adds "has action item" link; safe to repeat weekly with a new card)
- bare `@bot` -> "What can I help you?", bare `set` -> usage help

The thread must contain a message like `Jira card created : https://go-jek.atlassian.net/browse/GIBR-9615`.
