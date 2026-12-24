"""System + GPU performance metrics for the topbar strip.

Lightweight polling snapshot: CPU% via GetSystemTimes delta, RAM via
GlobalMemoryStatusEx, GPU via nvidia-smi query (throttled to 2s).
"""
from __future__ import annotations

import ctypes
import shutil
import subprocess
import threading
import time

_lock = threading.Lock()
_last_ts = 0.0
_data = {"cpu_percent": 0, "ram_total_mb": 0, "ram_used_mb": 0, "ram_percent": 0,
         "vram_used_mb": 0, "vram_total_mb": 0, "vram_percent": 0,
         "vram_util": 0, "gpu_temp": 0, "gpu_name": ""}
_cpu_last = {"idle": 0, "busy": 0}


class _MS(ctypes.Structure):
    _fields_ = [("dwLength", ctypes.c_uint32), ("dwMemoryLoad", ctypes.c_uint32),
                ("ullTotalPhys", ctypes.c_size_t), ("ullAvailPhys", ctypes.c_size_t),
                ("ullTotalPageFile", ctypes.c_size_t), ("ullAvailPageFile", ctypes.c_size_t),
                ("ullTotalVirtual", ctypes.c_size_t), ("ullAvailVirtual", ctypes.c_size_t),
                ("ullAvailExtendedVirtual", ctypes.c_size_t)]


def _ram():
    m = _MS()
    m.dwLength = ctypes.sizeof(_MS)
    if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m)):
        return m.ullTotalPhys, m.ullAvailPhys, m.dwMemoryLoad
    return 0, 0, 0


def _cpu_ticks():
    idle, kernel, user = (ctypes.c_uint32(), ctypes.c_uint32(), ctypes.c_uint32())

    class FT(ctypes.Structure):
        _fields_ = [("dwLowDateTime", ctypes.c_uint32), ("dwHighDateTime", ctypes.c_uint32)]

    fi, fk, fu = FT(), FT(), FT()
    if not ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(fi), ctypes.byref(fk), ctypes.byref(fu)):
        return None
    u64 = lambda f: (f.dwHighDateTime << 32) | f.dwLowDateTime
    return u64(fi), u64(fk) + u64(fu)


def _nvidia():
    exe = shutil.which("nvidia-smi") or r"C:\Windows\System32\nvidia-smi.exe"
    try:
        out = subprocess.run(
            [exe, "--query-gpu=memory.used,memory.total,utilization.gpu,temperature.gpu,name",
             "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=6, creationflags=0x08000000)
        parts = out.stdout.strip().splitlines()[0].split(", ")
        f = [float(x) for x in parts[:4]]
        return {"vram_used_mb": int(f[0]), "vram_total_mb": int(f[1]),
                "vram_util": int(f[2]), "gpu_temp": int(round(f[3])),
                "gpu_name": parts[4].strip() if len(parts) > 4 else ""}
    except Exception:
        return {}


def ram_available_mb() -> int:
    _, avail, _ = _ram()
    return int(avail // (1024 * 1024))


def snapshot(force: bool = False) -> dict:
    global _last_ts
    with _lock:
        now = time.time()
        if not force and now - _last_ts < 2.0:
            return dict(_data)
        _last_ts = now

    total, avail, loadpct = _ram()
    _data["ram_total_mb"] = int(total // (1024 * 1024))
    _data["ram_used_mb"] = int((total - avail) // (1024 * 1024))
    _data["ram_percent"] = int(loadpct)

    c = _cpu_ticks()
    if c:
        idle, busy = c
        di = idle - _cpu_last["idle"]
        db = busy - _cpu_last["busy"]
        if db > 0:
            _data["cpu_percent"] = max(0, min(100, round(100 * (1 - di / db))))
        _cpu_last["idle"], _cpu_last["busy"] = idle, busy

    nv = _nvidia()
    if nv:
        # transient nvidia-smi failures keep last-good GPU values
        _data.update(nv)

    return dict(_data)
