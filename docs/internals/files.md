# File operations and Git comparisons

[Architecture](../architecture.md) · [Protocol](../protocol.md) · [Testing](../testing.md)

A path always belongs to a host. The [execution server](../../server/internal/disk) opens paths and enforces write conditions. The gateway checks the registration and login before publishing work.

## Navigation and editing

A remote path stays associated with its machine. Relative paths are computed against a verified working directory. Native drafts stage local files until confirmation, then use the existing transfer queue. If uploads succeed and the target changes, completed files can remain on disk. No text is automatically sent to another pane.

Only the desktop switcher's file mode asks the selected host for a repository listing. The host runs `git ls-files` on demand, giving tracked entries priority over a two-second walk of untracked, non-ignored files. Both scans share a 2 MiB output budget and 20,000 paths. This bounds remote traffic and avoids a background index for every open checkout. The switcher keeps this list in memory until the search closes or the user switches modes. A changed source pane or directory invalidates the results. Opening a path uses the normal file reader, so a stale index entry cannot authorize a read. A line jump is a local reading position. It never changes the shared file address.

The sidebar groups hosts, workspaces and interruptions. The inspector follows the focused pane while open files keep their own host and path. Files, Changes and Details share a width so switching tools does not resize the PTY or reflow output. A separate resource pane keeps its original target even when focus moves.

