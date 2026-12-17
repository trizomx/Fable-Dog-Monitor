#!/usr/bin/env python3
"""Exercise managed keep/purge via the real script, confined to a temporary fixture."""
import hashlib
import os
import pathlib
import sqlite3
import subprocess
import sys
import tempfile

source = pathlib.Path(sys.argv[1]).read_text(encoding="utf-8")

def check_managed_uninstall(init, managed_mode):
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

        config.write_text('SERVER_ID="fixture"\nWORKER_URL="https://fixture.invalid/update"\n', encoding="utf-8")
        config.chmod(0o600)
        executable("stat", "if [ \"$1\" = -c ] && [ \"$2\" = '%u:%a' ]; then printf '0:%s\\n' \"$(/usr/bin/stat -c %a \"$3\")\"; else exec /usr/bin/stat \"$@\"; fi")
        def run(*args):
            return subprocess.run(["bash", str(script), *args], env=env, capture_output=True)
        armed = run("allow-panel-uninstall", "on")
        assert armed.returncode == 0, armed.stderr
        key = armed.stdout.decode().splitlines()[-1]
        assert len(key) == 64 and run("allow-panel-uninstall", "on").stdout == armed.stdout
        assert (root / "state" / "panel-uninstall.key").stat().st_mode & 0o777 == 0o600
        proof = hashlib.sha256(f"https://fixture.invalid/update\0fixture\0{key}".encode()).hexdigest()
        assert run("__panel-uninstall", managed_mode, "0"*64).returncode and active.exists()
        (root / "failure").touch()
        assert run("__panel-uninstall", managed_mode, proof).returncode and active.exists() and db.exists()
        (root / "failure").unlink()
        result = run("__panel-uninstall", managed_mode, proof)
        assert result.returncode == 0, result.stderr
        assert not any(path.exists() for path in (active,unit,bin_path,root / "state" / "panel-uninstall.key"))
        assert db.exists() == (managed_mode == "keep")
        assert script.exists() == (managed_mode == "keep")
        assert (root / "unrelated" / "traffic.dat").read_text() == "outside"
        assert (root / "bin" / "cf-probe").exists()
for init in ("systemd", "openrc"):
    for mode in ("keep", "purge"):
        check_managed_uninstall(init, mode)
print("Passed: paired systemd/OpenRC keep/purge, wrong proof, failed service stop and unrelated files untouched.")
