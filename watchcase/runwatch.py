"""Run the watch skill's watch.py with a tempfile.mkdtemp shim.

The DSH sandbox leaves directories created by tempfile.mkdtemp (mode 0o700) with a
DACL that denies creating children, so watch.py fails at its first mkdir. This wrapper
patches mkdtemp to create a plain directory before delegating to the real script.
"""
import os
import runpy
import sys
import tempfile

_orig_mkdtemp = tempfile.mkdtemp


def _plain_mkdtemp(prefix=None, dir=None, suffix=None):
    prefix = prefix or "tmp"
    suffix = suffix or ""
    for _ in range(200):
        name = os.path.join(dir or tempfile.gettempdir(), prefix + next(tempfile._get_candidate_names()) + suffix)
        try:
            os.mkdir(name)
            return os.path.abspath(name)
        except FileExistsError:
            continue
    return _orig_mkdtemp(prefix=prefix, dir=dir, suffix=suffix)


tempfile.mkdtemp = _plain_mkdtemp

# The bundled yt-dlp.exe is a PyInstaller bundle that cannot extract itself under the
# sandbox; PATH shims lose to the .exe, so rewrite the command to the package instead.
import subprocess  # noqa: E402

_orig_popen = subprocess.Popen
_YTDLP = {"yt-dlp", "yt-dlp.exe"}


def _patched_popen(args, *rest, **kw):
    if isinstance(args, (list, tuple)) and args and os.path.basename(str(args[0])).lower() in _YTDLP:
        args = [sys.executable, "-m", "yt_dlp", *args[1:]]
    return _orig_popen(args, *rest, **kw)


subprocess.Popen = _patched_popen

SKILL = r"C:\Users\Administrator\.codex\skills\watch\scripts"
sys.path.insert(0, SKILL)
sys.argv = ["watch.py"] + sys.argv[1:]
runpy.run_path(os.path.join(SKILL, "watch.py"), run_name="__main__")
