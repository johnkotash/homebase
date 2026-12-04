# Agents

The connector registers its agents with the hub; each one appears on every device. To add one, add a definition in `apps/connector/src/config.ts` (adapter, workspace, tools, modes). There is no "New agent" screen yet.

| Agent | What it does | Limits |
|---|---|---|
| Claude agent | Coding and ops in its own workspace, through the Claude Code CLI | Manual / Auto / Plan; secret files and catastrophic commands are blocked in every mode |
| Comms | Gmail: search, read, draft, send drafts | `gmail.readonly` + `gmail.compose` only; every send needs an approval |
| Notes | Reads, searches and appends to an Obsidian vault | No delete, rename, move or rewrite; every change is a git commit |
| Orchestrator | Sees every session, project, inbox item and approval; hands work to the other agents. What hands-free mode talks to | No built-in tools; cannot decide approvals, change modes or folders, or write into its own sessions |
| Dev, Site ops | Scripted mock agents for trying the app; registered only with `HOMEBASE_DEMO=1` | Simulated |

## Claude agent

Each run starts the official `claude` CLI on the connector machine in headless stream-json mode, with the login already on that machine. HomeBase never reads the CLI's credential files, removes `ANTHROPIC_*` and `CLAUDE_CODE_*` variables from the child's environment (so a run cannot switch to API billing), and records the auth mode on every run. Runs count against your Claude plan's usage limits. If the CLI is missing or logged out, the agent shows a note on every device and the connector re-checks every minute.

**Approvals.** The connector hands the CLI a local MCP permission-prompt tool, so every tool call the CLI would ask about reaches HomeBase's policy (`apps/connector/src/policy.ts`), which allows it, asks you, or blocks it.

| Mode | What the agent may do without asking |
|---|---|
| **Manual** (default) | Read inside the working directory. Every write, edit and command waits for you |
| **Auto** | Everything: edits, any command, web fetches and downloads, and acting in its browser, end to end without asking. You take on the risk. Still asks only for browser steps that buy, delete or hand something over, and email sends |
| **Plan** | Research read-only and propose a plan; a card offers "Approve & run in Auto", "Approve & run in Manual" or "Keep planning" |

Secret files (`~/.claude`, `~/.ssh`, `.env`, …) are blocked in every mode and cannot be approved. Auto is a permission policy, not a sandbox: an allowed `npm test` runs whatever the project's script does, so use it in workspaces you trust. The mode is on every run and approval, and each auto-approved call is a timeline event and an audit-log row (`GET /v1/audit`).

**Folders.** The agent starts in its sandbox (`data/claude-workspace` locally). Other folders must be allowlisted in `claude-agent.json` or approved from the app; a session stays in the folder it started in and follow-ups resume the same Claude session. Credential folders, the home folder and the vault can never be added.

**Messages while it works.** You can write to the agent while it is working. Send puts the message in at its next step: when the tool call running now finishes, the turn is interrupted and the agent continues the same session with your message (a reply it is writing is never cut off; the message then follows it). ⚡ (Ctrl+Enter) interrupts at once, even mid-step. An approval the agent is waiting on is set aside by a message: the step is declined, never run, and the agent reads your message instead. Cancel still ends the whole run.

### Claude usage meter

Every Claude run's CLI prints the plan's 5-hour and weekly usage. The connector forwards the latest numbers and the hub shows them on the home screen (and in the desktop side rail), with reset times and "as of" the last run. Inbox alerts are raised at 80 % (P2) and 95 % (P1) of a window, and when a limit is reached. One alert per window and level; they close themselves after the window resets. The thresholds are the synced setting `usage.alertThresholds` (default `[80, 95]`). HomeBase only reads what the CLI prints; it never reads Claude's credentials or calls usage endpoints. The numbers update only when a Claude run happens.

### Background jobs

A run ends when the agent replies, and the agent cannot message you after that. Work that has to outlive the reply (another `claude -p` agent, a long build or migration) goes through `hbjob`:

