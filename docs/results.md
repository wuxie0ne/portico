# Test results

[Documentation](README.md) · [Testing guide](testing.md) · [Performance probes](testing.md#performance-probes) · [Terminal internals](internals/terminal.md#ghostty-rendering-and-input)

These comparisons document decisions on particular builds. Rerun the same workload on a matched baseline before attributing a change to a new build. Earlier experiments, including retired gateways, installation checks and renderer prototypes, are archived in `git show 6d41c73:docs/results.md`.

| Question | Compare |
| --- | --- |
| Can I find the host while the gateway is busy? | [Settings on a delayed connection](#opening-settings-with-a-delayed-registry) |
| Can I select a terminal while its status changes? | [Quick switch during progress updates](#choosing-a-terminal-during-progress-updates) |
| Why does text repaint after I stop scrolling? | [Scrollback redraws](#scrollback-redraws) and [terminal motion](#terminal-motion) |
| Can I type while output or uploads compete for the link? | [Limited links](#limited-network-links) and [uplink pressure](#terminal-uplink-pressure-and-diagnostics--2026-12-26) |
| Which desktop conversations can I reopen? | [Desktop ACP adapters](#desktop-acp-adapters) |
| What loads when a reader opens a Markdown attachment? | [Workspace document review](#workspace-document-review) |
| What delays the first usable screen? | [Terminal fonts and ACP Markdown](#terminal-fonts-and-acp-markdown), [startup](#application-module-startup--2026-12-26) and [first edit](#cold-text-editor--2026-12-26) |
| What survives a switch or reconnect? | [Input switching](#local-input-switching--2026-12-26) and [copy after reconnect](#copy-after-reconnect) |
| Why did the runtime and renderer change? | [Gateway migration](#gateway-migration--2026-12-26) and [terminal engine comparison](#terminal-engine-comparison) |

## Workspace document review

On 2026-12-29, headless Chromium at 1370 × 860 opened the Markdown attachment from the [isolated Inbox scenario](../tests/plannotator_live.py) on a loopback gateway. Each run used a fresh browser and private Plannotator 0.29.60. The previous inline preview (`4530067`) and the initial component build ran in A–B–B–A order. The compressed application script grew from 230,342 to 232,288 bytes. Neither requested any reviewer resource before selecting the attachment. The executable grew from about 17.3 to 23.7 MB, including lazy diagram and language modules and licenses. Opening the first heading in the inline preview took 48–54 ms. The full reader with local annotations took 295–298 ms.

In a second A–B–B–A comparison, start Chrome network emulation immediately before clicking the attachment, with 120 ms latency, 1,250,000 B/s down and 500,000 B/s up. Measure from the click to a visible first heading, wait 900 ms and count reader response bodies and requests. Reopen the same attachment without clearing browser caches. Both builds use the same viewer, stylesheet, local API and document. Only the entry module differs.

| Initial module loading | Cold first heading | Repeat first heading | Cold reader bytes | Requests |
| --- | --- | --- | ---: | ---: |
| Viewer imports static chunks after its download | 1518, 1519 ms | 420, 417 ms | 607,636 | 22 |
| Small entry imports viewer and static chunks together | 1017, 1023 ms | 417, 410 ms | 607,857 | 23 |

Keep the parallel imports while they improve delayed cold opens. The extra request can cost more on a different link. These small samples exclude real phones, the production proxy and document-specific diagram or comparison loads. Remeasure before extrapolating to a different dependency graph.

## Choosing a terminal during progress updates

On 2026-12-28, headless Chromium at 1280 × 800 used the embedded application from `845acb7` and the updated workspace in A–B–B–A order. Each fresh gateway had two disposable terminals. Filter Quick switch to the second terminal, hold the mouse down on the result, advance the target's reported progress, wait for the sidebar update and release. A fifth press in each context held for 120 ms without an update. Verify the selected session in the host list and focus in the terminal.

| Observation | Previous | Updated |
| --- | ---: | ---: |
| Original result nodes detached during a progress frame | 8 of 8 | 0 of 8 |
| Successful switches across an update | 0 of 8 | 8 of 8 |
| Successful control presses | 2 of 2 | 2 of 2 |

For the eight recovered presses the median time from release to the second animation callback was 24 ms (14.5–79.8 ms). The old build stayed in the dialog. This measures feedback on loopback under concurrent test load. It cannot establish paint time, readiness for input or the frequency of this race in ordinary use. [The regression check](../tests/tools_e2e.py) also removes a result while it is pressed.

With two named deploy terminals, one question, one progress report and three terminals without reports, the host card in Overview measured 519 px before and 461 px after. The same measurements held at 1280 × 780 in Simplified Chinese and 1060 × 780 in English. Unreported status now shares a row with the name and directory. Longer labels and additional reports can still wrap.

## Opening Settings with a delayed registry

On 2026-12-28 we compared the installed UI at `a7e8d6c` with the grouped Settings and Port forwarding UI. Both ran from embedded production assets in disposable gateways with one Studio host. The new page starts with the revision already loaded for the sidebar. The [Settings scenario](../tests/settings_e2e.py) holds the next read open and checks that the host is already reachable and the reply leaves focus alone.

In headless Chromium at 1280 × 800, start with a fresh Simplified Chinese page in the light theme. Wait for the sidebar host and document fonts, hold the response to the Settings registry GET for 600 ms after fetching it, then release it. Time a programmatic click on Settings to the first animation frame with a laid-out host row. Use two fresh contexts per gateway in A–B–B–A order.

| Measurement | Installed UI | Grouped Settings |
| --- | ---: | ---: |
| Median time to host row layout, four trials | 621 ms | 35 ms |
| Range | 618–641 ms | 27–44 ms |
| Row bottom in CSS pixels from the viewport top | 978 | 194 |
| Registry reads per visit | 1 | 1 |
| Initial HTML, CSS and application JS, gzip bytes | 268,667 | 274,525 |

The previous row required scrolling. The new row fits in the initial viewport while the same refresh is pending. The timing ends at layout and excludes human search time and confirmation of fresh data. Other tests ran during sampling. The transfer comparison counts response bodies for three requests, excluding headers, fonts, lazy modules and API traffic. It includes intervening changes since the installed build. Recheck the cost if another management feature adds startup requests or delays access to the current work.

## Scrollback redraws

On 2026-12-27 we compared `466d82b` with the same adapter using an immediate scrollbar and a single hide after 1.5 seconds. In headless Chromium at 1440 × 900, display the [rendering workload](../tests/rendering_e2e.py) in a 125 × 44 terminal. Let 10,000 colored mixed Chinese and English lines settle for two seconds. Dispatch one pixel-mode wheel event with `deltaY = -100` to the canvas and observe for 1.9 seconds. Count renderer calls that draw text and time the synchronous renderer work in those calls.

| Two trials per build | Before | After |
| --- | ---: | ---: |
| Rows moved per event | 5 | 5 |
| Paints containing text per trial | 20 | 2 |
| Calls to the text canvas's `fillText` per trial | 108,140 | 10,814 |
| Cumulative renderer time | 331–347 ms | 37–49 ms |

The change removes repeated work while the scrollbar appears and disappears. Twenty subsequent 3 px events still moved the viewport by three whole rows with an 18 px cell height. These measurements exclude compositor and display latency. They do not predict trackpad smoothness or continuous scrolling frame rates. The automated `mise run check rendering` scenario checks full-grid paint counts on a fixed 123 × 32 grid.

## Terminal motion

On 2026-12-27, use the same 125 × 44 Chromium grid and settled logs as the scrollback test above. Alternate smooth scrolling off, on, on, off. Send 30 upward and 30 downward pixel-mode wheel events of 3 px each, one per animation frame. Allow 12 more frames to settle. Sample the logical row offset plus the moving strip's remaining translation each frame, rounded to 0.01 CSS px.

| Two trials per setting | Off | On |
| --- | ---: | ---: |
| Distinct vertical positions across five rows | 6 | 46 |
| Grid paints containing text | 10 | 10 |
| Frame interval p95 | 17 ms | 17 ms |
| Chromium main-thread task time | 278–293 ms | 386–394 ms |
| Temporary strip pixels | 0 | 1,485,000 |

Both runs returned to the original row. The 18 px row threshold still took six events. The first intermediate position appeared two sampled frames later than the first unanimated step. The strip adds compositing work and about 5.7 MiB of uncompressed RGBA pixels at this size. These are instrumented headless measurements. Sampling computed styles adds work and does not measure physical display latency. [Pixel checks](../tests/scroll_motion.py) separately verify intermediate frames, stationary headers and prompts, and a single mouse report to a TUI.

On 2026-12-28, the same 80 × 24 Chromium input fixture at DPR 2 delivered one mouse report and received a one-row list redraw after a simulated 160 ms wait. On `dab1730` that redraw started a 48 ms animation over the list. With motion restricted to local history, the first painted update showed the final row without allocating a scrolling strip. This measures browser behavior after a controlled delay, not network round-trip time.

In `mise exec -- python -m tests.ade_parked --hold` at 1440 × 900 and DPR 2, the original 2250 × 1584 canvas occupied 1125 × 792 CSS pixels. On `dab1730` the returning preview stored 1191 × 839 pixels and stretched to fit the pane. The native copy preserved both original dimensions while the connection was held. Its RGBA storage rose from 3.8 to 13.6 MiB within the shared 4-million-pixel budget.

In isolated Pi 1.11.0, a local transcript of 180 numbered lines exercised three upward and three downward wheel events. All six moved the transcript while leaving the input area stationary. The [input probe](../tests/terminal_input_e2e.py) checks cursor handoff between edits, long Returns, application-hidden cursors, reduced motion and native drawing after the animation. Codex CLI 0.180.0 displayed motion in both default and inline modes. Pi displayed it with hardware cursor enabled and kept its own cursor by default. These checks used fresh home directories and no model account.

### Cursor movement

In the isolated [input fixture](../tests/terminal_input_e2e.py) with an 80 × 24 grid, 10 × 17 CSS pixel cells, DPR 2 and a steady block cursor, echo a single character and then Return after the first animation finishes. Sample the transform on every animation frame in headless Chromium. In one run the fixed-size cursor on `fbed2b4` appeared in three moving frames for the character and four for Return. On `39c09ce` with directional stretch and 105 ms horizontal and 150 ms vertical durations, the counts were six and eight. Frame counts depend on display timing. The test checks the shape during motion and continuity on interruption independently of frame rate. The extra time affects visual settling only. In `mise run check motion` the input anchor tracked all 63 sampled positions with zero cells of lag.

The experimental arc on `28312a7` took 222 ms for a 21-column Return. Feedback from daily use favored the original fixed-size slide. [The regression](../tests/terminal_input_e2e.py) checks short travel near the destination, bottom-row returns and native cursor rendering in an alternate-screen editor.

## Limited network links

### Limited link echo

Measured on `7294a6b` on 2026-12-27. After [test setup](setup.md#prepare-the-checkout), run the [isolated terminal probe](../tests/ade_weak_link.py) from the checkout root.

```sh
mise run browser-build
mise exec -- python -m tests.ade_weak_link
mise exec -- python -m tests.ade_weak_link --slowdown
mise exec -- python -m tests.ade_weak_link --browser --slowdown
```

A loopback proxy between the client and gateway adds 60 ms each way and limits downstream traffic to 2 Mbit/s. With `--slowdown`, each burst starts with 500 ms at 120 ms each way and 0.5 Mbit/s downstream. The execution host runs locally.

The Python client alternates plain and compressed WebSocket connections in A–B–B–A order. Each connection skips a warm-up, measures nine idle echoes and triggers two bursts of 4,096 colored log lines (273,581 bytes) in a private raw PTY. The client sends a key immediately after triggering each burst and times its return. Each burst median below covers four samples.

| Measurement | Plain | WebSocket deflate |
| --- | ---: | ---: |
| Idle echo on the fixed link | 121 ms | 121 ms |
| Echo behind logs on the fixed link | 1,217 ms | 256 ms |
| Downstream bytes per burst on the fixed link | 273,797 | 33,422 |
| Echo behind logs with slowdown | 1,621 ms | 660 ms |

The repeated lines compress well. The 88% reduction in downstream bytes describes this workload. It excludes other connections and any additional delay between the gateway and a remote execution host.

**Browser check.** One separate Chromium run with compression and slowdown measured 125 ms median idle echo and 709 ms and 689 ms behind the two bursts. Timing starts at keydown and ends at the first animation frame after Ghostty reports the expected line. It excludes display scanout. After a forced TCP disconnect, a fresh key echoed after 1.91 s including reconnect jitter. This run checks the browser path without comparing compression settings.

#### Foreground and background traffic

Compare `b6eed5b` and the TypeScript migration on Linux arm64. Use the same disposable PTY workload and Chromium. Run `mise exec -- python -m tests.ade_weak_link --browser` twice with a fixed profile and twice with `--slowdown`, in fixed, slow, slow, fixed order for each version. Only the terminal WebSocket takes the delayed path. Time from DOM keydown through the first animation frame after Ghostty reports the expected cursor line. This approximates a paint opportunity and excludes display scanout.

| Measurement | Before | After |
| --- | ---: | ---: |
| Idle per-run median after warm-up | 125–126 ms | 125–128 ms |
| Fixed profile, median of four bursts | 299 ms | 278 ms |
| Slowdown, median of four bursts | 684 ms | 686 ms |
| Forced TCP close to fresh key echo, four runs | 1.62–1.88 s | 1.61–1.82 s |

The disconnect follows the slowdown. Results include randomized reconnect delay and browser automation. The small sample, concurrent checks and absence of competing traffic do not support a claim of lower foreground latency.

With `mise exec -- python -m tests.ade_parked --slow-probes`, delaying only the foreground ping by 160 ms reduced hidden alternate-screen traffic from 131,712 to 32,928 decoded bytes. Chromium task time was 165 and 125 ms respectively. Foreground key-to-file p95 was 14.0 and 8.8 ms. Returning took 219 and 110 ms. These are single loopback runs. The budget reduced background bytes by 75%. The normal profile still allowed 131,718 bytes and a scrolled history viewer retained 1,014,017 bytes. The probe does not measure shared WAN bandwidth.

#### Uploads with delayed acknowledgements

The [upload probe](../tests/ade_upload_latency.py) sends 40 distinct chunks per file over a private TLS connection and verifies the final contents. The gateway-to-host leg adds 60 ms each way and caps returning acknowledgements at 2 Mbit/s. The upload direction and browser link are unthrottled. On the earlier gateway, two stop-and-wait transfers took 5.77 s each. A four-chunk window took 1.96 and 1.93 s. A saturated uplink may see less improvement.

In the TypeScript comparison without a competing terminal, the probe verified two 10 MiB files in 2.08 and 1.94 s before, and 2.06 and 1.87 s after. Python CPU was about 0.20 s per transfer. The probe exercises the normal four-frame window. It leaves the smaller window used during contention unmeasured.

## Terminal uplink pressure and diagnostics · 2026-12-26

Run `mise exec -- python -m tests.ade_weak_link --browser --slowdown` after the browser build. The [Chromium probe](../tests/ade_weak_link.py) used a disposable raw PTY, 60 ms propagation each way and 2 Mbit/s downstream. Each 4,096-line burst triggered 500 ms at 120 ms each way and 0.5 Mbit/s downstream. The browser timed keydown through the next animation frame after Ghostty rendered the expected line. This excludes physical display latency.

The same driver alternated the `76906a2` browser probe and that revision with the network changes in A–B–B–A order. Each run measured nine idle keys after warm-up, two log bursts and a forced TCP disconnect. The details panel stayed closed.

| Measurement | Baseline | With diagnostics |
| --- | ---: | ---: |
| Median of the two idle medians | 126.4 ms | 126.1 ms |
| Median echo behind a burst | 697 ms | 690 ms |
| Median Chromium main-thread task time per burst | 247 ms | 266 ms |
| Median downstream bytes per burst at the proxy | 32,426 | 32,809 |
| Disconnect through first successful echo | 1.74–2.13 s | 1.74–1.91 s |

The new counters recorded peak queued terminal deltas of 32,760 and 59,900 bytes and 1.57–1.75 s from detected disconnect to the next ready frame. The queue measures decoded bytes waiting for the terminal writer. The proxy counts compressed traffic. Reconnect backoff has random jitter, other checks shared the machine and the task time ranges overlapped. This sample is too small to establish a speed or CPU improvement.

A separate [silent connection scenario](../tests/terminal_recovery_e2e.py) used a controlled clock and overrode the socket's reported send queue for 4.5 seconds. After it drained without an inbound frame, interactive probes replaced the socket within 14 seconds and never repeated the interrupted input. This exercises the browser's queue signal and recovery logic. It does not emulate real TCP congestion or device radio behavior.

## Terminal fonts and ACP Markdown

On 2026-12-30, we compared `03c202d` with an isolated build of the new font and Markdown loading paths, including the initial workspace styles. Both used the same execution host build, private state and the original conversation UI. The embedded Go gateways ran in A–B–B–A then B–A–A–B order. Each observation used a fresh headless Chromium context on Linux arm64 with 120 ms latency and 250,000 bytes/s in each direction. Values are medians of four observations per build.

| Read-only terminal at a plain prompt | Previous build | On-demand faces |
| --- | ---: | ---: |
| Cold non-API requests, excluding navigation | 10 | 8 |
| Cold transferred bytes, including navigation | 1,657,982 | 722,665 |
| DOMContentLoaded | 1,676 ms | 1,960 ms |
| Restored terminal ready | 3,884 ms | 3,931 ms |
| Fonts ready | 7,950 ms | 3,932 ms |
| Renderer task time through fonts ready | 844 ms | 778 ms |
| Reload to terminal ready | 891 ms | 858 ms |

Use the [authenticated startup check](../tests/ade_startup.py) and sample Chromium's `Performance.getMetrics` after `document.fonts.ready`. Both reloads transferred 300 bytes. Inter adds 48,256 bytes to the page and competes with the application script. Lowering its preload priority did little on this link. Dropping the preload gave the first session label a system font, verified with `CSS.getPlatformFontsForNode`. The sandboxed reader reused the identical Inter URL with zero additional transfer. Deferring bold and symbol faces kept terminal readiness close to the earlier range. A prompt with icons still needs the roughly 934 kB Nerd face on first use and can show fallback glyphs during transfer.

A separate comparison used the same network limits and run order on a later build. Hide `#startup` with CSS in the control, keep the [250 ms connection notice](../static/style.css) in the other copy and sample Chromium's first contentful paint. Cold medians fell from 2,064 to 1,210 ms before sign-in and from 2,060 to 1,206 ms with an existing login. The notice uses the page's existing icon. It gives earlier feedback while the application downloads. The first visible frame of an empty authenticated workspace took 2,042 and 2,083 ms respectively. The notice stayed hidden on all eight warm reloads with the feature enabled. A separate forced 503 displayed the retry message and recovered on the next request.

| Ordinary ACP answer | Through the editor | Direct Markdown import |
| --- | ---: | ---: |
| Lazy scripts | 5 | 1 |
| Transferred script bytes | 189,291 | 44,534 |
| Enter to first answer text | 256 ms | 264 ms |
| First answer text to formatted heading | 1,240 ms | 340 ms |
| Enter to formatted heading | 1,496 ms | 610 ms |

At 1366 × 840, start the isolated Echo profile in a single pane. Apply network emulation after startup and send the [Markdown probe](../tests/agents_e2e.py) without opening a file. Observe the assistant row with a `MutationObserver` and record the first occurrence of `Review` and the first `h2`. Sum resource timing transfer sizes for editor and Markdown scripts. The text remains selectable while the module loads.

Other checks shared the machine. Small timing differences vary with load. The DOM observations exclude pixel presentation, real providers, proxy effects and the separate Plannotator viewer. Recheck the [font loading trade-off](internals/browser.md#terminal-symbols) with a symbol-heavy prompt if the terminal engine or font stack changes.

## Application module startup · 2026-12-26

### Restoring a terminal on a limited link

[Startup check](../tests/ade_startup.py) with authenticated Chromium, a disposable read-only Ghostty terminal, 120 ms simulated latency and 250,000 bytes/s each way. The same driver alternated embedded production gateways in A–B–B–A order, with two fresh pages and a reload of each per run. Medians of four observations per build follow.

| Measurement | Shared scripts at `0de8b06` | ES module entry |
| --- | ---: | ---: |
| Cold non-API resources, excluding navigation | 14 | 10 |
| Cold transferred bytes, including navigation | 1,669,398 | 1,597,997 |
| Cold DOMContentLoaded | 1,631 ms | 1,388 ms |
| Cold restored terminal | 3,669 ms | 3,419 ms |
| Cold fonts ready | 7,645 ms | 7,386 ms |
| Reload restored terminal | 705 ms | 686 ms |
| Reload transferred bytes | 300 | 300 |

Restoration measures the next animation frame after the focused terminal reports a connection sample, the expected session is selected and page input is off. Resource totals exclude API calls and WebSocket traffic. Other tests ran on the machine during sampling. This small comparison measures startup under fixed shaping. It does not establish a difference in key echo, jitter tolerance or browser CPU use.

## Cold text editor · 2026-12-26

Chromium loaded the entry page of a disposable gateway on loopback in five fresh browser contexts per build. The timer ran from importing the editor to constructing a detached CodeMirror view containing `hello` for `example.txt`. Resource Timing totals cover editor scripts only. The [file check](../tests/file_e2e.py) also exercises loading Python after text and following a Markdown link.

| Version | Requests | Encoded bytes | Decoded bytes | Median time (range) |
| --- | ---: | ---: | ---: | ---: |
| Single bundle at `809ebd5` | 1 | 371,497 | 1,047,380 | 122 ms (120–143) |
| Lazy modes and Markdown | 4 | 138,847 | 420,039 | 73 ms (69–76) |

These times exclude file reads, painting and typing. Additional module round trips can cost more on a distant gateway. Opening a new language incurs its own first load.

## Module boundaries and interactive cost · 2026-12-26

The baseline was `7e79d6f` on Linux arm64. These are isolated comparisons of specific workloads during integration. They do not predict a whole-session speedup. No test used a live account or model.

| Workload | Before | After |
| --- | ---: | ---: |
| Click to writable after renaming a hidden terminal, median | 80.05 ms | 11.10 ms |
| Extra terminal connections across 12 rename and return cycles | 12 | 0 |
| Title event handler, no filter / active filter | 1.50 / 1.58 ms | 0.91 / 0.91 ms |
| Workspace render, 96 resources, p50 / p95 | 15.90 / 24.0 ms | 5.05 / 7.4 ms |
| Workspace switch to second frame callback | 49.95 ms | 33.35 ms |
| Agent list with 16 conversations, one changed | 217.2 µs | 37.8 µs |
| Gzip response with 8,449 bytes of repetitive JSON | 168.5 µs | 13.3 µs |

**Browser.** Chromium ran at 1440 × 900. The [rename case](../tests/parallel_input_e2e.py) used two already mounted disposable PTYs running full-screen programs. The 12-click sample includes readiness polling. Chromium task time for renaming and returning fell from 1.005 to 0.422 seconds. The [title case](../tests/ade_host_e2e.py) replayed the last title change from a six-PTY snapshot 80 times per round, forcing a layout read. The table gives the median of five round averages. There were 80 tab renders instead of 160. Neither network time nor final painting was included.

For workspace rendering, isolate the directory-index changes and populate 16 groups of six file previews. Warm up eight times and time 60 synchronous renders plus eight switches from host to workspace view. Three runs per version in ABBAAB order gave the medians above. Resource enumeration fell from 19 calls to one per render. Chromium task time over 60 renders fell from 1,150 to 379 ms. Heap after collection stayed near 3.11 MB. This synthetic layout excludes network and PTY work. Frame callbacks approximate visual readiness.

**Go server.** Run `mise exec -- go -C server test -run '^$' -bench 'AgentList|CompressedJSON' -benchmem -cpu=2 -count=3 -benchtime=300ms -p=1 ./internal/agent ./internal/api`. Use the same benchmark harness on both versions. With 128 history entries per conversation and one changed revision, median allocations for 16 conversations fell from 38,568 to 10,295 B/op. At 32 conversations the request took 454.3 versus 64.3 µs. Compression allocations fell from 815,104 to 1,421 B/op. Pool entries can be reclaimed by GC. Allocated bytes per operation do not measure resident memory. These handler benchmarks exclude TLS, network and model work.

## Local input switching · 2026-12-26

With two warm disposable ADE terminals in Chromium, six sidebar switches and six tab clicks each produced six grants and six revocations per route before the change. Delaying just the browser delivery of access replies by 150 ms raised median click-to-writable time from 18 ms (sidebar) and 17 ms (tabs) to 170 ms for both. With local input the same delayed-reply probe saw zero access frames and 14 ms for both routes. This measures client readiness, excluding PTY echo. The delay isolates the cost of permission replies and does not model all network traffic.

A 50 ms return during a 300 ms reply delay previously opened one extra connection. It now opens zero. The [parallel input check](../tests/parallel_input_e2e.py) also alternates warm terminals five times in one browser task and verifies the first keys at the PTY while another client controls its grid.

## Sidebar switching · 2026-12-26

In [the host check](../tests/ade_host_e2e.py), one shell changes its title while the mouse is down on another session. Replacing the list lost the click. With stable buttons, releasing the mouse selects the requested terminal and focuses its input. A Chromium spot check with six disposable ADE sessions replayed 80 changes to the final title through `list`, reading the host section height after each update. Against `b9a5302`, removed session rows fell from 480 to zero and median synchronous refresh time fell from 2.7 to 1.3 ms. These figures exclude network and paint.

Cycling through six terminals exceeded the live cache on every switch. In four batches of 12 sidebar clicks with the capacity preview enabled, disabled, disabled and enabled, median time to the second animation callback was 26, 92, 91 and 28 ms. Median time to observe a writable pane was 110, 99, 98 and 107 ms. Showing the previous frame gives earlier visual feedback at a small cost to writable return on loopback. Animation callbacks are a proxy for display timing. All four batches opened 12 sockets each.

In a separate loopback check, a returning terminal connection was held for 11 seconds after capacity eviction. Chromium selected the tab immediately, kept the last screen marked as syncing, and reused the same connection on a second click. A key pressed before attachment reached none of the six PTYs. This simulated delay tests recovery behavior. It does not reproduce a spontaneous ten-second stall.

## Terminal delivery · 2026-12-25

For the [1 MiB relay burst](../tests/ade_latency.py), merging adjacent data already queued after the initial paint reduced median WebSocket binary messages from 171 to 116 across nine trials per variant. Local key echo p95 was 0.58 and 0.57 ms respectively. Throughput was 36.9 and 37.5 MiB/s and Python CPU time was 22.1 and 22.4 ms. On the [120 ms RTT, 2 Mbit/s link](../tests/ade_weak_link.py), the four compressed log bursts per variant took 241–242 ms before and 239–240 ms after, including the following key echo. Idle echo stayed near 123 ms. The useful difference here is fewer browser deliveries. Neither test measures browser paint.

In the [offline ACP streaming probe](../tests/ade_agent_stream.py), Chromium received a 24,000-character reply followed by 24 short Chinese and emoji chunks at 100 ms intervals. With CDP set to 120 ms latency and 250,000 bytes/s each way, applying tail updates and counting request time toward the poll interval increased visible text updates from 8 to 15. Median time between DOM changes fell from 342 to 161 ms, completed agent GET transfers from 118,507 to 43,953 bytes. Python CPU time was 60 and 63 ms. This single comparison includes the final full refresh and excludes model latency and paint.

With the same probe and `--split`, two conversations streamed simultaneously on one host. Completed GET transfers fell from 153,007 to 69,765 bytes in one Chromium comparison. Both readers requested incremental updates and received exactly 24 final chunks each. The secondary read can advance beyond the list poll, so its next offset must come from its own response.

In two [four-pane Chromium comparisons](../tests/ade_panes.py) against `dfc1bae`, the median delay from a writable ready frame to sending the first fit fell from 144–148 ms to 45–46 ms. These times include mounting and exclude the fit round trip. With 32 additional empty tabs, 48 synchronous keyboard focus switches took 3.0–3.2 ms median before and 2.3–2.5 ms after, excluding paint. With only one tab the median was about 2.5 ms in both cases. A visit to another terminal and back reopened one of the four sockets before and zero after. The last focused PTY received both test keys.

## Desktop continuity and review · 2026-12-24

In the [empty split check](../tests/pane_start_e2e.py), Enter started the first shell, then a sibling at the original directory. The first socket survived hiding the second terminal and closing both Git and file views. Changing panes during a delayed directory lookup created no session. Changing directory after splitting required a second choice. The agent dialog displayed the original host and directory before launch.

The [working diff check](../tests/review_passage_e2e.py) used two full-screen programs and a file with eight inserted lines. Previously clicking a deletion opened an unrelated line in the working file. Now the deletion stays in the review and the unchanged old line 117 opens at new line 125. Neither PTY received input or a resize during the check.

### Finding a working file

The [file finder scenario](../tests/file_finder_e2e.py) ran two live Ghostty TUIs at 1280 × 800 on separate disposable hosts sharing a filesystem. Rewriting the same absolute file between searches distinguished the two hosts' tabs. A search for `#auth/token:42` made one Git listing request. The file was read only on selection. Opening the floating inspector and returning left both grids intact. Each next key reached its original PTY. Changing pane before a delayed response arrived left no selectable file. Only keeping a file in its own pane changed the layout.

A local Chromium run used the same two TUIs and a Git index with 20,000 generated mixed Chinese and ASCII paths. Five openings each ran the same twelve input events, one per animation frame. The events extended `p` into `plugin_099`, replaced it with two fragment searches and ended at `plugin_09911.py:42`. Reusing matches when the query grew and avoiding a forced scroll on replacement reduced median synchronous input time from 9.1 to 4.5 ms. The 95th percentile fell from 16.4 to 10.4 ms. The longest event took 20.4 ms before and 25.2 ms afterwards. Neither pass recorded a browser task of at least 50 ms. JS heap use after the five searches was about 14 MiB in both runs, without forcing collection. Opening the list took 252–365 ms including test driver overhead. These figures exclude a real remote network and do not measure time to paint.

### Copy after reconnect

With the [candidate core](https://github.com/herdrdev/herdr-core/tree/b7a5ad18f4c96ed49d1242d7aa43dc07abfde70e) and `size_control` negotiated, [selection and copy](../tests/terminal_reflow_e2e.py) retained both breaks and a space before Chinese text. An additional Chromium run covered a fresh browser, socket loss, a parked tab, eviction and reload. Swapping the two line breaks in the background produced identical visible rows but reversed the number of copied line breaks from 0 and 1 to 1 and 0. No copy sent bytes to the PTY. In a two-browser test of mode 2048, one resize from 120 × 39 to 97 × 33 sent one geometry reply. The released core sent two. Reloading the observer generated no further replies on either build. The [desktop journey](../tests/terminal_journey_e2e.py) also passed with immediate writer detach on the candidate.

The following comparison alternated the two observer protocols on the **same x86-64 development build**. Each trial loaded 560 lines of 145 ASCII characters plus a numbered prefix and Chinese text. An observer requested 1,000 history rows, then a writer alternated between 100 and 120 columns at 40 rows and typed one character. A raw PTY emitted a six-byte echo. Each protocol had six trials of 20 measured resizes after two warmups. Latency stops when the Python observer has received the size and the echo. Data bytes exclude control frames.

| Observer | Median first paint | Median data per resize | Resize and echo p50 / p95 | Median Python CPU per resize |
| --- | --- | --- | --- | --- |
| Legacy repaint | 4.66 ms | 3,437 bytes | 2.06 / 4.97 ms | 0.30 ms |
| Ordered size | 3.39 ms | 6 bytes | 1.25 / 3.47 ms | 0.27 ms |

These are local protocol measurements. They exclude WebSocket latency and browser painting. Very long lines crossing the scrollback boundary can exceed the candidate's [backtracking limit](https://github.com/herdrdev/herdr-core/blob/b7a5ad18f4c96ed49d1242d7aa43dc07abfde70e/crates/ghostty-vt/src/lib.rs#L773-L822).

## Gateway migration · 2026-12-26

The migration regression at commit `7933fd4` kept a disposable execution server and terminal core running on Linux ARM64. The Python gateway created a terminal, layout and task. The Go gateway reconnected to the same session and working directory and updated both documents. Python read back both revisions after rollback. The current [restart regression](../tests/test_gateway_restart.py) repeats the continuity checks across Go processes.

The [terminal probe](../tests/ade_latency.py) alternated direct and relayed traffic with the same host binary and UI revision. Each invocation measured 1,800 single-byte echoes per path and nine 1 MiB bursts. These ranges cover two Python invocations interleaved with three Go invocations and two intermediate Go builds. Direct echo medians were 0.149–0.153 ms. CPU seconds include the Python driver and all waited-for children across the entire invocation (sum of user and system time from `getrusage`). The script's Python-only CPU column misses the separate Go process.

| Gateway | Relay p50 | Relay p95 | Median burst | Total CPU |
| --- | --- | --- | --- | --- |
| Python reference | 0.400–0.411 ms | 0.556–0.569 ms | 38.31–39.46 MiB/s | 3.49–3.53 s |
| Go | 0.383–0.390 ms | 0.517–0.558 ms | 35.67–38.68 MiB/s | 3.55–3.62 s |

Echo times were slightly lower with Go. Bursts generally moved less data per second and the whole run consumed slightly more CPU. Reusing a bounded buffer per relay direction gave a small improvement over the intermediate Go build (0.390–0.393 ms median, 34.32–37.87 MiB/s). The ranges overlap. These loopback samples say little about distant hosts or sustained load.

The [Chromium startup check](../tests/ade_startup.py) used two fresh contexts per build, 120 ms latency and 250,000 bytes/s in each direction. The gateway was warm. The cold column measures navigation to a ready read-only Ghostty pane. Transfer totals include the document and non-API resources.

| Gateway | Cold | Reload | Cold bytes |
| --- | --- | --- | --- |
| Python | 3,732–3,756 ms | 658–714 ms | 1,700,824 |
| Go with gzip | 3,848–3,850 ms | 660–676 ms | 1,729,630 |
| Go with precompressed Ghostty JS and WASM | 3,613–3,615 ms | 653–658 ms | 1,669,863 |

The two Brotli representations cost 336,007 additional bytes in the executable and saved 59,767 bytes per cold load relative to the gzip-only Go build. All three builds transferred 300 bytes on reload. These measurements exclude native phones, TLS proxies, physical amd64 machines and real systemd activation.

## Gateway test setup · 2026-12-26

Single runs on Linux ARM64 used a populated Go build cache and the same 40 cases at `bc79201`. CPU includes child processes. Only the private HTTPS test fixture changed.

| Test setup | Suite time | User + system CPU |
| --- | --- | --- |
| Compile the DNS fixture for each TLS case | 13.69 s | 14.58 s |
| Reuse the binary within the runner | 10.58 s | 9.17 s |
| Also issue a fresh P-256 certificate per test in place of RSA-2048 | 6.54 s | 5.12 s |

The cases have since been consolidated. Match selections across builds. These timings exclude browsers and say nothing about production TLS performance.

## Terminal engine comparison

On 2026-12-23 a disposable terminal wrote `✅C`, moved to column three with `CSI 3 G` and wrote `X`. Its restored snapshot showed `✅X`. The historical Chromium comparison below measured raw events before the application filtered input. For current behavior see [Ghostty rendering and input](internals/terminal.md#ghostty-rendering-and-input).

| Probe | xterm.js 6.0.0 | With Unicode Graphemes 0.4.0 | ghostty-web 0.4.0 |
| --- | --- | --- | --- |
| Columns for ✅ | 1 | 2 | 2 |
| After column overwrite | ✅CX | ✅X | ✅X |
| Cursor position query replies via onData, locked / writable | 0 / 1 | 0 / 1 | 1 / 1 |
| Original Ctrl+V handler's input call emits 0x16 | Yes | Yes | No |
| OSC 2 title event from Uint8Array output | Yes | Yes | No |

### Split focus and Chinese input

The [split test](../tests/ade_host_e2e.py) observed zero automatic size requests during a 200 ms pause with the divider held, then one per terminal on release.

With two idle shells in a 1400 × 860 Chromium window, both Ghostty renderers originally scheduled blinks. Counting renderer calls that produced a paint over 2.4 seconds gave four per pane. The same probe with [focus handling](internals/terminal.md#ghostty-rendering-and-input) enabled gave four on the focused side and zero on the other. Opening search or dispatching a window blur produced zero paints on either side during the next sample. This measures idle cursor work only. A raw PTY requesting focus reports received one notification per transition and only the keystrokes addressed to it.

The [split scenario](../tests/ade_host_e2e.py) also passed in Linux Firefox and WebKit, including title and margin clicks, resizing, typing, search and input locking. Both engines tracked horizontal cursor moves with the hardware cursor hidden.

In disposable offline Pi and Codex TUIs, the input textarea originally stayed at the top left. In Chromium it now followed the prompt during simulated Chinese composition, movement on the same row, resize and cancellation. A raw PTY received no preedit text and one UTF-8 commit. In a separate headful Chrome run on a headless Wayland compositor, the native input protocol reported the expected cursor rectangles after horizontal and vertical movement. The [native checks](testing.md#terminal-focus-and-ime) still need confirmation with a physical macOS input method.

## Desktop ACP adapters

On Linux arm64 we ran disposable Portico execution hosts with separate home directories, working directories and loopback scripted models. Each model sent a Markdown answer in parts, holding back the end until the host exposed the first text. We sent another prompt, ended the conversation, listed the same directory, restored the two turns and checked the context sent to the model on a third prompt. These observations cover the host API. Browser timing, paid providers, approvals and concurrent writers were outside this check.

| Adapter | Observed result |
| --- | --- |
| Codex ACP 2.18.0 | Streaming and restored context worked with its bundled runtime and with `CODEX_PATH` pointing at Codex CLI 0.180.0. Cancelling a turn allowed another prompt. |
| pi-acp 0.0.36 with Pi CLI 1.12.0 | Streaming, restored context and cancellation worked. A separate run started with `pi --print`, continued in Portico and returned to `pi --continue --print`. The last prompt included the two preceding exchanges and the listing still contained one session. |
| @openma/pi-acp 0.1.9 with Pi SDK 1.12.0 | Streaming and restored context worked across a host restart. The experiment did not establish an advantage that required changing the default Pi example. |

For a separate Codex handoff check, start an interactive TUI in a disposable directory, send one prompt and exit normally. With the same CLI and home, [restore the conversation](agents.md#reopen-history-saved-by-a-program) through ACP, send another prompt and end the agent. Resume the original session ID in the TUI and inspect the local model's third request for both previous exchanges. This worked with `--no-daemon` and one session file. In two separate default-mode runs the TUI exited normally. After 3 s and 10 s respectively the session appeared in the list, but the adapter rejected `session/load` with `thread_active_writer`. Portico reported `history_unavailable`. Treat listing and ownership as separate observations. A noninteractive `codex exec` run did not appear in the adapter's listing.

In the [desktop conversation check](../tests/agents_e2e.py), a 1440 × 900 browser showed a heading, table and code before the fixture released the end of the answer. A selection and the other pane's draft survived the update. In separate [two-pane plain text runs](../tests/ade_agent_stream.py) the original and updated views recorded 6 and 7 visible updates, 416 and 338 ms median update gaps, 65,567 and 68,966 GET bytes and 31 and 32 ms of Python CPU time. The machine was under variable load. These samples exercise the plain text path and establish no speedup or Markdown rendering benchmark.

The same two-pane probe now measures time from the start of the scripted send to the first answer DOM change. Loading both readers before any text arrived gave one sample of 938 ms against 757 ms for Chat. Deferring the reader request until text arrives gave 856–906 ms with `--split --reader` and 828–831 ms with `--split` over two runs each. All four runs showed seven updates. Median gaps were 354–363 ms with readers and 311–314 ms in Chat. Agent GETs transferred 68,384–68,460 and 70,084–70,119 bytes respectively, excluding reader assets. Python CPU times were 78–79 and 33–36 ms. Variable machine load and the small sample limit comparisons. These numbers exclude browser CPU and paint. A [separate gated check](../tests/agents_e2e.py) blocks the reader response through the last chunk and checks the first heading, subsequent emphasis and final text in the visible transcript.

### Conversation controls

On Linux ARM64 we ran Codex ACP 2.18.0 and pi-acp 0.0.36 against loopback models with separate temporary homes. Both adapters confirmed a model change and sent the selected model and `high` reasoning effort on the next request. Restoring the conversation returned those selections. Codex also offered a collaboration mode. In a separate check the bundled Codex runtime acknowledged `persistent` but sent `disabled` for the test provider. The picker reports the adapter's selection. We did not verify how a paid provider interprets it.

Scripted readings of 123,840 out of 258,400 tokens for Codex and 30,720 out of 64,000 for Pi each showed 52% remaining. Only Codex reported account limits. Its simulated weekly and five-hour usage of 36% and 8% showed 64% and 92% remaining. The browser requested no account details.

The [split-pane check](../tests/agent_controls_e2e.py) holds a setting change while the user types, then moves focus to the other conversation. The original Plannotator document, both drafts and focus survived confirmation. Dropping a successful response produced one receipt lookup without a second change. At 1024 pixels the settings panel opened above the composer and Escape returned focus to the opener. At 360 pixels simulated taps reached the panel, command list and Send. Physical touch and native mobile pickers remain unverified.

In headless Chromium at 1366 × 820, the [typing probe](../tests/agent_latency_e2e.py) appended 150 characters to a nonempty draft three times per build. With the offline adapter offering session controls, total synchronous input handling took 1.6–3.3 ms on `3e6f113` and 3.4–4.4 ms with the controls visible. Neither build changed form attributes or children during typing. These small samples exclude browser paint, network time and model latency.

## Desktop ACP interaction

Tested on a Linux ARM64 host using disposable Go services, an offline ACP adapter and headless Chromium. The comparison build was `9ff808f`. Machine load varied considerably across runs. These are local measurements of the indicated stages, with no inference time or physical display measurement.

### Reading while the agent writes

The [long-answer probe](../tests/agent_scroll.py) starts with 79,970 characters of Markdown including 200 sections, code fences and a 500-item final list. During four seconds the adapter adds 40 more items at 100 ms intervals. In one mode the viewport follows the end. In the other it moves 6,000 pixels through earlier text. The table uses adjacent before and after runs at 1366 × 840. Each pair includes a final check of the 200 headings and 1,740 items, offline wheel scrolling and selection.

| Mode | DOM batches | Animation frame intervals | p95 gap | Gaps over 50 ms | Renderer task time |
| --- | ---: | ---: | ---: | ---: | ---: |
| Following, before | 26 | 148 | 83.3 ms | 26 | 2,457 ms |
| Following, after | 38 | 224 | 33.3 ms | 0 | 1,643 ms |
| Reading earlier text, before | 25 | 120 | 100.1 ms | 25 | 3,082 ms |
| Reading earlier text, after | 37 | 201 | 33.4 ms | 1 | 2,342 ms |

Frame gaps measure the browser's animation callbacks. Task time is the change in Chromium's Performance.TaskDuration, including other work on the renderer thread. Under heavier load the original view had p95 gaps above 300 ms. Deferring only offscreen work left the following case expensive. The updated renderer also batches large unsplittable Markdown blocks while exposing new text immediately.

The [online wheel test](../tests/agent_wheel_e2e.py) held an ordinary long poll open. Fifteen wheel gestures per view and a jump to **Latest** produced zero additional Agent requests, reader requests, WebSocket connections or outbound frames. One independent idle-lock activity POST occurred. A separate disposable PTY check with the terminal input switch on observed zero input frames for a single wheel event in normal scrollback, three direction-key frames on an alternate screen without mouse tracking and one frame with mouse reporting enabled. Programs can select different terminal modes.

### Finishing a long reply in Plannotator

Run `mise exec -- python -m tests.agent_scroll --reader --through-end` to keep moving for 800 ms after the nominal four-second stream. The [probe](../tests/agent_scroll.py) uses the same 200-section reply in a warm reader and checks the final heading position. Eight alternating Chromium runs per build gave these medians.

| Measurement | Convert immediately | Wait for 160 ms without scrolling |
| --- | ---: | ---: |
| Distance before conversion | 5,125 px | 6,000 px |
| Largest frame gap during motion | 1,250 ms | 42 ms |
| Stream end to first frame with the reply ready for annotations | 1,341 ms | 2,025 ms |
| Renderer task time including conversion | 2,818 ms | 2,673 ms |

Immediate conversion interrupted all eight scrolls. Waiting kept the final text readable and preserved the heading within two pixels. The full layout still runs after motion stops. Host load varied substantially. These frame callbacks approximate browser responsiveness, and renderer task time includes scheduling delays.

Only replies of at least 16,384 UTF-16 code units or more than 256 lines use this pause. A range selection begun during the pause survived until release. Automatic scrolling at the bottom added no pause.

For the cold reader check, use the first 100 sections and 250 checklist items as the first reply in Chromium at 1550 × 950 on loopback. End the stream 900 ms after the list and sandbox arrive, with no further items. In two runs per build, loading the Latin fonts while waiting reduced layout time from 326–347 ms to 111–114 ms. Time from release to the second animation callback after reveal dropped from 1,113–1,153 ms to 769–851 ms. Inter reused the workspace response. A cold reader fetches 23,128 bytes of Geist Mono even for plain prose. Ordinary chat never fetched it.

### Typing an annotation in a long reply

Use the [scroll fixture](../tests/fake_acp.py) without the 40 incremental items in a 1550 × 950 Chromium window. Wait until all 200 code fences are highlighted. Select part of the last section's paragraph and type 21 characters into a new comment at 80 ms intervals. The numbers below are medians of five alternating pairs of production builds, starting from `03c202d`. Each run checked the exact text, keyboard focus and a single insertion into the unsent draft.

| Measurement | Before | Reuse unchanged reply blocks |
| --- | ---: | ---: |
| Median keydown to second animation callback | 67 ms | 25 ms |
| p95 keydown to second animation callback | 185 ms | 37 ms |
| Tasks over 50 ms | 18 | 0 |
| Renderer task time | 2,013 ms | 376 ms |

The callbacks approximate visual feedback. Task time includes 420 ms of observation after typing. The comment stays editable locally. Only changes to the selected passage's annotations need to update that reply.

### Waiting for new text

The [transport probe](../tests/ade_agent_stream.py) used Chromium network emulation at 120 ms latency and 250,000 bytes/s in each direction. Two alternating runs per build compared the transport changes in isolation. First text measures scripted send to first assistant DOM change. The gap is the median interval between DOM updates in the observed conversation. GET transfer sizes exclude reader assets. CPU is Python test-driver time.

| Layout | First text | Median gap | Updates | Agent GET bytes | Driver CPU |
| --- | ---: | ---: | ---: | ---: | ---: |
| One pane | 443–474 → 287–334 ms | 165–173 → 158–178 ms | 15 → 15–16 | 41,072–41,107 → 40,635–42,672 | 25–28 → 25–29 ms |
| Two chats | 803–828 → 389–407 ms | 324–328 → 190–224 ms | 7 → 12–13 | 68,333–70,156 → 63,090–64,653 | 32–34 → 30–33 ms |
| Two Plannotator panes | 895–953 → 376–411 ms | 399–429 → 217–230 ms | 6 → 12 | 65,776–65,931 → 63,101–63,312 | 72–76 → 72–74 ms |
| Two chats plus two idle hosts | 1,005 → 361–416 ms | 335–344 → 200–210 ms | 7 → 12–13 | 68,491–69,667 → 65,225–65,228 | 33–37 → 31–33 ms |

The [delayed-receipt check](../tests/agent_latency_e2e.py) holds delivery, the receipt and conversation updates separately. Entering 150 characters into an existing draft at 1366 × 820 reduced form mutation records from 2,550 to zero and cumulative synchronous input handling from 49.8–64.5 to 8.0–9.9 ms in two runs with only the input handler changed. This excludes paint and network latency.
