"""Human-readable, collision-free output names for video/image jobs.

Default naming is ``<prefix><YYYY-MM-DD>-<daily sequence>`` (for example
H3CSVideo2026-12-25-01.mp4 and H3CSImage2026-12-25-01.png).  The prefix is
user-configurable; the date and daily sequence are deliberately automatic so
queued jobs can never overwrite an earlier output.

The allocated counter is persisted under outputs/ and is reserved at queue
creation time (not when rendering finishes), so failures may leave a gap but
cannot cause duplicates or overwrites.
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
from pathlib import Path

from . import config

DEFAULTS = {
    "enabled": True,
    "video_prefix": "H3CSVideo",
    "image_prefix": "H3CSImage",
}
MAX_PREFIX = 40
_STATE_PATH = config.OUTPUTS / "output_naming_state.json"
_lock = threading.RLock()
_ws_re = re.compile(r"\s+")
_bad_re = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def _clean_prefix(value, fallback: str) -> str:
    text = _ws_re.sub(" ", str(value if value is not None else "")).strip()
    text = _bad_re.sub("", text)
    text = text.strip(" .")[:MAX_PREFIX].strip(" .")
    return text or fallback


def _truthy(value) -> bool:
    if isinstance(value, str):
        return value.strip().lower() not in ("0", "false", "off", "no", "")
    return bool(value)


def _normalize(raw: dict | None) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    return {
        "enabled": _truthy(raw.get("enabled", DEFAULTS["enabled"])),
        "video_prefix": _clean_prefix(raw.get("video_prefix"), DEFAULTS["video_prefix"]),
        "image_prefix": _clean_prefix(raw.get("image_prefix"), DEFAULTS["image_prefix"]),
    }


def get_settings() -> dict:
    return _normalize(config.load_config().get("output_naming"))


def update_settings(patch: dict) -> dict:
    """Validate/normalize the queue-panel naming fields and persist them."""
    if not isinstance(patch, dict):
        raise ValueError("output naming patch must be an object")
    current = get_settings()
    if "enabled" in patch:
        current["enabled"] = _truthy(patch["enabled"])
    if "video_prefix" in patch:
        current["video_prefix"] = _clean_prefix(patch["video_prefix"], DEFAULTS["video_prefix"])
    if "image_prefix" in patch:
        current["image_prefix"] = _clean_prefix(patch["image_prefix"], DEFAULTS["image_prefix"])
    cleaned = _normalize(current)
    config.update_config({"output_naming": cleaned})
    return describe()


def _today() -> str:
    return time.strftime("%Y-%m-%d", time.localtime())


def _load_state() -> dict:
    try:
        data = json.loads(_STATE_PATH.read_text("utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_state(counters: dict) -> None:
    _STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = _STATE_PATH.with_name(_STATE_PATH.name + f".{os.getpid()}.{threading.get_ident()}.tmp")
    tmp.write_text(json.dumps({"version": 1, "counters": counters}, ensure_ascii=False, indent=2), "utf-8")
    os.replace(tmp, _STATE_PATH)


def _counters() -> dict:
    raw = _load_state().get("counters")
    return {str(k): int(v) for k, v in raw.items()} if isinstance(raw, dict) else {}


def allocate(jtype: str, out_dir: str | os.PathLike) -> Path | None:
    """Reserve the next readable output path, or None when naming is disabled.

    Every mp4-producing job (render / merge / upscale) shares the video prefix
    and daily sequence; image jobs use the image prefix and their own sequence.
    The chain container itself has no output file and is not numbered.
    """
    if jtype in ("chain", "preview"):
        return None
    settings = get_settings()
    if not settings["enabled"]:
        return None
    image = jtype == "image"
    prefix = settings["image_prefix"] if image else settings["video_prefix"]
    ext = ".png" if image else ".mp4"
    date = _today()
    key = f"{prefix}|{date}"
    directory = Path(out_dir)
    with _lock:
        counters = _counters()
        seq = counters.get(key, 0)
        while True:
            seq += 1
            target = directory / f"{prefix}{date}-{seq:02d}{ext}"
            if not target.exists():
                break
        counters[key] = seq
        _save_state(counters)
        return target


def describe() -> dict:
    """Settings plus examples of the next two outputs for the queue panel."""
    settings = get_settings()
    date = _today()
    with _lock:
        counters = _counters()
        def next_name(prefix: str, ext: str) -> tuple[int, str]:
            seq = max(0, counters.get(f"{prefix}|{date}", 0)) + 1
            return seq, f"{prefix}{date}-{seq:02d}{ext}"
        vs, vname = next_name(settings["video_prefix"], ".mp4")
        iseq, iname = next_name(settings["image_prefix"], ".png")
    return {
        **settings,
        "date": date,
        "next": {"video": f"{vs:02d}", "image": f"{iseq:02d}"},
        "examples": {"video": vname, "image": iname},
    }
