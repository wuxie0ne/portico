# Review work in Plannotator

[User guide](guide.md) · [Gateway configuration](setup.md#configuration) · [Upstream Inbox](https://plannotator.ai/docs/reference/inbox/)

Read Markdown beside a terminal, mark a passage and review the exact feedback before sharing it. The built-in reader works without an Inbox, a task or a model account.

## Annotate an ACP answer

Select **Plannotator** in an [ACP conversation](agents.md#run-and-review). The first reply streams while the reader loads. If you scrolled up, selected text or started searching, choose **Annotate in Plannotator** when ready. Later questions and replies continue below the first. Older answers stay available for annotation while the agent writes.

Use **Contents** to choose a question or a section within its answer. The magnifying glass in the pane header searches this conversation. Choose **Latest** to follow new text again. Switch to **Chat** to inspect tools and agent activity. Approvals and **Stop turn** remain available outside the document.

1. Select text in a completed reply, choose **Comment**, write your note and submit the comment. Repeat in any other reply. Use **Annotations** to inspect, edit or delete a note. Use **Resume** or **Continue editing draft** to finish an interrupted comment.
2. With **Message** selected as the send mode, choose **Append to draft**. Portico places the comments after any text you already wrote. Each passage identifies its source reply. **Nothing has been sent yet.**
3. Read the draft and add any instructions. After changing a comment, choose **Update annotations in draft** to replace the unedited copy. Editing the copied words yourself makes them independent. Check for duplicates before appending again.
4. Send the message. Confirmed comments leave the margin and remain in the sent message. New or revised notes stay available for another reply. If delivery is uncertain, check its status before sending again. In an ended conversation choose **Copy feedback**.

The host keeps [limited history](agents.md#limits-and-recovery). If it drops older text while you are reviewing it, your comments stay with the original passage. Use **Show latest chat** to read new messages, or **Load latest** when no notes need the old text. A reader error leaves Chat available. Choose **Retry** to reopen the reader with its last reported draft.

Unsent comments live only on this page. A [temporary screen lock](guide.md#automatic-locking) keeps the last draft the page received. Reloading, signing out or removing the host clears it. Ordinary terminal programs keep their own interface and never feed this view.

## Annotate Markdown

Open **Plannotator** in the inspector or type `>annotate` in Quick switch. With an Inbox configured, choose **Annotate Markdown** above the discussion list. You can also start from the material you are reading.

- **Pasted Markdown** — Copy a passage or a whole document into the reader. Choose **Annotate** or press Ctrl+Enter (Cmd+Enter on macOS) in this field.
- **Markdown file** — Choose **Annotate in Plannotator** in the preview or editor. The snapshot includes unsaved text. A partial preview only covers the displayed portion. Editing the file later leaves this snapshot unchanged.

Select a passage and choose **Comment**, or use **Global comment** for the whole document. Finish any open comment, then choose **Review feedback** at the bottom. Add a note if needed. Check the quoted text and the destination. **Copy** works without a terminal. Choose a terminal explicitly. **Append to draft** adds text after any existing browser draft. Check the program in that terminal before using **Insert only** or **Send with Enter**. A shell can execute pasted lines. Switching focus does not retarget an open review.

**Recent on this page** holds up to 16 snapshots. The reader removes older unmarked snapshots first. Remove a snapshot from the list to discard local notes. Reloading, closing the page or signing out clears them. No edits go back to the file. Pasted text and local feedback stay separate from Inbox discussions.

## Optional discussion history

Plannotator Inbox owns its own history and delivery. To exchange snapshots in discussions, choose one of the two integrations below. Both are off by default.

## Use the workspace Inbox

Open **Settings → Hosts and gateway → Plannotator**, choose the inspector tab or enter `>plannotator` in Quick switch. Choose a discussion to see the latest request and earlier replies. Select a Markdown attachment to open the sent snapshot in the inspector. For an agent message without attachments, choose **Review message** to open its text in the same reader. On a desktop, dock the inspector to work beside a terminal. Drag the divider to resize. **Expand review panel** gives the document the whole window. **Restore review panel** keeps the same review open next to the terminal.

1. Use **Contents** to navigate. On a phone or a narrow panel the side panels fold away. In **Markup**, select text for a floating menu with Copy, Delete, Comment, Quick label, a thumbs up and Cancel. Delete marks a proposed removal. The sent document is immutable. Switch to **Comment** to write on each selection or **Pinpoint** to choose a block. Use **Global comment** for the whole document. Add the comment to the local review. Select a comment to return to its passage.
2. Return to the discussion to check the context or switch tasks. Reopening the attachment restores the reading position and comments. Use **Resume** to finish a draft. If sending is disabled, select the unfinished comment prompt above the reply box. It reopens the matching document and draft. Submit the comment or use its trash icon to discard it. Escape keeps the draft. For an edit to an existing comment, use **Save** or **Cancel**.
3. Use **Review feedback** to inspect the combined text. Feedback from multiple attachments in the thread goes into one reply. Check the filenames, abbreviated hashes, comments and recipient. Optionally add a message and choose **Send reply**. A connected agent may start another turn. Selecting a passage or closing the reader never sends a message.
4. When a new version arrives, refresh the discussion. Same-name Markdown attachments in this thread appear in send order in the version selector. **Compare previous** opens the preceding pair in a read-only view. **Back to review** returns to the selected snapshot. Old comments stay with their original version.

Discussion text and plain text attachments also support **Quote selection**. The panel checks for new messages while visible. After an interrupted send, refresh the discussion and check for the reply. If it arrived, choose **Discard local draft** to clear the local copy and its annotations. A new message or Inbox restart requires reviewing the recipient again. Portico targets the latest agent message and never types into a terminal.

**What survives.** The reader keeps unfinished comments and unsent feedback in this page's memory across panel changes and a temporary screen lock. Reloading the page, signing out or closing the tab discards them. Other devices can read the sent snapshots and replies. Sent feedback is a text reply with context. It does not create permanent markers in the upstream Inbox.

Use **Options** to switch between clean and grid layouts, toggle wide text or change the reader theme. On wide screens, **Focus** hides the side panels.

The local reader uses Plannotator's own Markdown viewer, syntax highlighting, diagrams and annotation controls. Some upstream controls use English. External resources, HTML execution, image uploads and public sharing are unavailable here. Use the original Inbox for interactive HTML and Inbox question cards. Answering a question inside a Markdown document contributes text to the reply. It cannot approve execution or settle an Inbox card.

### Configure the gateway

1. Run Plannotator 0.29.60 on the gateway machine under the gateway account. To keep harness configuration separate, set `PLANNOTATOR_INBOX_CONNECT=0` and `PLANNOTATOR_INBOX_NOTES=0` before running `plannotator inbox --no-open` with a dedicated home.
2. Remove any `ade_plannotator` destinations. Set the absolute path to the private Inbox registry in the [gateway configuration](setup.md#configuration).

   ```json
   {"ade_plannotator_inbox": "/home/user/.plannotator/inbox/inbox.json"}
   ```

3. Restart the gateway and sign in. Every signed-in gateway client can now read and reply to this profile. Keep the registry private (mode 0600). Remove the field and restart to disable access.

The browser uses only Portico's origin, including over HTTPS behind a proxy. Bypass caching for authenticated API requests. No Inbox listener needs external exposure. The gateway checks loopback health and instance identity and returns selected fields only. This adapter uses a version-specific window protocol. Verify the real round trip below before supporting a new version. Responses over 8 MiB and reply requests over 128 KiB are rejected.

## Open an Inbox

For existing external destinations (`ade_plannotator`), select Plannotator in the same places. Check the name and address before opening a destination. Switching terminals never redirects an open Inbox.

- **Open in panel** loads the Inbox alongside your work. Use the inspector controls to dock or float it, drag the divider to resize it, or expand it to read a long document. Hiding the panel or switching inspector tabs keeps this browser page's frame alive.
- **Open in new tab** opens the configured root. Use it for an independently authenticated site, for a longer review or when embedding is blocked. In the panel, the reload control returns to the root and the back arrow closes the view. Neither control stops Inbox or an agent.
- **Lock and recovery**. A cross-origin frame's keyboard and pointer events do not reset Portico's idle timer. Locking Portico, signing out or reloading the page unloads the frame. Recovery of unsent work depends on Plannotator. Sign out of any separate Inbox window independently.

If you see a blank or refused frame, open the address in a separate tab. Check the instance, sign-in and both frame policies. Portico cannot read a cross-origin page's status or current thread. Do not resubmit a reply until you have checked the original thread.

## Configure a local instance

1. Start the [official Inbox](https://plannotator.ai/docs/reference/inbox/) on the browser computer. For a trial, set `PLANNOTATOR_INBOX_CONNECT=0` and `PLANNOTATOR_INBOX_NOTES=0` before the first start to opt out of automatic harness registration and instruction-file updates. Run `plannotator inbox --no-open` and note its address.
2. Merge the following entry into the [gateway configuration](setup.md#configuration). Substitute the printed port. Keep the Portico address on `127.0.0.1` and the Inbox address on `localhost` so they have different cookie hosts.

   ```json
   {
     "ade_plannotator": [
       {"name": "Studio", "origin": "http://localhost:39015", "embed": true}
     ]
   }
   ```

3. In the corresponding Plannotator profile's `~/.plannotator/config.json`, merge the exact **Portico** origin into the trusted parents. Substitute your gateway port.

   ```json
   {"inboxFrameAncestors": ["http://127.0.0.1:17835"]}
   ```

4. Restart that Inbox and gateway when convenient, sign in again and check the displayed host before sending feedback. If the Inbox port changes, update the gateway entry. Remove both entries and restart to withdraw the integration.

Only allow a parent you trust to display controls honestly. Keep the origins separate even when the services run on the same machine. A port number alone does not isolate cookies.

## Reach it from another device

For external destinations, a local address always refers to the browser machine. Portico omits local entries on the private HTTPS gateway. If you access a loopback gateway through an SSH tunnel, check the browser-side mapping before opening a local Inbox.

For an external destination on another device, add a dedicated HTTPS address that the browser can reach and authenticate independently. For example, a link-only destination can use `{"name":"Studio remote","origin":"https://inbox.example.net"}`. In this mode Portico does not proxy requests, start listeners or pass your login to Inbox. [TCP forwarding](guide.md#forward-a-tcp-port) alone does not authenticate clients.

- Keep the default link-only mode for the official tailnet and device endpoints. They do not accept the local frame allowlist. Use a different hostname from the Portico gateway.
- For an existing independently authenticated HTTPS deployment serving the local Inbox window, check [upstream framing support](https://github.com/backnotprop/plannotator/issues/3597). Allow the exact HTTPS Portico parent with `inboxFrameAncestorsRemote` on the Inbox side, then set `embed` to true on the corresponding gateway entry. Confirm the proxy enforces authentication, preserves the upstream security checks and supports browser sessions in a frame. Keep a standalone link when third-party cookie policies or the identity provider prevent this.

The gateway accepts up to 16 unique names and origins. Use a bare HTTPS DNS origin or an explicit local `http://localhost:port`. Omit credentials, paths, query parameters and fragments. No entry is opened automatically on login.

## Work with an agent

For a low-intrusion workflow, point the agent at the [project review skill](../.agents/skills/portico-review/SKILL.md) on the gateway machine. In a harness that discovers project skills, ask “Use $portico-review to send the design for review, wait for my comments and return a revision to this discussion.” The skill uses the local Inbox CLI and jq. Use the profile that owns the configured registry. No global plugin, model credentials or changes to the user's TUI are required.

- **Codex.** From the project root, ask for `$portico-review`. If the current session started before the skill was added, start a fresh one or point it directly at the skill file.
- **Pi.** From the project root, use `pi --skill .agents/skills/portico-review/SKILL.md` and invoke `/skill:portico-review`. This loads just the skill for the session without granting trust to the whole project.

The project skill is optional. Portico does not install it on remote execution hosts. Isolated discovery checks used Codex CLI 0.180.0 and Pi 1.12.0 without model accounts.

A CLI-only session must read the feedback while it runs or retrieve it on a later turn. After its wait ends, tell it to continue the same review. For a running harness with automatic pickup, use the [Codex MCP](https://plannotator.ai/inbox/agents/codex/) or [Pi extension](https://plannotator.ai/inbox/agents/pi/) integration separately if you want live replies. Keep one thread per task and attach revised files in that thread. When a terminal conversation changes the plan, reconcile previous annotations and retire outdated questions. A reply can start another turn. Keep execution approvals in the harness and distinguish discussion from authorization to change files.

## Verification

Run `mise run check plannotator` for an isolated browser test with a real terminal and a simulated Inbox origin. It checks explicit opening, keyboard isolation at the PTY, selection, draft continuity, phone controls, logout and the local reader across a screen lock.

For the optional real round trip after [test setup](testing.md#browser-and-protocol-scenarios), use a downloaded Plannotator binary. The test creates temporary gateway, host, core and Inbox state. It selects the second of two identical passages, resumes a comment draft, checks its location, sends feedback, reads the Chinese text through the CLI, compares revisions and checks uncertain delivery and phone controls.

```sh
mise run browser-build
PLANNOTATOR_TEST_BIN=/absolute/path/to/plannotator mise exec -- python -m tests.plannotator_live
```

Append `--explore` for a manual local trial. Follow the printed sign-in instructions in another terminal. The sample thread has no agent. Stopping the trial discards its temporary state. Do not use it for work you want to keep.

## Earlier delivery experiment

| Exercise | Observed on Linux arm64 with headless Chromium |
| --- | --- |
| File review | A second browser context at 390 × 844 saw the pending annotation. After Send, the script read the filename, line, selected Chinese text and comment. The revised attachment showed the earlier version. |
| Development loop | The script read a choice to implement. The experimenter then wrote and tested a temporary TypeScript filter for closing file tabs and attached the result. The five messages survived an Inbox restart. |
| [Codex](https://plannotator.ai/inbox/agents/codex/) 0.180.0 | A text reply and a subsequent selection comment each reached a new turn in the same TUI through MCP and the local queue. After exiting Codex, a browser reload still showed the feedback. The model was scripted. No model account, real repository change by that TUI or autonomous implementation was tested. |
| Cross-origin frame | A disposable local parent on another port failed by default. After allowing its exact origin in `inboxFrameAncestors` and restarting Inbox, an in-frame reply appeared once in the script thread. A parent fetch could not read the Inbox page. The test origin was removed. |

One short launcher check ended after handoff before a model request was observed. A repeat with a fresh profile and a longer wait confirmed delivery. This is insufficient evidence for a latency guarantee. Test busy and closed sessions, interrupted delivery, competing TUI edits, real devices and [Pi](https://plannotator.ai/inbox/agents/pi/) separately.
