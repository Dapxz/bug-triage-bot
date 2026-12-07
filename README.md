# Bug Triage Bot

A Lark bot for managing Jira bug tickets directly from a Lark thread using `@mention` commands and interactive cards.

## Setup & Run

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and fill in your Lark and Jira credentials.
3. Start the bot:
   ```bash
   node index.js
   ```
   Wait for `Bug Triage set-bot started — listening for @mentions in threads` and `ws client ready`.

> **Note:** The bot only responds while `node index.js` is running. Run only one instance per Lark app at a time.

---

## How Issue Detection Works

All commands must `@mention` the bot **inside a Lark thread**.

You do **not** need to run `find jira link` first. As long as a Jira link or issue key (e.g., `https://go-jek.atlassian.net/browse/GIBR-10504` or a `"Jira card created"` message) is already in the thread, the bot detects it automatically.

If a thread contains multiple Jira links, you can specify the target issue key directly in the command (for example, `set GIBR-10504` or `comment GIBR-10504 ...`).

---

## Commands

### 1. Edit Jira Fields (Interactive Form)
```text
@Bug Triage Bot set
```
*(or `@Bug Triage Bot set GIBR-10504`)*

- Fetches the current issue values and dropdown options directly from Jira.
- Opens an interactive form pre-populated with the existing values for:
  - **Bug Sources**, **Priority**, **POD Name**, **Stream Name**, **Platform Type**, **Bug Category**, **Device**, **Reporter Email**, **Release TTR**, **Product TTR**, and **Bug Turnaround Time (TAT)**.
- **Submit**: Validates changes, updates only the modified fields in Jira, and posts a confirmation.
- **Cancel**: Discards changes and closes the form without modifying Jira.

<details>
<summary>Legacy inline syntax (still supported)</summary>

```text
@Bug Triage Bot set
device : iPhone 16
reporter email : name@go-jek.com
labels : ios, shakebugs
```

</details>

### 2. Add a Jira Comment
```text
@Bug Triage Bot comment This issue is marked as invalid due to duplicate report.
```
- Supports multi-line comments and an optional issue key (`@Bug Triage Bot comment GIBR-10504 <text>`).
- Also supports `@Bug Triage Bot set comment "<text>"` as an alias.

### 3. Link a Jira Issue
```text
@Bug Triage Bot link PRE-1045
```
- Adds an **"Action item"** link from the thread's Jira issue to the specified issue key (e.g., `PRE-1045`). Safe to re-run; it skips if already linked.

### 4. Find Jira Link in Thread
```text
@Bug Triage Bot find jira link
```
- Searches the current thread and replies with the detected Jira issue URL(s).

### 5. Health Check
```text
@Bug Triage Bot
```
- Replies with `What can I help you? 🤖`.
