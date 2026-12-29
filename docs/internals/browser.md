# Browser startup and dependencies

[Architecture](../architecture.md) · [Protocol](../protocol.md) · [Testing](../testing.md)

The Go gateway embeds the browser application. A page starts from the entry document and loads one application module. Terminal and editor modules load on demand.

## Startup and module boundaries

The [page entry](../../frontend/app/main.ts) initializes the native DOM controllers synchronously after parsing and starts the session once all handlers are installed. Controllers import operations directly from the owner of each binding. Some controllers refer to each other through callbacks. Reading a peer's state during module evaluation would make those cycles sensitive to import order. Keep effects in initialization functions and move shared transitions into independent strict TypeScript modules.

The [strict project](../../tsconfig.json) checks state, transport, editor and Markdown modules. The [UI project](../../tsconfig.ui.json) checks DOM controllers with more permissive null and parameter inference. The [probe configuration](../../tests/tsconfig.json) extends it for `mise run check-ui`. A production build needs no probe source or Python environment. Keep new stateful logic in the strict project. ESLint checks browser globals and translations. esbuild links the same sources for production and the [disposable browser probe](../../tests/browser-probe.ts). Only the latter exposes internal bindings for integration tests.

| Owner | Local decisions | Browser integration |
| --- | --- | --- |
| Workspace | Identity, split trees, membership, local focus, revision conflicts | DOM focus, storage and workspace reads and writes |
| Keyboard | [Physical keys, platform defaults and binding conflicts](../../frontend/keyboard/bindings.ts) | [Focus and action dispatch](../../frontend/app/commands.ts), settings and local storage |
| Agents and tasks | Transcript deltas, receipt lookup, task versions, checkout ownership and check grouping | Polling, prompts, approvals and notifications |
| Files | Search ranking, host paths, reference validation and patch coordinates | File requests, editing and rendering |
| Terminal and transport | Probe timing, background budgets, revision feeds, retries, transfer admission and upload acknowledgements | Terminal engine, visibility, user input, progress and cancellation |

Host, pairing, task, check and session errors with user-facing details carry stable `portico.*` codes in the gateway response body. Keep HTTP status and credential headers independent of the wording. The [browser catalog](../../frontend/i18n/messages.ts) resolves known codes. Refresh existing tabs after updating the gateway to load new translations. The [contract check](../../tests/test_gateway_messages.py) compares the code sets, and TypeScript requires each code to reference a catalog entry. Static labels also use the catalog. ESLint checks literal translation calls and the HTML check covers template labels.

## Plannotator reader

