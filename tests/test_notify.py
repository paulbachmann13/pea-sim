import json
import subprocess

import pytest

from sim import notify as nt


def stream(result="ENVOYÉ", called=True, tool_error=False):
    ev = []
    if called:
        ev.append({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "t1", "name": nt.GMAIL_TOOL}]}})
        ev.append({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t1",
                                                            "is_error": tool_error}]}})
    ev.append({"type": "result", "result": result})
    return "\n".join(json.dumps(e) for e in ev)


class Proc:
    def __init__(self, **kw):
        self.returncode, self.stdout, self.stderr = 0, stream(**kw), ""


@pytest.fixture
def n(cfg):
    cfg["notify"].update(email="moi@icloud.com", via_claude_gmail=True, smtp_password="", ntfy_topic="")
    cfg["agents"]["claude_bin"] = "claude-fake"
    return cfg


def run_with(monkeypatch, proc, calls):
    def fake(cmd, **kw):
        calls.append((cmd, kw["input"]))
        if isinstance(proc, Exception):
            raise proc
        return proc
    monkeypatch.setattr(nt.subprocess, "run", fake)


def test_gmail_alert_is_sent_through_claude(monkeypatch, n):
    calls = []
    run_with(monkeypatch, Proc(), calls)
    assert nt.notify(n, "❌ PEA sim : le run a échoué", "boom") is True
    cmd, prompt = calls[0]
    assert "mcp__claude_ai_Gmail__send_message" in cmd[cmd.index("--allowedTools") + 1]
    assert cmd[cmd.index("--tools") + 1] == "ToolSearch"            # l'outil Gmail est différé : il faut pouvoir le charger
    assert "Destinataire : moi@icloud.com" in prompt and "Objet : ❌ PEA sim" in prompt and "boom" in prompt


@pytest.mark.parametrize("proc", [Proc(result="ÉCHEC", called=False), Proc(called=False), Proc(tool_error=True),
                                  subprocess.TimeoutExpired("claude", 180)])
def test_gmail_failure_is_reported_as_not_sent(monkeypatch, n, proc):
    run_with(monkeypatch, proc, [])
    assert nt.notify(n, "t", "m") is False


def test_gmail_disabled_without_address_or_flag(monkeypatch, n):
    calls = []
    run_with(monkeypatch, Proc(), calls)
    n["notify"]["via_claude_gmail"] = False
    assert nt.notify(n, "t", "m") is False and calls == []
    n["notify"].update(via_claude_gmail=True, email="")
    assert nt.notify(n, "t", "m") is False and calls == []


@pytest.mark.parametrize("proc, tries", [(Proc(called=False), 2), (Proc(tool_error=True), 1), (Proc(), 1)])
def test_gmail_retries_only_if_the_tool_was_never_called(monkeypatch, n, proc, tries):
    calls = []
    run_with(monkeypatch, proc, calls)
    nt.notify(n, "t", "m")
    assert len(calls) == tries
