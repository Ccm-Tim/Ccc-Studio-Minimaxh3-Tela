"""Double-click launcher (runs windowless via pythonw).

Usage: runtime\\pythonw.exe launcher.pyw [target]
  target = webui  -> open http://127.0.0.1:<port>/          (default)
  target = studio -> open http://127.0.0.1:<port>/projects.html

Behaviour: if a Tela H3 Studio backend is already running (ports scanned),
just open the browser on it. Otherwise start the backend, wait for ready,
then open the browser.
"""
import os
import sys
import time
import threading
import ctypes
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

# pythonw has no console: route std streams to a log file so print() never dies
LOG = ROOT / "outputs" / "logs" / "launcher.log"
LOG.parent.mkdir(parents=True, exist_ok=True)
sys.stdout = open(LOG, "a", buffering=1, encoding="utf-8", errors="replace")
sys.stderr = sys.stdout


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


TARGET = "webui"
for a in sys.argv[1:]:
    if a.lower() in ("studio", "projects"):
        TARGET = "studio"

PAGE = "/projects.html" if TARGET == "studio" else "/"
log(f"launcher start target={TARGET}")

from app.server import config, netports  # noqa: E402


def _candidates():
    cfg = config.load_config()
    ports = {17910, 17911, 17912, 17913}
    if cfg.get("backend_port"):
        ports.add(int(cfg["backend_port"]))
    return sorted(ports)


def _alive(port: float | int) -> bool:
    try:
        import urllib.request
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/status", timeout=1.5) as r:
            return r.status == 200
    except Exception:
        return False


def find_running():
    for p in _candidates():
        if _alive(p):
            return int(p)
    return None


def open_url(url: str) -> None:
    """Open the browser in the FOREGROUND; fall back twice, then show a popup."""
    log(f"opening {url}")
    try:
        rc = ctypes.windll.shell32.ShellExecuteW(None, "open", url, None, None, 1)
        if rc > 32:
            log(f"opened via ShellExecuteW rc={rc}")
            return
        log(f"ShellExecuteW rc={rc} (<=32 means failure), trying webbrowser")
    except Exception as exc:
        log(f"ShellExecuteW exception: {exc}")
    try:
        webbrowser.open(url)
        log("opened via webbrowser")
        return
    except Exception as exc:
        log(f"webbrowser exception: {exc}")
    try:
        ctypes.windll.user32.MessageBoxW(
            None, f"浏览器未能自动打开，请手动访问：\n\n{url}", "Tela H3 Studio", 0)
    except Exception:
        pass


def main() -> None:
    port = find_running()
    started_here = False
    if port is None:
        port = netports.pick_port(17910, [17911, 17912, 17913, 18080])
        log(f"no running backend; starting on {port}")
        t = threading.Thread(
            target=_run_server, args=(port,), daemon=True)
        t.start()
        deadline = time.time() + 60
        while time.time() < deadline and not _alive(port):
            time.sleep(0.5)
        started_here = _alive(port)
        log(f"server alive: {started_here}")
    else:
        log(f"found running backend on {port}")

    open_url(f"http://127.0.0.1:{port}{PAGE}")
    if started_here:
        # keep the process alive as the server host
        while True:
            time.sleep(3600)


def _run_server(port: int) -> None:
    import uvicorn
    from app.server import main as app_main

    app_main.set_port(port)
    uvicorn.run(app_main.app, host="127.0.0.1", port=port, log_level="error")


if __name__ == "__main__":
    main()
