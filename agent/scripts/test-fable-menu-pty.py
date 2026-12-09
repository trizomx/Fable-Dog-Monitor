#!/usr/bin/env python3
"""Validate the actual interactive presentation without altering any host services."""
import errno
import os
import pathlib
import pty
import select
import signal
import subprocess
import sys
import tempfile
import time

TITLE = "Fable Dog Agent 管理面板"
PROMPT = "请选择 [0-9]："
RETURN = "按回车返回菜单，输入 0 退出："
ENTER = b"\x1b[?1049h"
EXIT = b"\x1b[?1049l"
SCROLLBACK_CLEAR = b"\x1b[3J"

class Session:
    def __init__(self, script, env):
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            os.execvpe("bash", ["bash", str(script)], env)

    def read(self, expected=None):
        stop = time.monotonic() + 6
        output = b""
        while time.monotonic() < stop:
            ready = select.select([self.fd], [], [], .2)[0]
            if ready:
                try:
                    chunk = os.read(self.fd, 4096)
                except OSError as exc:
                    if exc.errno == errno.EIO:
                        break
                    raise
                if not chunk:
                    break
                output += chunk
            assert SCROLLBACK_CLEAR not in output, "the panel must never erase terminal scrollback"
            if expected is not None and expected in output:
                return output
        if expected is not None:
            raise AssertionError((expected, output))
        return output

    def send(self, value):
        os.write(self.fd, value)

    def close(self):
        try:
            os.close(self.fd)
        finally:
            os.waitpid(self.pid, 0)

source = pathlib.Path(sys.argv[1]).read_text(encoding="utf-8")
assert "readonly SCRIPT_VERSION='" in source
with tempfile.TemporaryDirectory() as temp_name:
    temp = pathlib.Path(temp_name)
    env = dict(os.environ, TERM="xterm-256color", PATH=f"{temp}:{os.environ['PATH']}")
    (temp / "systemd").mkdir()
    script = temp / "fable-dog-agent.sh"
    script.write_text(source.replace("/run/systemd/system", str(temp / "systemd"))
                      .replace("/usr/local/bin/fable-", str(temp / "fable-")), encoding="utf-8")
    for name, text in {
        "systemctl": 'exit 1',
        "journalctl": "printf '%s\\n' '本地日志样例'",
    }.items():
        tool = temp / name
        tool.write_text(f"#!/bin/sh\n{text}\n", encoding="utf-8")
        tool.chmod(0o755)

    session = Session(script, env)
    try:
        screen = session.read(PROMPT.encode())
        assert ENTER in screen and TITLE.encode() + b"\r\n" in screen
        assert "1) 安装 Agent\r\n2) 更新管理脚本\r\n3) 更新 Agent".encode() in screen
        session.send(b"4\n")
        outcome = session.read(RETURN.encode())
        assert "操作未成功".encode() in outcome
        session.send(b"\n")
        assert TITLE.encode() in session.read(PROMPT.encode())
        session.send(b"8\n")
        assert "本地日志样例".encode() in session.read(RETURN.encode())
        session.send(b"0\n")
        assert EXIT in session.read(), "leaving the log result must restore the original terminal"
    finally:
        session.close()

    session = Session(script, env)
    try:
        assert ENTER in session.read(PROMPT.encode())
        os.kill(session.pid, signal.SIGINT)
        assert EXIT in session.read(), "interrupt must restore the original terminal"
    finally:
        session.close()

    session = Session(script, dict(env, TERM="dumb"))
    try:
        assert b"\x1b" not in session.read(PROMPT.encode())
        session.send(b"0\n")
        assert b"\x1b" not in session.read()
    finally:
        session.close()

    result = subprocess.run(["bash", str(script), "--help"], env=env, capture_output=True, check=True)
    assert b"\x1b" not in result.stdout and TITLE.encode() not in result.stdout
print("Passed: actual PTY alternate screen, Chinese vertical menu, failed action, return, log exit, Ctrl-C, dumb terminal, direct CLI.")
