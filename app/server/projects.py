"""Project storage: one folder per project.

Layout (new projects):
    projects/<pid>/
    ├─ project.json     全部参数/设置/片段序列
    ├─ refs/            上传的参考素材（图片/视频/音频）
    ├─ inbox/           上传的外部视频（参与裁剪/合并的素材片段）
    ├─ anchors/         每次接力渲染生成的 22 帧尾锚片（派生文件）
    ├─ videos/          本项目生成的视频
    └─ merged/          合并输出的成片

Legacy flat layout (projects/<pid>.json) is still readable and is migrated
into the folder layout the first time it is updated.
"""
from __future__ import annotations

import json
import shutil
import time
import uuid
from pathlib import Path

from . import config

REG = config.PROJECTS_DIR  # projects/

_SUBDIRS = ("refs", "inbox", "anchors", "videos", "merged")


def _folder(pid: str) -> Path:
    return REG / pid


def _doc(pid: str) -> Path:
    return _folder(pid) / "project.json"


def _legacy(pid: str) -> Path:
    return REG / f"{pid}.json"


def _safe(pid: str) -> bool:
    return bool(pid) and all(c.isalnum() or c in "_-" for c in pid)


def _read(pid: str) -> dict | None:
    for f in (_doc(pid), _legacy(pid)):
        if f.exists():
            try:
                return json.loads(f.read_text("utf-8"))
            except Exception:
                return None
    return None


def asset_dir(pid: str, kind: str) -> Path:
    """Return (and create) a project asset dir: refs|inbox|anchors|videos|merged."""
    d = _folder(pid) / kind
    d.mkdir(parents=True, exist_ok=True)
    return d


def create(name: str, data: dict | None = None) -> dict:
    pid = f"proj_{int(time.time())}_{uuid.uuid4().hex[:6]}"
    folder = _folder(pid)
    for sub in _SUBDIRS:
        (folder / sub).mkdir(parents=True, exist_ok=True)
    doc = {"id": pid, "name": name or "未命名项目",
           "kind": "video_project",   # video_project | storyboard
           "mode": "chain",
           "segments": [], "settings": {}, "clips": [],
           "created_at": time.time(), "updated_at": time.time()}
    if data:
        doc.update({k: v for k, v in data.items()
                    if k in ("kind", "mode", "segments", "settings", "clips")})
    _doc(pid).write_text(json.dumps(doc, indent=2, ensure_ascii=False), "utf-8")
    return doc


def list_all() -> list[dict]:
    out = []
    seen = set()
    candidates = []
    for d in sorted(REG.iterdir() if REG.is_dir() else [], key=lambda x: x.stat().st_mtime, reverse=True):
        if d.is_dir() and (_doc(d.name) or Path("")).exists():
            candidates.append(_doc(d.name))
        elif d.is_file() and d.suffix == ".json":
            candidates.append(d)
    for f in candidates:
        try:
            doc = json.loads(f.read_text("utf-8"))
            if doc.get("id"):
                seen.add(doc["id"])
                out.append(doc)
        except Exception:
            continue
    # dedupe (folder doc wins over legacy)
    uniq = {}
    for doc in out:
        uniq.setdefault(doc["id"], doc)
    return list(uniq.values())


def get(pid: str) -> dict | None:
    if not _safe(pid):
        return None
    return _read(pid)


def update(pid: str, patch: dict) -> dict | None:
    doc = get(pid)
    if not doc:
        return None
    for k in ("name", "kind", "mode", "segments", "settings", "clips"):
        if k in patch:
            doc[k] = patch[k]
    doc["updated_at"] = time.time()
    # migrate legacy flat file into folder layout on first update
    folder = _folder(pid)
    for sub in _SUBDIRS:
        (folder / sub).mkdir(parents=True, exist_ok=True)
    _doc(pid).write_text(json.dumps(doc, indent=2, ensure_ascii=False), "utf-8")
    legacy = _legacy(pid)
    if legacy.exists() and legacy != _doc(pid):
        legacy.unlink()
    return doc


def delete(pid: str) -> bool:
    if not _safe(pid):
        return False
    removed = False
    folder = _folder(pid)
    if folder.is_dir():
        shutil.rmtree(folder, ignore_errors=True)
        removed = True
    legacy = _legacy(pid)
    if legacy.exists():
        legacy.unlink()
        removed = True
    return removed
