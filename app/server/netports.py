"""Port selection that avoids Windows/Hyper-V excluded port ranges.

On some machines (notably with Hyper-V/WSL) large TCP port ranges are
reserved and bind() fails with WSA error 10013. We read the reserved
ranges via netsh and only bind outside them.
"""
from __future__ import annotations

import socket
import subprocess


def _excluded_ranges() -> list[tuple[int, int]]:
    ranges: list[tuple[int, int]] = []
    try:
        out = subprocess.run(
            ["netsh", "interface", "ipv4", "show", "excludedportrange", "protocol=tcp"],
            capture_output=True, text=True, timeout=10,
        ).stdout
        for line in out.splitlines():
            parts = line.split()
            if len(parts) >= 2 and parts[0].isdigit() and parts[1].isdigit():
                lo, hi = int(parts[0]), int(parts[1])
                if 0 < lo <= hi < 65536:
                    ranges.append((lo, hi))
    except Exception as exc:
        print(f"[ports] netsh query failed ({exc}); proceeding with bind probes only")
    return ranges


def _excluded(port: int, ranges: list[tuple[int, int]]) -> bool:
    return any(lo <= port <= hi for lo, hi in ranges)


def _bindable(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False


def pick_port(preferred: int, fallback_candidates: list[int] | None = None) -> int:
    """Return a usable port: preferred if free and not reserved, else first candidate."""
    ranges = _excluded_ranges()
    if preferred > 0 and not _excluded(preferred, ranges) and _bindable(preferred):
        return preferred
    for port in (fallback_candidates or []):
        if not _excluded(port, ranges) and _bindable(port):
            return port
    # last resort: let the OS choose, then reuse that number
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]
