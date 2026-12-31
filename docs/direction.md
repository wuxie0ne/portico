# Product direction

[Documentation](README.md) · [Design decisions](decisions.md) · [Architecture](architecture.md)

Portico helps one person pick up development work from any trusted device with a connected browser. The work can span machines, terminals and AI agents. A shell on a single machine is enough to get started.

## The experience to protect

Imagine spending an afternoon at a PC with a remote build in one pane and a code review in another. Read an earlier answer while a new one arrives, check the diff, then switch back to a half-written reply. The original panes should still point to the right hosts, the build should still be running if its process is alive, and typing should go exactly where you expect.

This is the test for a new feature. Which part of that trip becomes easier, faster or safer? What does the change cost someone who only wants to open a shell?

## Priorities

| Priority | What success looks like |
| --- | --- |
| Reach the right machine | One browser address reaches local and remote execution accounts. Host, directory and target are visible before a consequential action. A failing host does not obscure healthy ones. |
| Trust the terminal | Typing, composition, copying and full-screen applications remain predictable. Switching, resizing and reconnecting preserve the target. Uncertain input is never replayed. |
| Resume work quickly | Local navigation stays responsive on a poor link. Restoring a view avoids duplicate launches. The user can distinguish pending, failed and unconfirmed work. |
| Work directly with an agent | A native [Agent Client Protocol (ACP) conversation](agents.md) is a first-class workspace view alongside the terminal. Read the answer as it arrives, inspect tool actions and respond to permission requests without opening a shell. |
| Keep the workspace lightweight | Common actions need few steps and work without a model, a repository or a task. Loading an editor, opening a review or configuring an agent is a deliberate choice. |

Make desktop work the first priority. Optimize the browser for long sessions with keyboard navigation, simultaneous panes and precise editing. Phone use is secondary. Keep progress, target switching, short replies and approvals usable on a 6–7 inch screen. Preserve the desktop arrangement. Reuse controls where they fit and leave precision work to a larger screen.

Make the path back to work part of the design of each [page and interaction](page-design.md). A control should be discoverable without learning a command. Opening a tool, receiving an update or changing the window size should preserve the user's target, draft and place in the task. Protect that continuity before adding visual detail or saving space.

Treat [Files as a peer of Terminal](decisions.md#give-files-its-own-pane). Unify file browsing, preview and editing in one Files view using the existing split layout. Let people open Files directly on a host, compare folders side by side and browse on a phone without redirecting the desktop view. Each pane keeps a clear host identity throughout its lifetime.

## Scope today

Terminals and multi-machine continuity take priority over breadth of tooling. A file tree, lightweight edits, diffs and checks help answer questions about running work. A general IDE extension platform, a parallel phone UI and a second set of project-management features would each need evidence that they improve the everyday workflow enough to justify their cost.

AI tools remain optional. Build on the existing [Agents view](agents.md#run-and-review) for native ACP interaction. Keep a CLI’s own interface available in an ordinary terminal. Neither path requires creating a task. Expanding agent orchestration is **deferred**. The product must remain useful without an agent service, model subscription or credentials. ADE means *Agentic Development Environment* and remains in host names and commands.

Help someone returning to a busy workspace spot what needs attention. A focused pane can finish while its user is away. Keep visual signals useful with sound off, and let each browser opt into short, distinct cues. See [attention and acknowledgement](decisions.md#separate-attention-from-focus).

Give each ACP pane a choice between Chat and Plannotator. Let people read several turns as one conversation, find an earlier passage and reply to it while keeping newer work in view. Give priority to immediate typing feedback, the first readable text and continuity during streaming, scrolling and view changes. Moving through received answers must work locally while the connection is stalled. The reader chooses when to bring feedback into the original draft and send it.

Offer program setup on the selected machine using names people recognize. Let people inspect and change the current conversation's [model and reasoning settings](agents.md#conversation-controls) where they write their next message. Keep the terminal independent of these controls.

Keep document review available even when no agent is running. [Plannotator](plannotator.md) is optional. A user can read in the workspace and continue discussing the same task in a terminal without enrolling that terminal in managed agent workflows. Let people annotate a Markdown file or text they paste beside the terminal and expand it for uninterrupted reading. Reviewing a passage should require neither publishing a document nor starting a task. Keep the source untouched and let the reader bring selected feedback back to the terminal draft. Keep the discussion, terminal and unsent notes available on return. Let the reader inspect the collected feedback before sending it.

Open saved HTML reports and PDFs inside the existing file views, including on a phone. A static site with relative links should use the same gateway connection as the terminal. Leave running web applications to the user's development server and port forwarding.

A user can reach a service on a connected machine by [forwarding a TCP port](guide.md#forward-a-tcp-port) on the gateway. Keep this optional and independent of DNS providers. The operator chooses how clients reach the gateway and controls external access.

## Questions worth testing

- **Time to resume.** When a link stalls during a transfer, how long until the focused terminal displays correct output again? Measure recovery, queued input and resource use alongside throughput.
- **Machine identity.** Can a returning host or a new process with the same label ever inherit a pending action intended for its predecessor? Exercise this with separate disposable hosts and interrupted operations.
- **Small-screen continuity.** Can someone find a blocked target, reply once and return to their desktop without displacing the active pane or losing a draft? Verify on real touch devices as well as simulated viewports.
- **ACP continuity.** Can someone run Codex and Pi side by side on a PC, inspect the proposed action in one pane and return to the same draft and reading position in the other? Can they tell whether an approved action succeeded? Test with a live host and distinguish reconnecting from [reopening provider history](agents.md#reopen-history-saved-by-a-program).
- **Review continuity.** When a file changes while a user reads a diff, can they return to the original passage or see why it is stale? Avoid presenting a plausible line number for the wrong revision.

These are evaluation questions. Confirm a product commitment here when it changes priorities. Decisions about retaining conversation transcripts, storing SSH credentials or delegating across hosts remain open. Each changes what data Portico holds or who can act and needs an explicit user decision.

For a proposed change, compare the same user task before and after. Keep the smallest implementation that measurably helps. Record constraints and trade-offs in [design decisions](decisions.md), reproducible evidence in [results](results.md), and implementation details alongside the [owning subsystem](architecture.md).
