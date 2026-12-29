# Plannotator Inbox workspace experiment

[Product direction](direction.md) · [Page design](page-design.md) · [Upstream Inbox](https://plannotator.ai/docs/reference/inbox/)

Can someone review a document, ask for a revision and inspect the result without returning to the terminal between turns? Can they reopen it after the agent exits? A local experiment demonstrated both paths with synthetic data. Portico does not yet ship an Inbox pane.

## What to try

1. Run [Plannotator 0.29.60](https://github.com/backnotprop/plannotator/releases/tag/v0.29.60) in a private home with a disposable project. Use a clean environment without account credentials or inherited session IDs. Set `PLANNOTATOR_INBOX_CONNECT=0`, `PLANNOTATOR_INBOX_NOTES=0`, `PLANNOTATOR_BROWSER=none` and `PLANNOTATOR_SHARE=disabled`. Start `plannotator inbox --no-open` and open the printed loopback address. Keep this instance separate from existing profiles.
2. From that project, use `plannotator inbox call send_message` with a JSON object containing a subject, body and Markdown attachment. Select a sentence and add a comment. Check the draft in another browser context before pressing Send. Read it back with `plannotator inbox call read_thread` and the returned `thread_id`. Script messages need an explicit read.
3. Revise the file and attach it again using the person's message ID as `reply_to`. Include a [choice](https://plannotator.ai/docs/guides/questions/) to implement or keep discussing. Check the answer before implementing. Send the tested change back to the same thread. Restart Inbox and reopen the thread without an agent.
4. For active delivery, run an interactive Codex TUI with a disposable local Responses fixture and a session-only stdio MCP server running `plannotator inbox mcp`. Inbox must find the same Codex executable and profile. Keep the TUI idle after its first message. Reply in the browser, have the fixture request another attachment in the same thread, then annotate it. Check both new user turns at the fixture. A browser delivery label alone cannot establish that a turn ran.

## Observations

| Exercise | Observed on Linux arm64 with headless Chromium |
| --- | --- |
| File review | A second browser context at 390 × 844 saw the pending annotation. After Send, the script read the filename, line, selected Chinese text and comment. The revised attachment showed the earlier version. |
| Development loop | The script read a choice to implement. The experimenter then wrote and tested a temporary TypeScript filter for closing file tabs and attached the result. The five messages survived an Inbox restart. |
| [Codex](https://plannotator.ai/inbox/agents/codex/) 0.180.0 | A text reply and a subsequent selection comment each reached a new turn in the same TUI through MCP and the local queue. After exiting Codex, a browser reload still showed the feedback. The model was scripted. No model account, real repository change by that TUI or autonomous implementation was tested. |
| Cross-origin frame | A disposable local parent on another port failed by default. After allowing its exact origin in `inboxFrameAncestors` and restarting Inbox, an in-frame reply appeared once in the script thread. A parent fetch could not read the Inbox page. The test origin was removed. |

One short launcher check ended after handoff before a model request was observed. A repeat with a fresh profile and a longer wait confirmed delivery. This is insufficient evidence for a latency guarantee. Test busy and closed sessions, interrupted delivery, competing TUI edits, real devices and [Pi](https://plannotator.ai/inbox/agents/pi/) separately.

## Proposed workspace behavior

Give Inbox its own optional workspace pane, reachable through Quick switch by host even with zero terminals or agents. Show the host and project with the thread. Keep the original terminal available for commands, permissions and recovery. Closing the pane should leave the Inbox and harness running. An unavailable instance should show its identity and a retry or independent open action. Never launch an agent as a side effect of reading.

Keep documents in the project and discussion in Inbox. Tie each review to a revision. When the TUI changes the plan, retire stale questions and reconcile older annotations before editing. A reply can start a turn. Treat discussion, permission to revise a document and permission to run a change separately. Preserve harness approval checks. Never inject replies into a terminal or automatically retry uncertain delivery.

Start with an independent tab. The [gateway browser policy](../server/internal/web/auth.go) currently excludes external frames. [Upstream framing](https://github.com/backnotprop/plannotator/blob/v0.29.60/docs/agent-guides/inbox-phones-and-security.md) requires explicit trust in the embedding origin and applies only on the local window port. It grants no parent API access. An allowed parent can visually cover controls. A remote browser's loopback may reach a different machine, and [TCP forwarding](guide.md#forward-a-tcp-port) does not inherit Portico login.

Revisit embedding when we can verify the instance on the intended host from a second device, restrict both origins, and restore the same thread without exposing an unauthenticated listener. Reject a prototype if switching hosts redirects a reply, a remount loses a draft, or frame focus sends a key to the terminal. Until then, keep the independent page available and leave the ADE agent protocol unchanged.
