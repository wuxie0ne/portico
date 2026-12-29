# Managed agents

[Documentation](README.md) · [Tasks](tasks.md) · [Permissions](#run-and-review) · [Recovery](#limits-and-recovery)

For a CLI’s own interface, start it in a [regular terminal](guide.md#open-a-terminal). This requires no Portico profile. The rest of this page covers optional Agent Client Protocol (ACP) conversations.

An execution host owns each managed conversation and its process. You can hide a pane, disconnect every browser and later handle a permission request from another signed-in device. Save work you need before restarting the execution host. Its in-memory conversations end on restart.

| Goal | Instructions |
| --- | --- |
| Make a program available on a host | [Enable Codex or Pi](#configure-the-execution-host) |
| Switch model, check remaining context or find a command | [Use the conversation controls](#conversation-controls) |
| Try approvals with a simulated program | [Use the Echo fixture](#try-without-a-model) |
| Continue a previous conversation | [Restore program history](#reopen-history-saved-by-a-program) |
| Get another review | [Delegate a review](#delegate-a-review) or [compare independent reviews](#compare-independent-reviews) |
| Check a specific change | [Review a commit range](#review-the-same-commits-in-separate-worktrees), [verify it](#verify-a-reviewed-commit) or [review a correction](#review-a-correction) |

## Configure the execution host

Open **Agents → New agent** and choose the machine that will run the conversation. The **Agent program** field lists the programs enabled on that machine. On a fresh host, choose **Codex** or **Pi** to see setup steps. If you already have programs, choose **Set up programs**. Detection checks executable names in the service's search path. It cannot verify credentials, and an interactive shell can see a different set of programs.

Run the steps for your choice in a trusted terminal on that host as the service account. Review each command before running it. The copy buttons only copy text. A regular terminal running the CLI remains independent of the conversation.

| Choice | Preparation | Enable on a managed host |
| --- | --- | --- |
| Codex | Sign in with [Codex](https://developers.openai.com/codex/auth/) if needed. Install [Codex ACP](https://github.com/agentclientprotocol/codex-acp) with `npm install -g @agentclientprotocol/codex-acp@2.18.0`. | `~/.local/bin/ade-server enable-agent codex` |
| Pi | Install [Pi](https://github.com/earendil-works/pi/tree/main/packages/coding-agent) and sign in from `pi` with `/login` if needed. Install [Pi ACP](https://github.com/svkozak/pi-acp) with `npm install -g pi-acp@0.0.36`. Both `pi` and `pi-acp` must be on the shell's PATH. | `~/.local/bin/ade-server enable-agent pi` |

The helper adds one program to the host configuration and makes it available without restarting the host. It leaves existing commands alone and never launches a model. The open dialog updates automatically. Select the program, check the directory and choose **Start agent**. Use **Check again** after installing an adapter. A program can be detected before you enable it.

If activation is unconfirmed, check that the running server supports the command and uses the same file. Run the same command again to retry. For a custom configuration use `ade-server enable-agent --config /path/to/host.json codex` with the path used by the service. Older hosts can use the manual steps below. Consult the [host guide](host.md#install-an-execution-host) before a restart or upgrade.

### Configure a custom program

A profile is a name for a trusted command on one host. Install and sign in to a trusted [ACP v1](https://agentclientprotocol.com/protocol/v1/initialization) program under the account that runs the execution host. Add an `agent_profiles` section to `~/.config/ade-server/host.json` for a managed install or `ade-host.json` for a development checkout. Keep any other host settings. The examples below assume [Codex ACP](https://github.com/agentclientprotocol/codex-acp), [Pi ACP](https://github.com/svkozak/pi-acp) with the Pi CLI, and [OpenCode](https://opencode.ai/docs/acp/) are on the host's PATH. Include only the programs you use.

```json
{
  "agent_profiles": {
    "Codex": ["codex-acp"],
    "Pi": ["pi-acp"],
    "OpenCode": ["opencode", "acp"]
  }
}
```

Each value is an executable followed by separate arguments. Use absolute paths for local scripts. The host starts the command directly, with the selected directory as its working directory. The browser receives only profile names and cannot supply command lines to this API. Keep secrets out of the arguments.

For a checkout, start the host with `mise run ade-host`. For a managed installation, follow the [execution host guide](host.md) to restart the service after changing its configuration. Manual changes are read at startup. Save any needed conversations before restarting the host.

**Trust the account, program and working directory.** The process inherits the host's environment and file access. The program may read project configuration, contact a model provider, spend credits and change files. Use separate worktrees for concurrent edits. This integration provides no sandbox. Permission prompts depend on the agent's own policy. Inspect actual changes before accepting them.

## Run and review

On desktop, split the workspace to keep a shell or another conversation beside the active agent. Assistant answers display Markdown as text arrives. Wide tables and code blocks scroll inside the answer. Select text to copy it, then release the selection to catch up with formatting. Scroll up to read earlier messages and use **Latest** to return to the end. A **New reply** label indicates text arriving below your reading position. The wheel moves through locally received history even while the network is stalled. A large changing block may show its newest text briefly before formatting catches up. Links in ordinary answers are shown as text. Tool details and permission requests remain separate.

Use **Conversation view** in the pane header to switch between **Chat** and **Plannotator**. Chat includes tool calls and other activity. The [reader](plannotator.md#annotate-an-acp-answer) keeps your questions and the agent's replies together in one scrollable view. You can mark a passage in the first answer while reading the third. Switching views tries to keep the passage in sight while the same history is available.

Choose the magnifying glass in the pane header for **Find in conversation**. Leave the field empty and use ↑ or ↓ to jump between questions, or type words from a question or reply. Enter and Shift+Enter move between matches. Esc closes the search. Results cover the messages in this view, including text behind a collapsed question. Searching stays in the browser. A [custom shortcut](guide.md#customize-keyboard-shortcuts) for **Find in terminal** also works in a focused conversation outside text fields.

<img src="assets/ade-agent-phone.png" alt="A simulated phone displays the Echo agent's pending file edit, target and one-time decision buttons" width="260">

1. In **Agents → New agent**, choose the host, agent program and directory. An empty directory uses the host account's home. An optional name helps distinguish roles. To start from a [task](tasks.md#manage-development-tasks), choose an ACP profile and an absolute directory. You can create a separate Git worktree at the inspected commit. Check the prefilled goal and tailor it to the role before sending.
2. Once you start a program, closing the launch window lets it continue in the background. Check **Agents** before trying again. Send a message and open individual tool calls for details. **Stop turn** requests cancellation. If the agent ignores cancellation for ten seconds the host ends its process. Already completed actions can remain.
3. A [permission request](https://agentclientprotocol.com/protocol/v1/tool-calls#requesting-permission) stays pending across disconnects. Check the host, full working directory and proposed action. Common file edits and commands have labeled fields. **View raw input** shows the underlying parameters. Unrecognized fields appear in full. Choose a one-time option or cancel. The first valid reply wins across devices. Permanent options are hidden. Approval requires a title or action details that fit in the preview. The transcript records the submitted decision separately from the tool outcome.
4. Hide the pane to keep working in the background. Choose **… → End agent** in the pane header to stop the process and retain the transcript under **Past conversations**. You can still copy feedback from an ended conversation. **… → Delete conversation** removes the host's copy for every browser. Files and histories written separately by the program can remain.

On desktop, the lock beside a single permission request in **Needs attention** opens **Review permission**. The same action is available in **Inbox**. Check the agent, any requesting child, the host and the full path before answering. The dialog stays on that request. If another client answers first or the host disconnects, the old choices are disabled. Press Esc to return to the field you left. When several requests are waiting on one agent, open the conversation to review them individually.

If an acknowledgement is lost, the browser can check the original request once for a message, a settings change, a one-time delegation grant, a delegation, a report request or a permission decision. The host keeps receipts for the latest 2,048 successful operations in memory. A receipt confirms that the host accepted the request. Check the new settings, transcript or tool results separately.

If delivery remains uncertain, expand **Delivery unconfirmed** to read the original text and target. Closing a permission dialog leaves the notice in **Needs attention** on this page. In the inbox choose **View unconfirmed delivery** to focus the notice in the original conversation. **Check delivery** only looks up that request. You can keep editing, handle other permissions or switch to another pane. A confirmed message clears its original draft only if you haven’t edited it. The notice and edits stay on this page until you resolve them, reload or sign out.

After a host restart or cache eviction, you may have to check the conversation yourself. **I’ve checked** dismisses the notice and keeps your draft. It sends nothing. A new delegation needs an explicit recipient. Review the original turn before sending anything again.

If the working directory has moved or been replaced, check the original path before continuing. A running agent can still be in the old directory even when a clean checkout of the same commit is available at that path. You can reject a pending permission, stop the turn or end the agent. Restore the original directory or start a new conversation in the intended checkout. A response from a reviewer whose directory has changed appears as an incomplete review.

### Conversation controls

Choose **Message** in Chat or Plannotator. The bottom of the input shows the choices reported by that conversation. Choose **Model**, **Reasoning effort** or **Working mode** while the agent is idle and free of delegated work. In a narrow split, click the model name to open **Session settings**. The sliders button opens the same panel on a wider screen. The current permissions are read-only.

Changing a setting keeps your draft and reading position. You can type while you wait. Sending becomes available after the agent responds. Check the confirmed values before sending, especially after a model change, which can replace the available reasoning levels. If a change times out, wait for confirmation or end the conversation. A change applies to that conversation across devices. The program controls which settings survive a restore.

When the program reports usage, the ring shows the share of context **remaining**. Open **Session settings** for the exact used and total token counts. Weekly and five-hour percentages refer to separate account limits. Missing figures mean the program has not reported them. No account lookup is required.

Type `/` at the start of a message to filter the agent's commands. For example, try `/status` in Codex or `/session` in Pi if listed. Type `$` for named Codex skills when available. Click a result or press Tab to complete the draft. Arrow keys followed by Enter also complete the selected item. Escape dismisses the list. With no item selected, Enter keeps its usual send behavior. Check the completed command and its arguments before sending. Some commands can start work or change the account. A command from the terminal UI may be unavailable or treated as plain text by the adapter.

Older execution hosts need an [update](host.md#upgrade-roll-back-or-uninstall) for session settings and commands. An adapter may expose only some of them.

### Refer to a file

In **New agent**, focus **Working directory** to choose a directory already known to the workspace on that host. You can also type a path. Check the host and directory before launching.

With file access enabled, type `@` at the start of a word in **Message**. For example, type `@src/` to look inside that conversation's `src` directory. Type a dot to include hidden names. Click a result, press Tab, or use the arrow keys and Enter to insert a path. Escape closes the list. Enter without a selection dismisses the path list and leaves your message in the input.

Portico reads directory listings on the conversation's host and puts a relative path in the draft. It skips symbolic links and `.git`. The file contents stay on the host during completion. The agent decides how to handle the reference once you send it.

### Follow a plan

Programs that publish an [ACP plan](https://agentclientprotocol.com/protocol/v1/agent-plan) can show the current step just above the conversation. Press Enter on **Current plan** to expand it. In the sidebar and Overview the count covers complete checklists from the active parent turn. Subagent plans have their own labels. Missing or truncated steps suppress the count.

When the turn ends, **Last plan** stays available until the program updates or removes it. Restored plans also appear as history. These are the program's intentions. Verify the result in the checkout or with a check. A plan never changes a task stage, runs a command or authorizes a tool.

### Recognize a subagent

Some programs run their own subagents. When [OpenCode identifies a child session](https://github.com/anomalyco/opencode/blob/dev/services/site/src/docs/content/cli/acp.mdx#child-sessions), the conversation and its permission cards show **Subagent** with the available name. Check the proposed operation in that context. The name is supplied by the program. An incomplete child request offers no approval.

These events stay inside the parent conversation. Portico omits child messages from a delegated report and excludes marked child sessions from the history picker. A program that omits the marker can make its child output indistinguishable from its own answer.

## Reopen history saved by a program

After a host restart, or to pick up a past conversation, open **Agents → New agent → From history**. Choose the original host, program and directory. Enter an absolute path or `~` and choose **Find conversations**. This runs the configured program. It may show sessions created in other clients in that directory. Only programs advertising both ACP v1 [session listing](https://agentclientprotocol.com/protocol/v1/session-list) and [session loading](https://agentclientprotocol.com/protocol/v1/session-setup) are supported.

Select a session and choose **Restore conversation**. A session already open through the same program on this host is disabled. Check other clients first. The program may take over work still active elsewhere. Choose a new name if useful. Portico leaves the program's history title out of the workspace. If a selection expires, search again.

For a [sequential handoff](results.md#desktop-acp-adapters), finish the turn and exit the first client before restoring in the same directory. For Codex CLI 0.180.0, start the original interactive session with `codex --no-daemon` if you plan to switch clients. The default background server can retain write access after you exit. A conversation may then be listed but unavailable to restore. Leave the lock intact. To return to the CLI, end the Agent in Portico first and resume the original session.

The new pane shows the available text and tool summaries followed by **Conversation restored from the program**. Check the replay and the current worktree before continuing. The host sends no prompt, grants no permissions and restores no delegation. Old task links stay with their original pane. Use **Edit → Link more panes** on a task to link the new conversation.

## Limits and recovery

Keep this page open during a [screen lock](guide.md#automatic-locking). Sign in again to resume the same drafts and comments. Select a collaborator again before delegating. If a lock interrupted a send, check the original conversation before dismissing **Delivery unconfirmed**. Portico will never resend it for you.

If the host comes back without the original conversation, the page where you typed an unsent draft can still show it read-only. Use **Undo** after closing the view, **Reopen closed view** or **View local draft** on the linked task. Check the host and conversation ID before copying text elsewhere. A new conversation with the same name starts separately. This recovery needs the original page and a fresh host listing. Reloading, signing out, removing the host or explicitly deleting the conversation here clears its draft.

- The host keeps up to 32 conversations, including ended ones, in memory. Each transcript retains up to 256 entries. It normally keeps 131,072 characters. Active delegation requests, unread reports and reports awaiting or undergoing summary can remain beyond this character budget until handled. Restarting the execution host ends these sessions and clears its copies. Restarting the web gateway leaves them running.
- Messages and delegated tasks are limited to 32 KiB of UTF-8. Reports require at most 32,768 characters of text. The client displays text and tool updates, omits private reasoning and media, and offers no ACP filesystem or terminal methods.
- Ending a session closes its input and stops remaining helpers in its process group. A service that detached into its own session may keep running.
- A failed start can mean a missing executable, missing authentication or incompatible protocol. Check the profile and sign in on the execution host. The host discards adapter stderr and does not forward raw protocol errors to browsers.

## Delegate a review

Start two agents on the same execution host. In the lead conversation choose a send mode. Select an idle collaborator or use **+** to start one on this host. For a committed review, choose the reviewers after entering the question.

| Mode | What the host sends |
| --- | --- |
| **Collect report only** | Send your task directly to the collaborator. Only the collaborator starts a turn. The report returns for your review. |
| **Review commits…** | Preview the same question and two exact commits for up to three reviewers in separate worktrees. Each confirmed recipient starts one turn. |
| **Delegate and summarize** | Send your task directly to the collaborator, then start a summary turn on the lead when it is idle. |
| **Allow one delegation** | Your message goes to the lead with permission to send one task to the selected collaborator during this turn. This requires a program that uses client-provided stdio MCP servers. |

Direct delegation works when Pi is the lead. [Pi ACP](https://github.com/svkozak/pi-acp#limitations) 0.0.36 accepts client-provided MCP settings but does not pass them to Pi. Pi can still receive a task from another lead and return its report.

The MCP tool accepts a task and a turn number. It cannot select a recipient, create processes or answer permission prompts. The host checks both agents' turns at dispatch. If the collaborator has moved on, select it again. Automatic summaries and MCP grants each require an exclusive collaborator. A collaborator cannot delegate the task again.

For **Collect report only**, choose **Report ready** to find the oldest unread report. Expand **Original task** to compare it with the answer. **View changes** opens the current Git worktree at the collaborator's host and directory. This includes edits by other people or tools. The report is plain text and never chooses a directory. **Mark reviewed** clears the shared reminder without starting a turn. **Summarize in new turn** sends the original task and report to the lead once, even after you mark it reviewed. The lead must be idle. Unsent drafts stay in the composer.

In the automatic modes, a complete text result starts one follow-up turn on the lead. The result waits while the lead is busy or needs permission. The follow-up can incur another model charge. The host labels the report as untrusted input. Check both conversations before authorizing actions. A cancelled, failed, empty, mixed-media or oversized result stays with the collaborator and starts no follow-up. Stopping the lead's turn or ending the lead detaches the collaborator. Stop its own turn separately if needed.

### Compare independent reviews

1. Choose **Collect report only**, pick one collaborator, check its directory and send one focused question. Repeat with another idle collaborator while the first is still working. For example, ask one to examine input ownership and another to review test coverage. Each submission can incur charges. You can have three reviewers working at once on the same host.
2. Open a name in the list of active reviewers to follow its progress, answer a permission request or stop just that turn. When two programs share a checkout, each can change the files the other is reading. A separate worktree starts from a commit and shares the host account's permissions. Include the commits to compare in the question if the change is already committed.
3. Review each returned report on its own. Once the lead is idle and all reviews have returned or stopped, choose **Choose reports to summarize…**. Expand the original requests, select up to three reports and confirm one new lead turn. A combined summary accepts at most 64 KiB of UTF-8 across the selected tasks and report text. Unselected reports keep their status. If the selection becomes stale, inspect the latest results before making a new choice.

If a reviewer cancels, stops unexpectedly or returns an empty, oversized or mixed-media reply, **Incomplete review** links back to the original question and the reviewer's conversation. Inspect it there and choose **Mark as read**. An incomplete review cannot be quoted or summarized. Acknowledging it starts no turn.

Up to six manual reviews can be in progress or unread in one conversation. **Mark reviewed** and **Mark as read** each free a slot.

### Review the same commits in separate worktrees

Use **Review commits…** when you want two reviewers to examine the same change. This needs an updated independent host and Git 2.41 or later. Use **Collect report only** for uncommitted work or a shared checkout.

1. [Launch an agent from a task](tasks.md#manage-development-tasks) in a separate worktree. Make and commit the change there. Its starting commit is the base.
2. In that conversation select **Review commits…**, enter a question and press Enter. The picker shows idle agents on this host. Pick up to three in distinct clean worktrees of the same repository, each at the author's commit.
3. If you need another worktree, choose **New reviewer worktree…**, select a profile and check the proposed branch and commit. **Start and link** launches the program and returns to the same picker with your question and selections intact. The new conversation gets no task draft or question. Tick **New reviewer** to include it.
4. Choose **Preview request**. Read the exact message, both commits and the selected paths. Previewing calls Git and starts no model turn. **Send for review** rechecks each target and starts a turn for each accepted request. Charges may apply. The instruction to leave files untouched does not restrict program permissions or lock the checkout.
5. On a report, **View original diff** opens the two commits in the author’s checkout. This still works after removing a reviewer’s worktree, provided the author’s checkout and both commits remain available. **View reviewer worktree** shows that reviewer’s current changes since the reviewed commit. You can [keep a patch with the task](tasks.md#keep-references-with-a-task), mark the report reviewed or select reports for one summary.

To check a specific finding, select an underlined location such as `src/main.py:12` or `src/main.py#L12-L15`. The preview checks the path against the original comparison and highlights the cited lines in **Reviewed** when available. Switch to **Base** to inspect the same numbers before the change. A line can mean different things on the two sides. If neither side includes the whole range, inspect the diff manually.

Use ↑ and ↓ to browse other citations in that report. Esc returns to the citation. Choose **Open in pane** to keep the patch alongside the conversation, then **Back to report** to focus the same report. Reading a finding leaves the reply draft and review status alone.

To reply, choose **Add location to draft** in the preview. It appends the file, line range and selected commit to the author’s **Message** draft and focuses the input. Code and report text stay out of the reply. Type your comment and send when ready. If another client has advanced the conversation, reopen the preview or review the existing draft before sending.

Requests have separate outcomes. After a lost response the browser looks up that reviewer’s receipt once if supported. If delivery remains uncertain, close the picker and expand **Delivery unconfirmed** in the author’s conversation to see the worktree and exact prompt. **Check delivery** queries only that request, even if other reviewers have already replied. If no receipt is available, inspect the named conversation and choose **I’ve checked**. This keeps the draft. A partial result offers no batch retry.

All reviewers must have confirmed acceptance before the sent question clears. This leaves any separate message draft in place. A report records the requested range. Inspect the change and run checks before relying on the review.

### Review a correction

On a committed report, choose **Compare updates…**. The host checks the current commit in the author's original worktree. You can still compare after summarizing the report or removing a reviewer. The author conversation must still be available.

- **Since review** compares the reviewed commit with the author's current commit. **Full change** starts at the original base, even after another round. Use ← and → to switch when the range buttons have focus.
- Expand **Previous report** alongside the patch. Its line numbers still refer to the old comparison. **Open in pane** keeps the chosen range and reading position. **Back to report** returns to the finding.
- Uncommitted edits stay out of both comparisons. Clean up the author worktree before requesting a review. After a rebase, verify the commits before using the full comparison. A range is unavailable if the host cannot establish its history.

Choose **Request another review…** to write a separate question or **Reuse question** to edit the earlier question. Paste any findings that the reviewers need. The host sends only the previewed request. An existing conversation may retain earlier context. Your other draft stays in place. Closing the picker keeps the question for this report and pair of commits on this page.

Select the idle reviewers you need and confirm the exact prompt as above. Each selected reviewer needs a separate, clean worktree at the new commit. The app leaves existing checkouts in place. If the author commits again before confirmation, reopen the comparison and verify the new range. A new report links to its predecessor while both remain in the conversation.

### Verify a reviewed commit

When the reviewers disagree, you can check the code they read, even if the author has moved on. This needs the task linked to the author, a current independent host and Git 2.41 or later.

1. Choose **Verify and summarize…** on a returned report. Select reports for the same commit range, then **Check this commit…**. Opening the picker starts neither a command nor a model turn.
2. Check the host, task, commits and full path. An author, reviewer or **Previous check** directory must still be a clean worktree at the reviewed commit. Ignored files can affect the result. Check for other active commands before reusing it.
3. If the checkout has changed, select **New detached worktree**. Inspect the proposed sibling directory, supply a check name and command, then choose **Create and run**. The host runs your command in a separate terminal under its own account. Existing branches stay in place. If the launch is unconfirmed, **Find terminal** looks up the original request without running it again.
4. **View output** shows up to 60 recent lines. **No check attached** is the default. To include one completed run, select it by ID, time and exit code. Read the current worktree status separately. A change since the run cannot alter its recorded result. To include text, select it in **View output**, choose **Use selection** and edit the optional note of up to 2,000 characters.
5. **Summarize with check** sends the selected reports, run ID, name, paths, commits, time, exit code and note to the lead in one new turn. The command, full log and unsent conversation draft stay out of the request. Choose **No check attached** to summarize the reports alone.

Closing the dialog or a rejected request leaves the note on this page. Select that same run to edit it again. If delivery is uncertain, open **Summary unconfirmed** under that check in the task and choose **Find summary receipt**. This checks the original request without starting another turn. If it is still unconfirmed, inspect the lead conversation before trying again. You can copy or clear a local note even after the conversation disappears. Confirmation, reloading, signing out or removing the host clears the note.

The task keeps the result after the output or the conversation closes. Select the short commit range for the original paths and full IDs. The following actions work even after an execution host restart if the host and repository are available again.

- **View original diff** opens the two recorded commits in the author’s repository. When that range is unavailable there, it can open the same commits in the check folder. Later edits stay out of the comparison.
- **Check worktree** reports the current HEAD and whether the checked-out revision has local changes. It leaves the recorded exit code untouched.
- **Open check folder** opens the current files after verifying the recorded range and worktree registration. If the author’s path has disappeared, this only establishes that the check folder contains the recorded revisions. The directory may have changed since the command ran.

New worktrees stay available for inspection and reuse, including after a partial failure. Before removing one yourself, check for active processes and inspect ignored and untracked files with `git status --ignored=matching --untracked-files=all` in that directory. Save anything you need first.

### Hand an excerpt to another conversation

Select the lines you want in a received or reviewed report, then choose **Quote in another conversation…**. Without a selection inside that report, the editor starts with the full text. Use **Restore full report**, **Keep selection** or edit the excerpt directly.

Select an existing idle ACP conversation linked to the same task. Check the host, profile, directory and existing draft. The preview shows the combined draft, including the unverified quotation label. Keep the total within 32 KiB.

**Append to draft** changes this browser page only. **Open draft** lets you inspect and send it separately. The handoff does not copy a checkout, transmit a file, mark a report reviewed or invoke a model. Across hosts, verify the version and remove any text that the recipient should not see. If the target disconnects, select it again. Resolve a pending delivery or a delegation draft in that conversation before adding an excerpt.

In the destination, select the source above the draft to check the origin and recipient. Enter sends an ordinary message directly if the conversation is unchanged. If another client started a turn, the host reconnected, the linked task changed or you chose a different delivery mode, review the current recipients and edited text first. Escape returns to editing. Another change while you review disables confirmation. A committed review has its own preview with the exact range and recipients.

## Try without a model

From a checkout with [test dependencies](testing.md), run `mise run test tests.test_acp` for an isolated test with real stdio subprocesses. For an interactive test, print the profile below and merge it into a disposable execution host configuration.

```sh
mise exec -- python -c 'import json, pathlib, sys
script = str(pathlib.Path("tests/fake_acp.py").resolve())
print(json.dumps({"agent_profiles": {"Echo": [sys.executable, "-I", script]}}))'
```

Start two **Echo** agents. Send `permission` to inspect a simulated file edit, reload and answer from the same conversation. Send `wait` to try cancellation. Choose **Allow one delegation**, select the other Echo agent and send `delegate review` to exercise the MCP tool and automatic report. The fixture does not write the proposed file or contact a provider.