[Runner’s side panel](https://runnersh.dev/release-notes/#v0.20.3) uses an overlay in split tabs and narrow windows. Here, opening a docked tree and then its reader could resize every PTY twice. The [desktop inspector](../../frontend/app/inspector.ts) chooses a placement once per opening and offers an explicit dock control. Floating and docked views use the same editor and file identity. The floating inspector covers the opposite pane where possible and closes on a change of source. This trades visibility of a neighbor for stable terminal grids. Placement is local and never writes a shared layout.

Each desktop file tree can reserve its own preview area. Changing files in that area stays local to the browser. Reserving the space explicitly avoids moving the clicked row and delivering a second click to a link or image. The existing read-only renderer handles both this view and a separate preview. Before detaching a tab, save visible scroll offsets synchronously. Scroll events can lag a frame and detachment can reset an offset even for a pane reused in the next arrangement.

## Markdown file previews

A README can mix Markdown screenshots with HTML headings, navigation and groups of images. Escaping all HTML exposed markup and hid the layout. The [file renderer](../../markdown.ts) parses into an inert template and copies only selected elements and attributes into new nodes. Keep document IDs, event handlers, arbitrary CSS and resource URLs out of the workspace. Conversation and Inbox rendering keep their existing HTML and image restrictions.

Automatic reads cost bandwidth and can reach files the reader did not explicitly open. Restrict them to visible paths under the document directory on its original host. The [image loader](../../frontend/files/images.ts) shares raster signature checks with read-only panes and decodes small SVGs as detached images. Revoke object URLs before insertion and cancel reads on replacement or disposal. Revisit the limits if ordinary project documentation regularly falls back to alternative text. Check both [Files](../../tests/file_e2e.py) and [read-only panes](../../tests/resources_e2e.py).

## Static site previews

[Opening a preview](../../frontend/transport/site.ts) probes the entry on the original execution host. The [gateway](../../server/internal/web/site.go) binds an in-memory view to the login, registered endpoint and directory identity. Up to 64 views can exist at once. Closing a view, revoking its login or retiring the endpoint cancels reads. An idle view expires after 30 minutes. The browser closes a late grant even if its pane disappeared during the request.

The URL identifies a view. Reads also require the original login cookie in static mode or the per-view HttpOnly cookie in script mode. Both modes check the browser's fetch destination and set a response sandbox in addition to the iframe sandbox. Preserve `Sec-Fetch-Dest`, `Host`, `Origin` and cookies at reverse proxies. Keep preview responses private and out of shared caches.

The [HTML viewer](../../frontend/app/html-preview.ts) inspects the inert frame after it loads. Only prefixes advertised by the gateway can appear as optional script sources. The viewer discards pending choices on navigation. Enabling scripts creates a fresh opaque frame. The gateway checks every requested prefix against its fixed list and adds selected prefixes only to that view's `script-src`. No external URL goes to the execution host. The [browser test](../../tests/documents_e2e.py) intercepts module requests offline and checks that an unselected CDN, another path and ordinary network requests remain blocked.

The [execution route](../../server/internal/disk/site.go) checks the [resource allowlist](../../server/internal/api/site.go) and opens regular files beneath a verified directory descriptor. It rejects hidden components, symbolic links, hard-linked files and nested mounts. Directory URLs ending in a slash select `index.html`. The route admits 64 requests with eight concurrent reads, separately from file tools. Each request sees the current saved file. A view does not snapshot the entire directory.

## Write conditions

The [Go disk package](../../server/internal/disk) resolves paths with Linux `openat2`. A typed tree path can resolve an alias once. Writes reject symlink traversal. The server compares file versions under a directory lock, writes an unnamed temporary inode on the same filesystem, checks the version again and atomically replaces the file. An unrelated writer can ignore the advisory lock. Uploads publish with a no-overwrite link. Recursive deletion never follows links or crosses mount points and reports possible partial progress. The gateway never retries a mutation automatically.

## Upload and download

The [browser](../../frontend/transport/upload.ts) runs up to three transfers. A cross-host copy reserves both the source and destination. Jobs sharing a path on one host wait for each other if either writes.

The browser reads upload slices in order and keeps at most four unacknowledged 256 KiB chunks per job, including bytes queued in the socket. When a visible terminal on the same host reports sustained latency or a persistent send queue, let outstanding frames drain and send at most one at a time. Recheck the limit after each file read. Admit at most one new job on that host when no other job is running there. Existing jobs continue. The queue reconsiders waiting jobs on enqueue or completion. Progress follows confirmed offsets. The ADE gateway forwards up to four frames before waiting for receipts. It drains pending acknowledgements and rechecks access before forwarding the explicit commit. Do not retry a commit on connection loss.

The gateway and host share [compression negotiation](../../server/internal/api/compress.go) for completed JSON responses. File downloads request identity encoding. A proxy can still compress a response, so the gateway omits the compressed length after decoding it. The gateway accepts identity, gzip and deflate downloads. A proxy forcing an unsupported encoding such as zstd despite an identity request causes a 502. The stream is aborted if the lease expires or the upstream transfer ends early.

## Host-to-host copies

A browser download followed by a browser upload would carry both payloads across the user's link. The [gateway copy handler](../../server/internal/web/copy.go) instead streams one 256 KiB frame per destination acknowledgement. This bounds memory and backpressure at the cost of throughput on distant host links. Revisit pipelining if measurements show that per-frame round trips dominate. Both host registrations and the signed-in session must still be current when the gateway forwards the commit. The transfer queue accounts for both host links. A destination copy uses the same no-overwrite publication as a regular upload.

## Git review

The execution server runs Git against the selected checkout. Workspace review groups repositories by host and root. Review comments and quoted file ranges keep the originating pane as the destination. A delayed response cannot redirect them to a newly focused pane.

A clean HEAD can hide completed work after an agent commits. A new worktree stores the exact commit shown before creation, so the reviewer can inspect the whole change or just the uncommitted part. The Git reader on the selected host treats paths literally and disables external diffs and text conversion. It returns a bounded prefix and checks file identity across the read. Viewed markers are scoped by task, terminal, repository, file and comparison base. The previous text stays in a bounded browser cache. For another round Git reads it from standard input with `--no-index`, avoiding a temporary commit, modified index or source archive. If reviews must survive browser changes, revisit storing snapshots only with explicit retention and removal controls.

Git panes can pin the full starting commit of a task worktree. The host, path, base and optional head identify a comparison. A base alone compares against working files. A base and head pin both endpoints. This lets the ordinary uncommitted view coexist with a task diff even after an agent commits the change. Both the list and each file read use the same base and verify the expected repository root. A shared checkout inherits the start only through an unambiguous launch on the same task and host. A pinned pane retains the comparison if that task is later archived. A mounted two-commit comparison can reuse eight verified, complete patches of up to 65,536 UTF-16 code units each. A jump from a report, an explicit re-read or a refresh fetches the patch again. The cache stays out of saved view state and is cleared on host access changes. Working files and task reference checks always use fresh reads.

For two immutable endpoints the gateway uses a separate private host route. The host checks that both full object IDs name commits and reads attributes at the specified head. The browser checks the returned root, object IDs and file before displaying a patch. Object availability still depends on the repository and Git retention.
