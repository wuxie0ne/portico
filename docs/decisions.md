# Design decisions

[Documentation](README.md) · [Product direction](direction.md) · [Architecture](architecture.md) · [Measurements](results.md)

These are the choices that shape more than one subsystem. The [product direction](direction.md) explains what to prioritize. The [architecture](architecture.md) describes how the current implementation works. Use this page to decide whether a proposed change still serves the original constraint.

## Keep execution close to the work

A browser can close, a laptop can sleep and a gateway can restart while a build runs. The execution machine owns its processes, files and agent programs. The gateway gives one trusted user a single address, authentication and shared workspace state. The browser renders views. Losing a view does not by itself end the process.

This costs a second service even on a single machine. Local Unix sockets keep that case small. On other machines use a private HTTPS connection or an existing SSH connection. A new installation method should preserve independent lifetimes and make the target account clear. Hosting mutually untrusted users would require a separate isolation design.

See [host lifecycle](host.md#lifecycle-and-recovery), [gateway relay](../server/internal/web/relay.go) and [host reconnection scenario](../tests/host_return_e2e.py).

## Share the arrangement, keep intent local

A workspace describes where to find work. A browser page decides what has focus and whether to accept terminal input. Sharing the latter would let a phone unlock a desktop or a second window redirect the next keystroke. Desktop pages start with input enabled and phones start locked. Reconnecting a pane follows the page setting. Changing focus does not transfer a draft to a different host.

Revision conflicts can require a choice between local and shared changes. Prefer that friction to silently replacing a layout. A saved template may suggest a new launch. Returning to an existing target requires its identity, even if several terminals have the same label and working directory. Revisit shared selection only for an explicit follow mode with a visible way to leave it.

See [layout synchronization](../frontend/workspace/sync.ts), [template tests](../frontend/workspace/templates.test.ts) and [page input](../frontend/app/page-input.ts).

## Separate attention from focus

See [session alerts](terminal.md#session-alerts), the [browser implementation](../frontend/app/alerts.ts) and the [split and sound check](../tests/alerts_e2e.py). The [offline audition](assets/alerts.html) illustrates the earlier single-dot alternative.

Someone can leave a focused Codex pane running and return after several other sessions finish. Keep host colors on the icons. Use a small orange dot for a request, red for failure and green for completion in the sidebar, pane header and tab. In a split tab, replace the count badge with a fixed miniature of the split tree. Keep one dot per pane, using a neutral dot for an empty position. In a left pane beside two stacked panes, a horizontal row made it hard to tell which right-hand pane needed a reply. The map sacrifices an explicit number and ignores exact ratios to keep positions legible. Revisit if the four-pane limit changes. Keep text labels available. Pulse new dots for up to 15 seconds, then hold them steady. Respect reduced motion. This bounds distraction while keeping a missed event visible.

A deliberate visit or interaction acknowledges only the target pane. Acknowledging a completion clears its dot. A request or failure stays steady until resolved. Focus alone, layout restoration and automatic navigation acknowledge nothing. A new event can draw attention again. Indicators never move focus or submit input.

Keep sound and visual cues independent. Sound starts off per browser. When enabled, include the focused pane by default and allow opting out. Use a rising pair for a request, a lower pair for failure and a single soft tap for completion. Combine bursts over roughly one second. Ignore progress, initial snapshots and reconnect replays. Avoid duplicate sound from multiple pages or system alerts. The extra distinction between failure and a request earns its place only if listeners can tell them apart. Revisit the sounds after listening on speakers and headphones. Default to Soft and make the other two timbres available for comparison. Keep browser sound optional because a suspended page can miss a cue.

## Give Files its own pane

The previous [Files](files.md) inspector could change directories when terminal focus changed, while a separate file tree needed the inspector for editing. In a split workspace, checking a command in a second project can interrupt work in the first.

Upgrade saved file trees in place, preserving their hosts, paths and layout positions. Give them the full file management and editing controls. Retire both floating and docked Files inspectors. Keep Quick Look and standalone file previews. Leave Git Changes and Terminal Details unchanged in this migration.

### Create and place a pane

Every click on the top Files button creates a fresh pane, even when the same folder is already open. Reusing a matching view could unexpectedly take someone to another tab. Use an empty pane in the current tab first. Otherwise split the whole tab on the right, giving Files about 30% of the width. Open a new tab if space is tight or all four panes are occupied. Keep explicit splits local to the selected pane. Revisit the four-pane limit if ordinary comparisons frequently force a new tab.

Use the active pane’s host and directory as initial defaults. Offer Files directly from a host’s menu even when it has no running terminal. Keep the host fixed for the lifetime of the pane so the destination of a save or upload stays clear. Open another pane to work on another host. Switching terminals, changing shell directories or closing the original terminal leaves Files alone.

Use a folder icon in the host color and the current directory name unless the user supplies a title. Group Files separately in the sidebar so opening or moving a folder leaves terminal numbering intact.

### Read and edit within the pane

Single-click a file to reuse a temporary preview tab. Double-click or start editing to keep it. Support middle-click to close a file tab and an explicit action to open a separate preview pane. In narrow panes, switch between tree and content. In wide panes, show both side by side. Allow toggling the tree and maximizing the pane. Respect manual adjustments where space permits. Opening or editing a file must leave the outer split unchanged to avoid reflowing terminal output.

### Restore views and protect drafts

Share the pane identity, host, initial directory and split layout through the workspace. Remember the current directory, expanded folders, open file tabs, reading and cursor positions and internal widths per device. A new device starts at the initial directory. This costs a navigation step on first use but lets someone check a different folder on a phone without moving the desktop reader.

Within one page, share one in-memory draft per host and file path across panes. Keep scrolling, cursor positions and preview modes independent. Confirm before closing the last view of an unsaved draft. Preserve drafts across tab switches, pane moves and incoming layout changes. Keep transfers independent of pane lifetime. Separate pages and devices rely on the existing [file version checks](internals/files.md#write-conditions) for conflicting saves.

## Return to the task that opened a tool

Someone who opens port forwarding from a filtered Overview expects to find the same subset on return. Someone arriving through Settings expects the first step back to lead to Settings. Keep this history local to the visit. Restore focus only if the original target survives. When it disappears, focus a surviving filter or tab instead of transferring keyboard input to the next result.

The [Settings and Ports flow](../tests/settings_e2e.py) shares a page frame and a return path. Each list still owns its filters, identity and async updates. This costs explicit return logic for each source and avoids synchronizing temporary navigation across devices. Reconsider a broader navigation model if another group of pages needs nested history or browser Back integration.

When choosing a terminal, show just enough additional context to distinguish matching names. Short IDs and path suffixes belong to the display. Only the full host and target identity may determine where a press lands. Preserve the pressed object across background updates, and cancel the operation if it disappears. This defers reranking in an open switcher until the query changes. [Measured clicks during progress updates](results.md#choosing-a-terminal-during-progress-updates) justify the trade-off. Revisit it if stable ordering conceals urgent work during long searches.

Apply the [page design review](page-design.md) to both existing and new controls. Test actual focus, target, request count and geometry when possible. Visual hierarchy and phrasing still need review with real content in both languages.

## Restore the view without replaying the user's actions

A dropped connection can hide the result of a command that already ran. Retrying the connection is useful. Resending keystrokes can run the command twice, possibly at a different prompt. Keep terminal output ordered, disable input during recovery and wait for the live program to echo. A failed or uncertain operation must remain tied to its original target.

For file transfers, a stream ending and a destination committing the file are separate events. For agent requests, a missing response is not proof of failure. Automate a retry only when the end-to-end protocol can identify the same operation and recover its outcome. Never apply that shortcut to arbitrary PTY bytes.

See [reconnect timer](../frontend/transport/reconnect.ts), [cross-host copy](../server/internal/web/copy.go), [protocol](protocol.md) and [agent receipts](internals/agents.md).

## Spend bandwidth on interactive work first

A busy transfer and a keystroke can share the same slow uplink. Observe sustained pressure, pace background traffic and measure how quickly correct terminal output becomes visible. Scope pressure to the affected host. A lower peak transfer rate is acceptable if it keeps the shell usable. Compare upload duration, interactive latency and recovery under the same load before changing that balance.

Ghostty already uses WebAssembly for terminal rendering. Moving more browser logic into WebAssembly would add another build and debugging path. It would not shorten a network round trip. Revisit it when profiling identifies a specific local CPU bottleneck and a comparable experiment improves the full interaction, including cold startup.

See [network policy](../frontend/terminal/network.ts), [upload pacing](../frontend/transport/upload.ts) and [measurements and limitations](results.md).

## Maintain one terminal behavior

Ghostty is the sole browser terminal. A second engine would require two sets of assumptions about IME events, selection, escape sequences and restoration. A WebAssembly failure therefore leaves input disabled and offers a retry. Keep renderer-specific workarounds close to their reproducers.

The host currently uses herdr-core for PTYs. A replacement must solve a reproducible restoration, input, isolation or throughput problem that cannot reasonably be fixed upstream or at the host boundary. Account for existing terminals and compare the same workload before changing runtimes.

See [terminal internals](internals/terminal.md), [Ghostty adapter](../static/ghostty-engine.ts) and [isolated input checks](../tests/terminal_input_e2e.py).

## Let the focused tool own its keys

Portico often runs inside another keyboard-driven application, the browser, while hosting yet another, such as Vim. Defaulting to many workspace bindings makes terminal and editor behavior unpredictable. Give Quick switch one configurable shortcut and a visible button, including with the sidebar hidden. The search field makes the second step explicit. There is no invisible prefix timer or delayed replay.

Additional direct bindings trade fewer keystrokes for potential conflicts. Once a key belongs to a workspace action in the current context, an unavailable action must not leak it to the foreground process. Disabling a binding only releases Portico's claim. The operating system or browser may still handle it. Consider another default only after measuring repeated navigation and checking the intended platforms and affected programs.

See [binding policy](../frontend/keyboard/bindings.ts), [command dispatch](../frontend/app/commands.ts), [PTY assertions](../tests/terminal_history_e2e.py) and [editor protection](../tests/file_e2e.py).

## Keep installation and maintenance small

The two Go executables deploy independently. The gateway embeds the matching web client. TypeScript modules own browser behavior and build-time asset preparation. Python is confined to test clients, simulated peers and measurements. A production build can run without the test environment. The editor and its language support load on demand.

Updating the gateway can require a browser reload. This is cheaper to maintain than keeping parallel browser contracts indefinitely. Preserve user data with explicit, bounded imports where needed. Treat the independently deployed host protocol as a separate compatibility boundary. Revisit bundling or dependency choices with cold-load measurements and a concrete operational need.

See [build tasks](../mise.toml), [browser packaging](internals/browser.md), [local data import](../frontend/workspace/storage.ts) and [host protocol](protocol.md).

## Forward TCP at the gateway

Two execution hosts can run services on the same loopback port. A user with a reverse proxy can route two existing hostnames to distinct gateway ports. A user on a private network can bind a specific gateway IP instead. Both workflows use the same [forwarding records](../server/internal/web/port_forward.go) across workspaces and browser sessions.

A TCP stream preserves application protocols and half-closes. The operator supplies client authentication and any external TLS or DNS configuration. A browser login authorizes management only. Make this exposure visible before enabling a row, default to loopback and limit destinations to the selected host's IPv4 loopback. Revisit the boundary if common applications need protocol-aware access controls. The [TLS integration test](../tests/test_ports.py) checks restart, delivery and explicit shutdown.

## Keep static reports on the existing gateway connection

A user should be able to follow a report from a phone through the same accelerated gateway as the terminal. The [preview](internals/files.md#static-site-previews) preserves relative URL structure, so the browser resolves links and compressed scripts without rewriting the site's files or allocating a port. This intentionally excludes applications that require a server.

A sandbox that runs scripts without same-origin access can lose the strict login cookie on subrequests. Keep the main login unchanged. Require an explicit trust decision for the selected directory and use a separate read-only cookie scoped to one preview. Some browsers may block that cookie. Revisit the approach if [multi-page report tests](../tests/documents_e2e.py) fail on supported devices. Never grant both scripts and same-origin access to a report.

A saved Three.js page can stay on its loading message even with local scripts enabled. Its import map may refer to a public package CDN. Let the reader approve each recognized script source for one preview. The browser contacts that CDN directly and gives its code the same access as other preview scripts. Keep sources unchecked by default and limit the permission to script loading. This avoids adding a URL proxy to the gateway. Revisit the [supported sources](files.md#read-html-and-pdf-files) when another saved document provides a reproducible use case.

## Give ACP conversations their own workspace view

Use the existing [ACP service](internals/agents.md) for Portico’s native conversation interface. Keep the terminal responsible for a CLI’s own UI. Terminal output mixes answers, progress and tool output. Capturing answers separately previously required program-specific launchers. ACP already provides structured conversation events, tool actions and permission requests with an identifiable owner. On a desktop this lets someone read a long answer, inspect an action and keep a second pane available for a terminal or another conversation.

Keep both views on the same bounded transcript. A reader for the latest answer alone forced a switch back to Chat to compare two proposals. Mount one optional sandbox per open Plannotator pane. Show incoming Markdown immediately, append each completed reply as stable blocks and let people annotate earlier replies as the next one arrives. Parsing each reply separately also keeps an unfinished code fence from swallowing the next question. Keep tools, approval, cancellation and message delivery with the owning pane. Revisit annotation during generation if the viewer gains stable anchors for partial Markdown.

Carry local comments across turns only while their source stays identifiable. Replacing an earlier passage, even with similar wording, can silently move an instruction to the wrong place. Keep the original text available when history is trimmed and let the user inspect newer messages in Chat. This trades some browser memory and an occasional extra switch for reliable quotations. Keep draft updates explicit and clear only the exact notes confirmed by the original conversation. Revisit this choice if people need to resume unsent reviews across devices and the provider can supply stable message identities.

Keep [conversation controls](agents.md#conversation-controls) in one row in both views. Codex and Pi [report different settings and commands](results.md#conversation-controls). Show the choices the active program offers and wait for its confirmation before enabling Send. Keep permission policy read-only so changing working mode cannot also grant access. Narrow panes take one more click to change a setting, preserving space for the draft and send target. Revisit which choices stay visible if repeated trips to the panel slow down two-pane work.

Keep Agent setup visible in the launch dialog. Asking a first-time user to edit a profile without identifying the file left an empty picker with no useful next step. A host may check for known programs on demand. Enabling one requires an explicit command from its local account. This costs one visit to a terminal and keeps command selection and executable paths with the host operator. Apply only a matching new entry so existing conversations can keep running. Revisit browser installation if a host can offer an explicit installation policy and recovery from partial downloads.

Keep scrolling local in both ACP views. A full-screen CLI can own wheel events and redraw over the network. The browser already has a bounded conversation and can move through it independently of transport. Use a single poll for two visible conversations to avoid an extra round trip in the common desktop layout. The trade-off is a larger combined response when two histories change. Revisit the transport if [measured gaps](results.md#desktop-acp-interaction) remain dominated by request latency.

Prioritize Codex and Pi through the existing ACP client. Compare [actual adapter behavior](results.md#desktop-acp-adapters) before introducing a dedicated driver. A separate driver would make Portico responsible for tracking another protocol and its permission semantics. The native view depends on each provider’s ACP support. Expose capabilities as available and preserve ordinary terminal access. Exercise the [approval and return path](agents.md#try-without-a-model) before expanding provider-specific controls. Revisit the boundary if a common interaction cannot be expressed through ACP across supported providers.

## Keep Inbox independent of a terminal

A reader can return to a design after its authoring session ends. Prefer [Plannotator in the workspace](plannotator.md) on the existing HTTPS connection. Direct access from remote devices proved slow and required independent connectivity. Keep explicitly configured [external frames](https://github.com/backnotprop/plannotator/issues/3299) available for installations that need the complete upstream controls.

Use a small gateway adapter for a private local Inbox. Serving the entire upstream application on the gateway origin would give its scripts access to the terminal workspace. The adapter trades full feature parity for a limited API, one login and no second browser connection. It ties us to a tested upstream version. Revisit when upstream offers a stable client protocol. Keep approvals and execution separate from ordinary replies.

## Load the document reviewer on demand

Reviewers wanted the reading and commenting experience of [the share page](https://share.plannotator.ai/). Its [example](https://github.com/backnotprop/plannotator/blob/v0.29.60/packages/editor/demoPlan.ts) is ordinary Markdown. The [official UI package](https://github.com/backnotprop/plannotator/blob/v0.29.60/packages/ui/README.md) supports a host supplying its own data, drafts and delivery. Use those components in an isolated [local reader](internals/browser.md#plannotator-reader) to keep the document on the gateway, retain the original thread and avoid coupling terminal startup to React. The original modal blocked the terminal during review. Keep the reader inside the existing resizable inspector so people can check a command or answer a question beside the document. Expand it in place for the full layout. Reparenting an iframe would reload the review. On a narrow panel use the compact document header and open the contents and annotations on demand. A single return action leads to the original discussion or the local reading list.

Use [Markdown files and explicit paste](plannotator.md#annotate-markdown) for local review. A file or pasted snapshot gives annotations stable line references. Following agent replies required per-program launchers and an additional host connection, and completion hooks delayed reading until generation ended. Keep review independent of the agent lifecycle. Revisit automatic capture only if users need it and a stable shared interface can supply Markdown without intermediating the terminal session.

The cost is a larger executable and a separate first document load. Local annotation positions last only in this browser page. Sent feedback travels as inspectable text, so another device can read it without that page's draft data. Revisit if the official API offers durable cross-device comment anchors or if [measured load time](results.md#workspace-document-review) makes short reviews difficult.

## Recording the next decision

When a real workflow changes, update the relevant section in the same change. State the user constraint, what was chosen, the cost someone pays and the evidence that would justify reconsideration. Link the implementation and a test or measurement. Put a decision affecting only one subsystem in its own design note. Keep proposed work in [direction](direction.md) and superseded implementation details in Git.
