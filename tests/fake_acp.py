"""Offline ACP v1 subprocess for host and browser tests. Needs no user config."""

import json
import os
import random
import subprocess
import sys
import time
from pathlib import Path

HELPER = """
import signal
from pathlib import Path
signal.signal(signal.SIGTERM, lambda *args: Path("stopped").touch())
signal.alarm(5)
print("ready", flush=True)
signal.pause()
"""

CHILD = {
    "opencode/child-session": {
        "id": "private-child",
        "parentID": "s",
        "depth": 1,
        "title": "Reviewer",
    }
}


def rpc(**fields):
    return json.dumps({"jsonrpc": "2.0", **fields})


def emit(**fields):
    print(rpc(**fields), flush=True)


def update(event, **values):
    emit(
        method="session/update",
        params={"sessionId": "s", "update": {"sessionUpdate": event, **values}},
    )


def say(text):
    update("agent_message_chunk", content={"type": "text", "text": text})


def hold_while(filename):
    for _ in range(400):
        if not Path(filename).exists():
            return
        time.sleep(0.05)


def session_options(values):
    def choice(category, options, key=None):
        key = key or category
        return {
            "type": "select",
            "id": key,
            "name": category.replace("_", " ").title(),
            "category": category,
            "currentValue": values[key],
            "options": [{"value": v, "name": v.title()} for v in options],
        }

    levels = ["low", "medium"] if values["model"] == "mini" else ["medium", "high"]
    return [
        choice("model", ["mini", "large", "unavailable"]),
        choice("thought_level", levels, "reasoning_effort"),
        choice("collaboration_mode", ["default", "plan"]),
        choice("mode", ["read-only", "agent-full-access"]),
    ]


def mcp(server, turn, text):
    # Keep this test fixture from becoming an arbitrary subprocess launcher.
    assert Path(server["command"]).samefile(f"/proc/{os.getppid()}/exe")
    assert len(server["args"]) == 3 and server["args"][0] == "acp-delegate"
    payload = {"name": "delegate", "arguments": {"turn": turn, "task": text}}
    commands = [
        rpc(id=1, method="initialize", params={"protocolVersion": "2025-11-25"}),
        rpc(method="notifications/initialized"),
        rpc(id=2, method="tools/list"),
        rpc(id=3, method="tools/call", params=payload),
        rpc(id=4, method="tools/call", params=payload),
    ]
    result = subprocess.run(
        [server["command"], *server["args"]],
        input="\n".join(commands) + "\n",
        capture_output=True,
        timeout=10,
        text=True,
        check=True,
    )
    hello, tools, first, second = map(json.loads, result.stdout.splitlines())
    assert hello["result"]["capabilities"] == {"tools": {}}
    assert tools["result"]["tools"][0]["name"] == "delegate"
    assert second["result"]["isError"]
    return "Denied" if first["result"].get("isError") else "Delegated"


