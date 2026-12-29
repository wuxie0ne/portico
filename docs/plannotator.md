# Review work in Plannotator

[User guide](guide.md) · [Gateway configuration](setup.md#configuration) · [Upstream Inbox](https://plannotator.ai/docs/reference/inbox/)

Read a document and return feedback without launching a terminal or agent. Plannotator owns the discussion history. Choose one integration per gateway. Both are off by default.

## Use the workspace Inbox

Open **Settings → Hosts and gateway → Plannotator**, choose the inspector tab or enter `>plannotator` in Quick switch. Choose a discussion and expand a file to read the snapshot sent with that message. Select text, choose **Quote selection**, add your comment and choose **Send reply**. Quotes are editable text in a person reply. File quotes include the name and abbreviated snapshot hash. Sending can wake a connected agent.

The panel checks for updates while visible. Refresh to read new messages. Drafts stay in memory across panel changes and a temporary lock. Reloading the page or signing out discards them. After an interrupted send, check the thread before trying again. A new message or Inbox restart requires reviewing the recipient again. Portico targets the latest agent message and never types into a terminal.

This view supports Markdown, text snapshots and ordinary replies. Use the original Inbox for structured question cards, anchored annotations, approvals and other upstream controls. A plain reply does not settle a question card. For this workflow, ask the agent to use ordinary Markdown questions.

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

Use the [Codex MCP](https://plannotator.ai/inbox/agents/codex/) or [Pi extension](https://plannotator.ai/inbox/agents/pi/) integration separately if you want live replies. Keep one thread per task and attach revised files in that thread. When a terminal conversation changes the plan, reconcile previous annotations and retire outdated questions. A reply can start another turn. Keep execution approvals in the harness and distinguish discussion from authorization to change files.

## Verification

Run `mise run check plannotator` for an isolated browser test with a real terminal and a simulated Inbox origin. It checks explicit opening, keyboard isolation at the PTY, selection, draft continuity, phone controls and logout.

For the optional real round trip after [test setup](testing.md#browser-and-protocol-scenarios), use a downloaded Plannotator binary. The test creates temporary gateway, host, core and Inbox state. It selects text, sends a Chinese comment, reads it through the CLI and posts a follow-up in the same thread.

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
