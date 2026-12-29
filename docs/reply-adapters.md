# Follow replies from a terminal

[Plannotator reader](plannotator.md) · [Execution host](host.md) · [Terminal drafts](terminal.md)

For a running session, use the program's `/copy` and paste the Markdown into the reader. You can also open selected terminal text, although the program may already have removed Markdown formatting.

To read new replies as Markdown without copying, start **one** Codex or Pi session through the updated execution host. This works independently of Inbox, ACP, skills and MCP. It adds no model requests. Normal agent usage still applies.

## Start a session

1. In a Portico terminal on the execution machine, choose the program you normally use. Run one of these commands. To read while the agent is writing, use either command below.

   ```sh
   ~/.local/bin/ade-server read-with codex --stream
   ~/.local/bin/ade-server read-with pi
   ```

   For a development build use `dist/ade-server`. If the host uses a custom configuration, supply the same absolute path before the program name, for example `dist/ade-server read-with --config "$PWD/ade-host.json" codex`. Use a direct foreground program in the Portico terminal. A nested SSH or tmux session may prevent the host from identifying its source.

   Codex streaming uses a dedicated local [Codex app server](https://developers.openai.com/codex/app-server/) with your default settings. It needs no Portico hooks. Use the interactive TUI with a prompt, `--no-alt-screen`, or `resume` or `fork`. For custom model or permission flags, use `~/.local/bin/ade-server read-with codex` without `--stream` to receive finished answers only.

2. **Only for Codex without `--stream`**. Choose **Review hooks** at startup or open `/hooks` before your first prompt. Open `SessionStart` and `Stop` in turn. Inside each, inspect **Portico reader** from **Session flags**. Its command should point to your installed executable followed by `codex-reply`. If you recognize the executable and want to share replies, press **t** on that individual hook's detail screen and **Esc** to go back. On the event list, **t** trusts all hooks. Codex records your choice. Check again after changing the executable path. See [hook trust](https://developers.openai.com/codex/hooks/#review-and-trust-hooks).
3. With that terminal active, open **Plannotator** in the inspector. If Inbox appears, choose **Annotate a reply or Markdown**. Choose **Follow terminal**. The first available batch opens at its newest reply. Read the temporary preview while the answer is arriving. When the turn finishes, the complete text opens for annotation. A new preview can open automatically on the latest untouched reply. When reviewing older answers or working on notes, use the forward arrow. Use the arrows to move between them.
4. Select text and add a comment. Choose **Review feedback** and check the target conversation. **Append to draft** adds the feedback to the browser's message draft. Send it yourself after checking the destination.

**Stop following** stops this page from fetching replies. To stop sharing new replies with the execution host, leave the wrapped program and start it normally next time. No uninstall is needed.

## What is shared

Launching with `read-with` opts this process in even when the inspector is closed. In streaming mode a [local bridge](../server/cmd/ade-server/codex_bridge.go) relays the TUI protocol, including prompts, tool traffic and approvals, over a single-use Unix socket and private pipes. It opens no network listener and logs no messages. Closing that connection ends the dedicated app server. Only the selected thread’s assistant answer is mirrored to the reader. Live preview requires Codex to label the message `final_answer`. Unlabelled assistant messages can appear at completion. A running hook session cannot switch to streaming in place.

Without `--stream`, Codex sends its latest assistant text at a Stop hook. Another hook can still continue the turn. Pi loads a [local extension](../server/cmd/ade-server/pi-reader.ts) with `-e` and previews assistant text updates, then sends completed assistant text after the run settles. The launcher writes only the extension code to the host's private state directory. Neither adapter reads historical transcript files. Replies can themselves include sensitive excerpts. Only opt in on a trusted Portico host and gateway.

A private Unix socket receives the session identity, reply identifier and Markdown. The host checks the local process against the foreground terminal and makes recent replies available to authenticated clients through the existing gateway. Each session has one replaceable preview. Cancellation clears it without adding to history. The host keeps a bounded in-memory history of up to 16 replies or 1 MiB per session for up to 32 terminals. Host restart clears it. The page can retain a snapshot after its source changes. Recheck your target if you switch conversations. Reloading the page discards local notes.

If no text appears, check the foreground program, the host version and configuration, and Codex hook trust. Oversized replies (over 256 KiB of text or 512 KiB as a socket message) are skipped. A failed delivery to the reader does not interrupt the agent. Use manual paste to recover a missed reply.

## Isolated check

With [test dependencies](testing.md) and both CLIs on PATH, run the [adapter exercise](../tests/reply_adapters_live.py) from the checkout.

```sh
mise run ade-setup
mise run browser-build
mise exec -- python -m tests.reply_adapters_live
```

This starts a disposable host and terminal core with temporary CLI profiles. It checks the two expected hook definitions inside the test profile and uses local scripted model responses. It compares the returned Markdown with the original, including a code fence and Unicode. The streaming cases hold the end of the response until Chromium shows the first text. Chromium then annotates the reply, checks the terminal draft, sends it and reads the next response. Tested with Codex CLI 0.180.0 and Pi 1.12.0. The exercise does not cover a real provider or interactive approval in `/hooks`.