def main():
    servers = []
    controls = None
    prompt = permission = None
    for line in sys.stdin:
        msg = json.loads(line)
        assert msg["jsonrpc"] == "2.0"
        method, params = msg.get("method"), msg.get("params")
        if method == "initialize":
            assert params["protocolVersion"] == 1
            caps = params["clientCapabilities"]
            version = 2 if "unsupported" in sys.argv else 1
            emit(
                id=msg["id"],
                result={"protocolVersion": version, "agentCapabilities": {}},
            )
        elif method == "session/new":
            assert params["cwd"] == os.getcwd()
            servers = params["mcpServers"]
            if "tree" in sys.argv:
                # This child has independent pipes and outlives the adapter.
                helper = subprocess.Popen(
                    [sys.executable, "-I", "-c", HELPER],
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.PIPE,
                )
                assert helper.stdout.readline() == b"ready\n"
            if "auth" in sys.argv:
                emit(id=msg["id"], error={"code": -32000, "message": "auth required"})
            elif Path("agent-controls").exists():
                controls = {
                    "model": "mini",
                    "reasoning_effort": "low",
                    "collaboration_mode": "default",
                    "mode": "read-only",
                }
                emit(
                    id=msg["id"],
                    result={
                        "sessionId": "s",
                        "configOptions": session_options(controls),
                    },
                )
                hold_while("hold-commands")
                update(
                    "available_commands_update",
                    availableCommands=[
                        {"name": "status", "description": "Show token use"},
                        {"name": "$inspect", "description": "Inspect a change"},
                        {
                            "name": "review",
                            "description": "Review changes",
                            "input": {"hint": "revision"},
                        },
                    ],
                )
            else:
                emit(id=msg["id"], result={"sessionId": "s"})
        elif method == "session/set_config_option":
            assert controls and params["sessionId"] == "s" and prompt is None
            key, value = params["configId"], params["value"]
            assert key in controls and key != "mode"
            if value == "unavailable":
                emit(id=msg["id"], error={"code": -32602, "message": "private error"})
                continue
            if key == "model":
                hold_while("hold-config")
                controls["reasoning_effort"] = "medium"
            controls[key] = value
            emit(id=msg["id"], result={"configOptions": session_options(controls)})
        elif method == "session/prompt":
            assert params["sessionId"] == "s" and prompt is None
            prompt = msg["id"]
            blocks = params["prompt"]
            text = blocks[0]["text"]
            if text.startswith("Review only the committed changes"):
                while (Path.cwd().parent / "hold-workers").exists():
                    time.sleep(0.01)
            if text in ("wait", "ignore cancel"):
                say("Waiting")
                continue
            if text == "exit":
                return
            if text == "reject":
                emit(id=prompt, error={"code": -32602, "message": "private error"})
                prompt = None
                continue
            if text == "clear plan":
                update("plan", entries=[])
            if text in (
                "permission",
                "permission child",
                "permission plan",
                "permission large",
                "permission delegate",
                "permission diff",
                "permission extra",
            ):
                tool = {"toolCallId": "x", "title": "Write file", "kind": "edit"}
                tool["rawInput"] = {"path": "./example.txt", "text": "hello"}
                if text == "permission child":
                    say("Checking review\n")
                    update(
                        "agent_message_chunk",
                        content={"type": "text", "text": "Child analysis"},
                        _meta=CHILD,
                    )
                    tool.update(
                        toolCallId="private-child:x",
                        title="Reviewer: Write file",
                        _meta=CHILD,
                    )
                    tool["rawInput"]["path"] = "./child.txt"
                if text == "permission plan":
                    assert caps.get("plan") == {}
                    entries = [
                        {
                            "content": "Review code",
                            "status": "completed",
                            "priority": "high",
                        },
                        {
                            "content": "Check tests",
                            "status": "in_progress",
                            "priority": "medium",
                        },
                    ]
                    update("plan", entries=entries)
                    update(
                        "plan_update",
                        _meta=CHILD,
                        plan={
                            "type": "markdown",
                            "planId": "private-plan",
                            "path": "/private-file",
                            "content": "## Notes\n<img src=x> Review cases",
                        },
                    )
                if text == "permission large":
                    tool["rawInput"]["text"] = "x" * 9000
                if text == "permission diff":
                    del tool["rawInput"]
                    tool["content"] = [
                        {
                            "type": "diff",
                            "path": "guide.md",
                            "oldText": "hello",
                            "newText": "<img src=x>\nnew line",
                        }
                    ]
                if text == "permission extra":
                    tool["rawInput"]["replaceAll"] = True
                update("tool_call", **tool, status="pending")
                request = {k: tool[k] for k in ("toolCallId", "_meta") if k in tool}
                options = [
                    {"kind": "allow_once", "optionId": "yes", "name": "Allow once"},
                    {"kind": "reject_once", "optionId": "no", "name": "Reject once"},
                    {"kind": "allow_always", "optionId": "all", "name": "Always"},
                ]
                permission = "confirm"
                emit(
                    id=permission,
                    method="session/request_permission",
                    params={
                        "sessionId": "s",
                        "toolCall": request,
                        "options": options,
                    },
                )
                continue
            if controls and text == "/status":
                update("usage_update", used=4000, size=16000)
                pool = {
                    "poolId": "codex",
                    "meters": [
                        {"window": "PT5H", "usedPercent": 22},
                        {"window": "P7D", "usedPercent": 36},
                    ],
                }
                emit(method="quota/status_update", params={"pools": [pool]})
                say("Session status")
            elif text == "empty report":
                say("   ")
            elif text == "mixed report":
                say("fragment")
                update("agent_message_chunk", content={"type": "image"})
            elif text.startswith("delegate "):
                turn = json.loads(blocks[-1]["text"])["turn"] if len(blocks) > 1 else 0
                say(mcp(servers[0], turn, text.removeprefix("delegate ")))
            elif text == "malformed":
                say({"wrong": 1})
            elif text in ("Reader probe", "Fence probe"):
                fence = text == "Fence probe"
                if fence:
                    say("[notes][doc]\n\n~~~go\n" + "fmt.Println(0)\n" * 740)
                else:
                    say("## First block\n\n")
                chunks = [
                    ("more", "**Second block**"),
                    ("finish", "\n\nDone"),
                ]
                if fence:
                    chunks = [
                        ("more", "// incoming\n"),
                        ("finish", "~~~\n\n**Done**\n\n[doc]: ./later.md"),
                    ]
                for gate, chunk in chunks:
                    for _ in range(400):
                        if (Path.cwd() / gate).exists():
                            break
                        time.sleep(0.05)
                    say(chunk)
            elif text == "Markdown probe":
                say("## Review 中文\n\n**Keep** this passage.\n\n")
                say("| Field | Value |\n| --- | --- |\n| id | " + "a" * 200 + " |\n\n")
                say("~~~ts\nconst id = '" + "b" * 200 + "';\n~~~\n\n")
                say(
                    "<img src=x> [local](./plan.md) ![image](https://invalid.test/x)\n\n"
                )
                # Exercise resuming at a parsed top-level block after 4 KiB.
                say("context " * 550 + "\n\n")
                say("\n".join(f"- item {i}" for i in range(40)))
                for _ in range(300):
                    if (Path.cwd() / "finish-answer").exists():
                        break
                    time.sleep(0.05)
                say("\n- item 40\n\n**Done**")
            elif text == "scroll probe":
                report = "".join(
                    f"## Section {i} · 分步验证\n\n"
                    "检查 **工作目录** 和请求目标，保留原有草稿。"
                    "Inspect the visible progress before retrying a request.\n\n"
                    + "".join(
                        f"- Verify file `example_{j}.ts` 本地检查\n" for j in range(6)
                    )
                    + f"\n```ts\nconst progress = {i} / 200;\n```\n\n"
                    for i in range(200)
                )
                say(report + "".join(f"- Checklist item {i}\n" for i in range(500)))
                for _ in range(600):
                    if (Path.cwd() / "scroll-stream").exists():
                        break
                    time.sleep(0.05)
                for i in range(40):
                    say(f"- Incoming {i} · **已收到**\n")
                    time.sleep(0.1)
                say("\n**Review complete**")
            elif text == "stream probe":
                say(random.Random(1).randbytes(12000).hex())
                for _ in range(24):
                    time.sleep(0.1)
                    say("中文🧭")
            elif text == "large":
                say("x" * 150000)
            else:
                say("Echo: ")
                say(text)
            emit(id=prompt, result={"stopReason": "end_turn"})
            prompt = None
        elif method == "session/cancel":
            assert params["sessionId"] == "s"
            if text == "ignore cancel":
                continue
            if permission is None:
                emit(id=prompt, result={"stopReason": "cancelled"})
                prompt = None
        elif method is None and msg["id"] == permission:
            permission = None
            outcome = msg["result"]["outcome"]
            if outcome["outcome"] == "cancelled":
                emit(id=prompt, result={"stopReason": "cancelled"})
            else:
                assert outcome["outcome"] == "selected"
                allow = outcome["optionId"] == "yes"
                update("tool_call_update", **request, status="completed")
                if text == "permission plan":
                    update("plan_removed", _meta=CHILD, planId="private-plan")
                    if allow:
                        entries[-1]["status"] = "completed"
                        update("plan", entries=entries)
                if text == "permission child":
                    say("Review allowed" if allow else "Review rejected")
                elif allow and text == "permission delegate":
                    turn = json.loads(blocks[-1]["text"])["turn"]
                    say(mcp(servers[0], turn, "review"))
                else:
                    say("Allowed" if allow else "Rejected")
                emit(id=prompt, result={"stopReason": "end_turn"})
            prompt = None


if __name__ == "__main__":
    main()