The [shared frame](../../frontend/app/reader-frame.ts) opens an [authenticated empty shell](../../server/internal/web/reader.go) for a [local reading](../../frontend/app/reading.ts), an [ACP conversation](agents.md#conversation-updates) or an [Inbox review](../../frontend/app/inbox-review.ts). Only the last can deliver a discussion reply to Inbox. The [local controls](../../frontend/app/reply-review.ts) prepare visible feedback for copying or adding to a draft. Require a manual destination and an explicit draft action. A screen lock closes the frame.

The sandbox omits same-origin access and blocks network connections. Only public reader assets accept anonymous cross-origin imports. A fresh [channel](../../reader/protocol.ts) connects the opaque frame to its exact parent. The parent checks the source window, sends a snapshot or comparison and owns delivery. Only an ACP conversation receives subsequent turns on that channel. Never put document data in URLs. Activity pulses from trusted input contain no typed content. Aborting a view closes its port and removes its frame. Each document independently [guards held keys](../../frontend/keyboard/repeats.ts) so a key cannot start entering text elsewhere on repeat.

The [React entry](../../reader/index.tsx) uses official Plannotator components. The iframe width controls the toolstrip and side panels. Resizing the inspector keeps the same frame and browser focus stays with the control that received the input. While waiting for the first document, the reader [loads the Latin subsets of Inter and Geist Mono](../results.md#finishing-a-long-reply-in-plannotator) to avoid a second layout pass on long replies. Inter reuses the workspace URL. Keep Geist Mono inside the sandbox and check actual font transfers when changing dependencies. Its [build](../../scripts/build-reader.ts) and [type checks](../../tsconfig.reader.json) are independent of the terminal entry. The gateway embeds only reachable chunks and license notices. Keep the page's CSP separate from the workspace policy. Keep uploads, external images, server sync, WebMCP and persistent storage disabled. When updating UI packages, test a real attachment with [the CLI exercise](../plannotator.md#verification), including the editor's pending comment behavior, mobile controls and lazy difference viewer.

The [draft model](../../frontend/workspace/inbox-review.ts) scopes local coordinates to the thread, message, attachment ID and full sent digest. The filename only groups revisions for comparison. A message review belongs to its own message ID. Unfinished text blocks sending. The parent exports completed comments and the general reply together. After a lost response it keeps the draft until the user checks the thread. A full reload clears local annotations.

## Settings and management pages

[Settings and Ports](../../static/index.html) share the `managementPage` frame. Its title and Back control stay outside the scrolling `managementBody`. The [frame and switch styles](../../static/style.css) define the common reading edge, target sizes and state cues. [Settings](../../static/settings.css) and [Ports](../../static/ports.css) use the available content width to reflow labels and actions. A native checkbox exposes its checked state. The forwarding button uses `role="switch"` with the last acknowledged `aria-checked` value and a separate listener status.

[Settings navigation](../../frontend/app/settings-navigation.ts) captures one return path. The task board restores its own selection and scroll positions. The workspace verifies the original pane and target before returning focus. The phone avoids opening a keyboard as a side effect of navigation. Leaving Settings clears the password form.

Keep record identity in the owning controller. [Machine rows](../../frontend/app/machines.ts) and [TCP forwards](../../frontend/app/ports.ts) update controls in place so polling or a slow change preserves focus. A refresh can read a new revision after an uncertain result. It cannot repeat the write. See the [page review](../page-design.md) and [browser checks](../testing.md#page-behavior).

The [DOM helpers](../../frontend/app/dom.ts) keep `progressDelay` separate from the immediate guard against repeated actions. Use `bindRefresh` for an explicit refresh button with a refresh icon. The reader returns true only for a confirmed update and reports failures on its own surface. A short check mark and live status acknowledge that read. Background polling never generates this receipt. Keep the existing `renderNotice` for messages such as copy and paste results.

## Public asset transfers

Run `mise run web-build` after changing [the editor](../../editor.ts) or [Markdown rendering](../../markdown.ts). File previews and [ordinary ACP replies](../../frontend/app/agents.ts) import the same versioned `/markdown.bundle.js`. Building the parser separately lets a streaming answer show its source immediately and [format it in one request](../results.md#terminal-fonts-and-acp-markdown) without downloading CodeMirror. The sandboxed Plannotator reader loads its own copy from its public reader chunks. Keep links inert in a conversation and resolve project links only in the originating file view.

The [asset staging script](../../scripts/web-assets.ts) follows the editor bundle’s imports to include only the current `editor-chunk-*.js` files. Both file views import only the selected language and load Markdown rendering for Markdown files. They check cancellation after module loading and before creating a view. The extra requests trade latency on long links for [less initial transfer](../results.md#cold-text-editor--2026-12-26).

The build stages public files from the entry document and an explicit list of lazy imports and vendor dependencies. The executable embeds that snapshot. For live development, `mise run serve` checks for overrides of existing names in `static/` when the entry document is requested. Rebuild and restart for new filenames, vendor updates or changed editor chunks.

The [asset handler](../../server/internal/webassets/assets.go) groups styles inside explicit bundle comments. esbuild produces one application module so a high-latency connection avoids a request chain through the source graph. The gateway fingerprints that module and its lazy dependencies, including the editor, Ghostty runtime, WASM and fonts. Split another feature out when measurements show its cold transfer or evaluation cost outweighs the additional request on first use.

The entry page preloads the Latin Inter face and regular JetBrains Mono. Inter uses `font-display: optional` so a late response cannot change control widths during use. The [reader build](../../scripts/build-reader.ts) writes the same versioned Inter URL into its precompressed stylesheet. The opaque frame can reuse the public font through an anonymous GET. The [asset checks](../../tests/test_assets.py) compare the preload, bundled CSS and reader URLs. Keep the build and gateway fingerprints in sync when changing the version format.

The entry document always requires revalidation. Reader chunks with a content hash in the filename have immutable caching. Other assets earn immutable caching only for an exact version match. Unversioned and mismatched URLs require revalidation. HTML, JavaScript, CSS and WASM can use gzip. The build precompresses reader modules and styles. The gateway reads hashed modules from the embedded filesystem on demand. A small entry loads the viewer and its static imports together to [shorten delayed opens](../results.md#workspace-document-review). For clients accepting Brotli, the build includes precompressed Ghostty JS and WASM. These stable files dominate startup requests and need no runtime substitutions. Recheck the binary size trade-off against [cold transfers](../results.md) after runtime upgrades. Skip compression for fonts and range requests. A user file from an authenticated route must never inherit the asset policy, even if it has a script or stylesheet extension.

The [PDF viewer](../../frontend/app/pdf-preview.ts) imports PDF.js only when a PDF passes size and format checks. The gateway fingerprints the reader and worker and embeds the supporting fonts, CMaps, codecs and licenses. Keep these assets from the same locked package version. The [reader](../../frontend/files/pdf.ts) bounds the downloaded bytes and canvas dimensions. Rendering to a canvas keeps document actions out of the application but provides no text layer.

## Interaction boundaries

[Terminal hints](../../frontend/workspace/terminal-identity.ts) compare the full activity snapshot before applying a filter. The host, name, directory suffix and short ID help a person choose. Keep using the complete target to route the action. Hints can change after a rename, a directory change or another terminal exiting. Never write a hint back to a tab, launch request or host. Recompute it when identities change and keep ordinary progress updates cheap.

Preserve a live row while its action retains the same meaning. Quick switch ranks sessions on entry and on query changes. During a background update it retains surviving options in order and appends new matches. Git status uses host, repository, staging group and path. Changing a size control from releasing to taking ownership requires a fresh press. Replacing an action can cost a click, but reusing its button for a different operation can change the wrong target.

The [input reminder](../../frontend/terminal/input-review.ts) retains an edit flag and remaining display time in the original pane. Input, paste and recovery are separate from clipboard feedback. Neither focus reports nor automatic replies count as edits. Wait until the user returns before spending the display time. Revisit the wording if delivery acknowledgements become available.

Desktop browsers expose the full layout controls. Phones show one focused pane and use the session list to navigate the same layout. This keeps project organization and split ratios intact without requiring precise drags or small tab targets. Checking progress should leave the keyboard closed and the remote grid unchanged. The user can explicitly start a draft, open terminal keys or request a resize. Revisit phone layout editing if organizing terminals becomes a common touch workflow.

The desktop has one default [workspace shortcut](../guide.md#switch-sessions-and-run-commands). Quick switch takes focus before interpreting search prefixes. This avoids buffering a terminal keystroke while waiting for a second key or replaying it after a timeout. The button stays reachable even in focus mode. Additional bindings are local to the browser because keyboard layouts, applications and conflicts differ between clients sharing a workspace.

The operating system and browser can consume a key before the page sees it. For example, [Firefox](https://support.mozilla.org/en-US/kb/keyboard-shortcuts-perform-firefox-tasks-quickly) uses Ctrl+Shift+P for a private window and Ctrl+Shift+K for the Web Console on Windows. [Chrome](https://support.google.com/chrome/answer/157179?hl=en) uses Ctrl+Shift+M to switch profiles on Windows. Portico can check its own bindings for duplicates but cannot detect every outside reservation. Disabling workspace shortcuts in a terminal skips that dispatcher. Ghostty, clipboard handling, the page input switch and the connection still determine what reaches the PTY. Test delivery with a disposable PTY before adding another default.

CodeMirror normally binds Shift+Mod+K to deleting a line. That combination used to open Quick switch. Keep the editor's destructive binding disabled so an old navigation habit cannot remove text from a draft. Recheck the editor keymap when upgrading CodeMirror.

Idle input locking switches off terminal input locally on the inactive browser page. Other pages keep their own input state. The screen timeout is enforced by the service per login, including open streams. A browser reports elapsed time since trusted interaction in batches, without sending key or pointer data. Monitoring requests and terminal traffic never renew the login. A public login marker prevents delayed activity or lock requests from affecting a replacement cookie. The absolute eight-hour limit remains independent. The browser also checks deadlines on wake before processing input because background timers can be suspended. Use OS screen locking to protect the device itself, including browser memory and local drafts.

## Sources and dependencies

The [release builder](../../server/cmd/build/main.go) verifies the architecture-specific core archive against a pinned digest before embedding it in the Go executable. A user can transfer that executable without installing a language toolchain. Server releases and terminal runtime upgrades have separate lifetimes. Check live terminals and ACP activity before restarting either service.

The browser uses [coder/ghostty-web at d38d376](https://github.com/coder/ghostty-web/tree/d38d376527b766581c06144abb3a262e23bb1bf1) and the paired [libghostty-vt 1.1.0 build manifest](https://github.com/coder/ghostty-web/blob/d38d376527b766581c06144abb3a262e23bb1bf1/ghostty-build.json). The [initial experiment](../results.md#terminal-engine-comparison) used a different npm release. The pinned source exposes typed host events before they become input. Both assets are served locally with the project. Normal builds require no upstream downloads for the engine.

With curl and tar installed, run `mise run setup-ui` and then `mise run vendor-ghostty` from the repository root to rebuild. The [script](../../server/cmd/build/ghostty.go) verifies the source archive, bundles unmodified TypeScript with the project's esbuild and verifies [the WASM binary](../../static/ghostty.wasm) against the manifest. Its SHA-256 is `88a0576be140e0e2202b8308973f72dc4a218a0802f3223593fadcb816a2101b`. Keep the [browser module license](../../static/ghostty-web.LICENSE) and [Ghostty license](../../static/ghostty.LICENSE) together with the assets. Update the pair together and verify snapshot recovery, device replies, IME and multi-host isolation before adopting another revision.

## Terminal symbols

System fallback fonts can draw a single-cell character such as ⌘ over the next cell. The terminal uses two local subsets of [JetBrains Mono NL Nerd Font Mono 3.5.1](https://github.com/ryanoasis/nerd-fonts/releases/tag/v3.5.1) under the [SIL Open Font License](../../static/nerd.LICENSE). Both use a 600-unit advance per 1000 units. The ranges exclude Latin and CJK text so the selected text face and system CJK fallback still apply.

Ghostty measures its grid with regular ASCII. Start the shared WASM fetch and engine import at terminal dial. Wait for the regular face before fitting the PTY. The browser requests bold, symbols and private-use icons when they first appear in a terminal or the UI. A plain prompt [avoids the icon download](../results.md#terminal-fonts-and-acp-markdown). A first icon on a slow connection can briefly display a fallback. Color emoji depend on the client operating system.

Ghostty remeasures the canvas when `document.fonts` emits `loadingdone`. WebKit 27.2 sometimes resolved a delayed font's `loaded` promise without firing that event. The [workspace](../../frontend/app/workspace.ts) gives the native handler a paint cycle and remeasures open and parked terminals if the event is missing. Keeping the font stack stable protects the selection. On upgrade, try `mise exec -- python -m tests.terminal_history_e2e --browser webkit` with the browser probe rebuilt and `watchTerminalFonts` removed. Retire the fallback when the [delayed icon check](../../tests/terminal_history_e2e.py) repaints the glyph and preserves the selection.

To regenerate the assets, verify the [release archive](https://github.com/ryanoasis/nerd-fonts/releases/download/v3.5.1/JetBrainsMono.tar.xz) against SHA-256 `04d5e8f903693f9dd13e16f867e994834e681eb3c72c0d337a770dcda09010cf`. Extract the font and OFL.txt in a temporary directory and run these commands with FontTools 4.69.1 and Brotli 1.2.1 installed. Copy both outputs into `static/` and OFL.txt to `static/nerd.LICENSE`. Run `mise run check appearance display` and inspect `⌘C ⌘⇧K ⌥Z` with adjacent icons in Ghostty after updates.

```sh
font=JetBrainsMonoNLNerdFontMono-Regular.ttf
pyftsubset "$font" --unicodes=U+2190-2BFF --flavor=woff2 --name-IDs='*' --no-recalc-timestamp --output-file=symbols.woff2
pyftsubset "$font" --unicodes=U+E000-F8FF,U+F0000-FFFFD --flavor=woff2 --name-IDs='*' --no-recalc-timestamp --output-file=nerd.woff2
```
