"""Verify a completed task on an emulator survives process death during Save As.

Run with --serial, --task-name and --sha256 for an existing completed test download.
The system document picker should point to the emulator's local Downloads directory.
"""

import argparse
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import uuid
import xml.etree.ElementTree as ET


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--package", choices=("app.maobu.fetch", "app.maobu.fetch.debug"), default="app.maobu.fetch.debug")
    parser.add_argument("--task-name", required=True)
    parser.add_argument("--sha256", required=True)
    args = parser.parse_args()
    if not re.fullmatch(r"[a-fA-F0-9]{64}", args.sha256):
        parser.error("Expected a SHA-256 digest")
    adb = shutil.which("adb")
    if not adb and os.environ.get("LOCALAPPDATA"):
        adb = str(Path(os.environ["LOCALAPPDATA"]) / "Android/Sdk/platform-tools/adb.exe")
    if not adb:
        parser.error("Add Android platform-tools to PATH")

    def execute(*command, check=True):
        return subprocess.run([adb, "-s", args.serial, *command], check=check,
                              capture_output=True, timeout=45).stdout.decode("utf-8", "replace").strip()

    def shell(*command):
        return execute("shell", *command)

    def wait_control(predicate):
        until = time.monotonic() + 60
        while time.monotonic() < until:
            try:
                shell("uiautomator", "dump", "/data/local/tmp/maobu-document-test.xml")
                xml = ET.fromstring(execute("exec-out", "cat", "/data/local/tmp/maobu-document-test.xml"))
                for node in xml.iter("node"):
                    if predicate(node):
                        return node
            except (subprocess.CalledProcessError, ET.ParseError):
                pass
            time.sleep(.4)
        raise AssertionError("Expected control was missing from the picker or download screen")

    def tap(node):
        x, y, right, bottom = map(int, re.findall(r"\d+", node.get("bounds")))
        shell("input", "tap", str((x + right) // 2), str((y + bottom) // 2))

    def label(node):
        return node.get("text", "") + " " + node.get("content-desc", "")

    if shell("getprop", "ro.kernel.qemu") != "1":
        raise RuntimeError("Select a test emulator for this process-death check")
    shell("am", "start", "-W", "-n", args.package + "/app.maobu.fetch.MainActivity")
    tap(wait_control(lambda n: args.task_name in label(n) and "已完成" in label(n)))
    tap(wait_control(lambda n: "另存到手机" in label(n)))
    field = wait_control(lambda n: n.get("class") == "android.widget.EditText" and
                         "documentsui" in n.get("package", ""))
    original_pid = execute("shell", "pidof", args.package, check=False)
    if not original_pid:
        raise AssertionError("Process exited before the deliberate kill")
    shell("am", "kill", args.package)
    end = time.monotonic() + 10
    while execute("shell", "pidof", args.package, check=False):
        if time.monotonic() >= end:
            raise AssertionError("The app remained active behind the document picker")
        time.sleep(.2)
    print(f"Android stopped PID {original_pid} while the document picker remained open", flush=True)

    fresh = "maobu-restored-" + uuid.uuid4().hex[:12] + Path(args.task_name).suffix
    tap(field)
    shell("input", "keycombination", "113", "29")
    shell("input", "text", fresh)
    tap(wait_control(lambda n: n.get("resource-id") == "android:id/button1" and
                     "documentsui" in n.get("package", "") and n.get("enabled") == "true"))
    remote = "/sdcard/Download/" + fresh
    with tempfile.TemporaryDirectory() as temp:
        local = Path(temp) / fresh
        end = time.monotonic() + 80
        while time.monotonic() < end:
            execute("pull", remote, str(local), check=False)
            if local.is_file() and hashlib.sha256(local.read_bytes()).hexdigest() == args.sha256.lower():
                break
            time.sleep(.5)
        else:
            size = local.stat().st_size if local.exists() else "missing"
            raise AssertionError(f"Recovered export in Downloads has unexpected contents ({size} bytes)")
        current_pid = shell("pidof", args.package)
        if not current_pid or original_pid == current_pid:
            raise AssertionError("Expected Android to recreate the process for the picker result")
        print(f"PASS {original_pid} -> {current_pid}, {local.stat().st_size} bytes, SHA-256 {args.sha256.lower()}")


if __name__ == "__main__":
    main()
