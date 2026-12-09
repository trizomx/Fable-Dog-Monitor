#!/usr/bin/env python3
"""Validate the actual interactive presentation without altering any host services."""
import errno
import os
import pathlib
import pty
import select
import sqlite3
import signal
import subprocess
import sys
import tempfile
import time

TITLE = "Fable Dog Agent 管理面板"
PROMPT = "请选择 [0-10]："
RETURN = "按回车返回菜单，输入 0 退出："
ENTER = b"\x1b[?1049h"
EXIT = b"\x1b[?1049l"
SCROLLBACK_CLEAR = b"\x1b[3J"

class Session:
    def __init__(self, script, env, *args):
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            os.execvpe("bash", ["bash", str(script), *args], env)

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

PURGE_PROMPT = "输入 DELETE 确认彻底删除：".encode()
PURGE_OK = "已彻底删除本机".encode()


def check_purge(init):
    with tempfile.TemporaryDirectory() as tmp:
        root = pathlib.Path(tmp).resolve()
        for directory in ("bin", "state", "units", "init.d", "lock", "unrelated"):
            (root / directory).mkdir()
        if init == "systemd":
            (root / "systemd").mkdir()
        env = dict(os.environ, TERM="dumb", PATH=f"{root / 'bin'}:{os.environ['PATH']}", FIXTURE_ROOT=str(root))

        def executable(name, contents):
            path = root / "bin" / name
            path.write_text("#!/bin/sh\n" + contents, encoding="utf-8")
            path.chmod(0o755)

        executable("id", "echo 0")
        executable("openrc-run", "exit 0")
        executable("rc-update", "exit 0")
        executable("rc-service", '''
if [ "$1" = --ifstarted ]; then shift; fi
case "$2" in
 status) test -f "$FIXTURE_ROOT/$1.active";;
 stop) test ! -e "$FIXTURE_ROOT/failure" || exit 8; rm -f "$FIXTURE_ROOT/$1.active";;
 *) exit 5;;
esac
''')
        executable("systemctl", '''
case "$1" in
 is-active) test -f "$FIXTURE_ROOT/${3%.service}.active";;
 disable) test ! -e "$FIXTURE_ROOT/failure" || exit 8; rm -f "$FIXTURE_ROOT/${3%.service}.active";;
 daemon-reload) exit 0;;
 *) exit 5;;
esac
''')
        executable("fable-dog-agent", "echo 'Fable Dog Agent 1.1.5k'")
        executable("cf-probe", "exit 0")
        (root / "unrelated" / "traffic.dat").write_text("outside", encoding="utf-8")
        (root / "mountinfo").touch()
        (root / "state" / "outside").symlink_to(root / "unrelated", target_is_directory=True)
        config = root / "state" / "agent.conf"
        config.write_text('SERVER_ID="fixture"\n', encoding="utf-8")
        (root / "state" / "traffic.dat").write_text("local", encoding="utf-8")
        db = root / "state" / "offline-history.sqlite"
        with sqlite3.connect(db) as conn:
            conn.execute("CREATE TABLE pending(value INTEGER)")
        (root / "state" / "offline-history.sqlite-wal").touch()
        (root / "state" / "offline-history.sqlite-shm").touch()
        script = root / "bin" / "fable-dog-agent.sh"
        script.write_text(source
            .replace("/usr/local/bin/fable-", str(root / "bin" / "fable-"))
            .replace("/var/lib/fable-cfsm-agent", str(root / "state"))
            .replace("/run/systemd/system", str(root / "systemd"))
            .replace("/etc/systemd/system/", str(root / "units") + "/")
            .replace("/sbin/openrc-run", str(root / "bin" / "openrc-run"))
            .replace("/etc/init.d/", str(root / "init.d") + "/")
            .replace("/etc/runlevels/default/", str(root / "unrelated") + "/")
            .replace("/run/lock", str(root / "lock"))
            .replace("/proc/self/mountinfo", str(root / "mountinfo")), encoding="utf-8")
        bin_path = root / "bin" / "fable-dog-agent"
        unit = root / ("units/fable-dog-agent.service" if init == "systemd" else "init.d/fable-dog-agent")
        command = f"run -instance=fable -config={config}"
        unit_text = f"ExecStart={bin_path} {command}\n" if init == "systemd" else f'command="{bin_path}"\ncommand_args="{command}"\n'
        unit.write_text(unit_text, encoding="utf-8")
        active = root / "fable-dog-agent.active"
        active.touch()

        def confirm(answer, *args):
            session = Session(script, env, *args)
            try:
                if not args:
                    assert "10) 彻底删除".encode() in session.read(PROMPT.encode())
                    session.send(b"10\n")
                session.read(PURGE_PROMPT)
                session.send(answer)
                return session.read()
            finally:
                session.close()

        refused = subprocess.run(["bash", str(script), "purge"], input=b"DELETE\n",
                                 env=env, capture_output=True)
        assert refused.returncode and active.exists() and db.exists()
        assert "已取消彻底删除".encode() in confirm(b"NO\n", "purge")
        assert active.exists() and db.exists() and script.exists()
        unit.write_text("unrelated service", encoding="utf-8")
        assert "无法识别的同名服务".encode() in confirm(b"DELETE\n", "purge")
        assert active.exists() and unit.exists() and db.exists()
        unit.write_text(unit_text, encoding="utf-8")
        (root / "failure").touch()
        assert "无法停止并注销".encode() in confirm(b"DELETE\n", "purge")
        assert active.exists() and unit.exists() and db.exists() and script.exists()
        (root / "failure").unlink()
        # An actual mounted path represented in mountinfo must be rejected before stopping services.
        (root / "mountinfo").write_text(f"41 31 0:9 / {root}/state/foreign rw - tmpfs tmpfs rw\n")
        assert "数据目录存在挂载点".encode() in confirm(b"DELETE\n", "purge")
        assert active.exists() and db.exists()
        (root / "mountinfo").write_text("")
        (root / "state").rename(root / "saved-state")
        (root / "state").symlink_to(root / "unrelated", target_is_directory=True)
        assert "数据目录不是标准路径".encode() in confirm(b"DELETE\n", "purge")
        assert active.exists() and (root / "unrelated" / "traffic.dat").exists()
        (root / "state").unlink()
        (root / "saved-state").rename(root / "state")
        if init == "openrc":
            # Purging after a regular uninstall must still delete the retained data.
            subprocess.run(["bash", str(script), "uninstall"], env=env, capture_output=True, check=True)
            assert not active.exists() and not bin_path.exists() and db.exists() and script.exists()
        assert PURGE_OK in confirm(b"DELETE\n")
        assert not any(path.exists() for path in (active, unit, root / "state", script, bin_path))
        assert (root / "unrelated" / "traffic.dat").read_text() == "outside"
        assert (root / "bin" / "cf-probe").exists()


for init in ("systemd", "openrc"):
    check_purge(init)
print("Passed: isolated systemd/OpenRC purge, real SQLite and sidecar cleanup, unrelated files, cancelled/blocked removal, and purge after ordinary uninstall.")
