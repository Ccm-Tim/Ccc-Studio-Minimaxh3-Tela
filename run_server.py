"""Standalone launcher: pick a free backend port, then run uvicorn.

Used by scripts/start_webui.bat with the embedded runtime:
    runtime\python.exe run_server.py
Works from any machine (no fixed port baked in).
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from app.server import config, netports  # noqa: E402


def main() -> None:
    cfg = config.load_config()
    port = netports.pick_port(
        int(cfg.get("backend_port", 0) or 0),
        [17910, 17911, 17912, 17913, 18080, 18081],
    )
    import uvicorn
    from app.server import main as app_main

    app_main.set_port(port)
    print(f"[tela-studio] WebUI:  http://127.0.0.1:{port}")
    print(f"[tela-studio] workspace: {config.WORKSPACE}")
    uvicorn.run(app_main.app, host="127.0.0.1", port=port, log_level="warning")


if __name__ == "__main__":
    main()