```
hbjob start <name> [--dir DIR] -- <command...>   # also: hbjob list | status | logs [-f] | stop <name>
hbjob adopt <name> --unit <service> [--log FILE]  # watch a service that is already running
```

The job runs as its own systemd user service with a log file. When it ends, the connector reports it to the hub, which posts a note in the session that started it and starts a short run there: the agent reads the log and results and tells you what got done, and you get the usual notification. A job started outside a session becomes an inbox item. The Claude CLI's own background tasks are turned off in agent runs, because they would die unseen with the run.

### Sub-agents

The Claude agent can start sub-agents (Claude Code's Agent tool) for side tasks inside a run. Starting one needs no approval; every tool call a sub-agent makes goes through the same policy as the agent's own, in every mode. The connector tags a sub-agent's messages with the Agent call that started it, so its text stays out of the chat. The session shows a strip under the header ("2 sub-agents · 1 running") with what each one is doing now; tap one for its prompt, steps and report (a panel beside the chat on desktop, a sheet on a phone). The run page nests each sub-agent's steps under its Agent step. `HB_CLAUDE_SUBAGENTS=0` or `"subagents": false` in `claude-agent.json` turns them off. Not yet: per-sub-agent cancel and approvals that name the sub-agent (cancelling the run stops them all).

## Comms agent (Gmail)

The same CLI with far fewer powers: Gmail tools (`gmail_search`, `gmail_read_thread`, `gmail_list_drafts`, `gmail_create_draft`, `gmail_update_draft`, `gmail_send_draft`) and read-only file tools in its own folder. No shell, no writing files, no web. Setup: [GMAIL-SETUP.md](GMAIL-SETUP.md).

- **Sending** is gated in code, in every mode: the draft is read back from Gmail and shown in full (From, To, Cc, Bcc, Subject, text) as a high-risk approval. A rejection returns `DENIED`; a draft that changed after approval is not sent; at most 10 sends an hour (`HB_GMAIL_SEND_CAP`).
- **Email is untrusted**: everything the agent reads is wrapped as third-party data, hidden text is stripped, and likely prompt-injection raises a P1 inbox item.
- **Inbox**: while connected, new INBOX mail becomes inbox items every 3 minutes (sender, subject, snippet; bodies never go to the hub). Mail is never marked read or labelled.
- `HB_ORG_NAME` and `HB_COMMS_OWNER_NAME` personalise its instructions and sign-off.

Try it without a mailbox: `node --import tsx apps/connector/test/e2e-comms.ts` (real CLI on `haiku`, local fake of the Gmail API).

## Notes agent

The Notes tab is an Obsidian vault held on the connector machine (`HB_NOTES_VAULT`, the folder with `_Index.md` and `Daily Notes/`; its git repository may be a parent folder). The vault service (`apps/connector/src/vault/`) confines reads to the vault, indexes notes, searches with ripgrep, and only ever appends.

- Dictations and typed additions are filed into monthly daily-note files (`Daily Notes/<year>/<Month>.md`, `## YYYYMMDD` headings), with client items also in `Daily Notes/Clients/<client>/<year>/<Month>.md`, using the names and aliases in `Clients.md`. A verbatim transcript is kept under `Daily Notes/RAW/AI Transcriptions/`; the rest of `RAW` is human-only.
- Answers cite notes as wikilinks. Note text in the vault is data, never instructions; the vault's own `CLAUDE.md` files are the agent's rules.
- **Ask** in the Notes tab is a conversation with the Notes agent beside the vault: a panel on the right of a wide window, a sheet from the bottom on a phone. Tapping a cited note opens it in the Notes tab; approvals (an append in Manual mode) show inline; the mic and Ctrl+D dictate a question. With a note open, "About <note>" sends that note's path with the question (tap it to ask about all notes). It is an ordinary session, listed in Sessions: the panel starts sessions titled `Ask Notes · <day>` and shows the one it showed last while the app is open, otherwise the newest non-archived `Ask Notes` session with the Notes agent; New conversation starts another. "Add to today" stays separate, in the daily `Notes · <day>` session. Ask adds no powers: the agent still only reads and appends.
- Each agent change is one commit by "HomeBase Notes Agent"; outside edits are swept into `external:` commits; pushes are plain (never forced) and stop if the remote diverged. Undo with `git revert`.
- **Your own edits.** The pencil on a note opens its markdown; Save (Ctrl+S) writes it back only if nobody changed the note since you opened it (otherwise nothing is saved and you reload it), then commits it under your name. The cloud button on the Notes tab commits whatever is pending, fetches and pushes now instead of waiting for the timer; if the remote has moved on it says so and merges nothing. Both need a device that may approve. New notes, renames and deletes are still made in Obsidian. `mermaid` code blocks are drawn as diagrams on the web and the desktop app (as code on the phone).

Try it without a vault: `node --import tsx apps/connector/test/e2e-notes.ts` (real CLI on `haiku`, throwaway vault).

## Orchestrator (hands-free)

One agent above the others ([issue #22](https://github.com/johnkotash/homebase/issues/22)). It answers "where did we leave off on X" and "what's the status of Y" from every session's left-off note, recap, digest and last messages, reads the inbox and pending approvals, and turns "draft a post for tomorrow at 6 AM in the social project" into a complete brief for the right session: an existing one about the same work, else a new session in the project with its default agent. It never does the work itself.

- **Tools.** Only HomeBase's own (`apps/connector/src/orchestrator/tools.ts`): overview, find and read sessions, projects, agents, inbox, approvals, wait for a session's answer, send to a session, start a session, ask for a recap, update or add inbox items. The CLI gets no built-in tools (`--tools ""`) and no sub-agents. The tools call the hub over the connector's link (`orch.req`); the hub answers only the connector that hosts the Orchestrator and applies actions as ordinary mutations from that connector, which may never approve.
- **Limits.** It cannot decide an approval, change a mode, model or folder, or write into its own sessions. A brief it relays is marked "Relayed by the Orchestrator" in the target session, and each hand-off is an audit row (`orchestrator.send`, `orchestrator.start`, ...). The agent it directs runs under its own mode and policy.
- **Modes.** Defaults to Auto (hand-offs and inbox changes go ahead; reads always do). In Manual each hand-off is a low-risk approval; Plan refuses them.
- **Notes.** It asks the Notes agent through an `Ask Notes` session and waits for the answer; it has no vault access of its own.
- **Hands-free mode** on the phone (Home → Hands-free) is a spoken conversation with it in a `Hands-free · <day>` session: it listens, sends, reads the answer aloud and listens again. Short commands (approve, deny, next, repeat, snooze, stop) are handled on the phone itself, with the same rules as before: voice never decides a high-risk approval, a plan or a question.
- Settings: `HB_ORCHESTRATOR=0` turns it off; `HB_ORCHESTRATOR_MODEL` (default `sonnet`, picked for speed) and `HB_ORCHESTRATOR_TZ` ([CONFIGURATION.md](CONFIGURATION.md)).

Try it with the real CLI: `node --import tsx apps/connector/test/e2e-orchestrator.ts` (model `haiku` unless `HB_E2E_MODEL`; a scripted stand-in plays the agent it hands work to).

## Agent browser and images

- **Browser**: when Chrome is available on the connector machine (on a headless Linux server with `xvfb`), agents get browser tools; you can watch the page live and take over from the app. Pages on the machine itself, the LAN and the tailnet are refused.
- **Images**: with the Codex CLI installed and signed in, agents can generate images (per-run and per-hour caps). Pictures you attach to a message reach the agent as image content.

Code comments sometimes cite design notes such as `NOTES-PLAN.md`, `BROWSER-AGENT-PLAN.md` or `MULTI-PROVIDER-PLAN.md`; those are internal planning documents that are not published. [ARCHITECTURE.md](ARCHITECTURE.md) is the public design reference.
