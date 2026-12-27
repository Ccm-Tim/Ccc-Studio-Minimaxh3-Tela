#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Ccc Studio updater (Windows-first, standard library only).

Double-click ``检查更新.bat`` in the project root. The updater checks the
latest GitHub Release for this project, asks for confirmation, downloads the
release source archive for the program body, and (when the Release publishes
an ``engine_release.json`` asset) downloads and verifies the Tela engine
package as well.

It never writes to models/, projects/, outputs/, config.json, 提示词库/,
runtime/ or tools/ffmpeg/. Those protected trees are fingerprinted before and
after every update; any unexpected change fails the update and restores the
program backup. engine/ is only replaced when a verified engine package is
published in the same Release, with a full on-disk backup and automatic
rollback (including recovery after an interrupted install).
"""
from __future__ import annotations

import argparse
import ctypes
import hashlib
import http.client
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path, PurePosixPath

REPO = "Ccm-Tim/Ccc-Studio-Minimaxh3-Tela"
LATEST_URL = f"https://api.github.com/repos/{REPO}/releases/latest"
REPO_URL = f"https://github.com/{REPO}"
USER_AGENT = "Ccc-Studio-Updater/0.2"
APP_TITLE = "Ccc Studio 检查更新"

# Program body only. These paths are the ONLY paths a program update may replace.
UPDATE_DIRS = ("app", "assets", "scripts", "tools/updater", "旧启动器（备用）")
UPDATE_FILES = (
    "launcher.pyw", "run_server.py", "README.md", "使用说明.txt",
    "CHANGELOG.md", "NOTICE.md", "config.example.json", "VERSION",
    "检查更新.bat", "check_update.bat",
)
# These are fingerprinted before/after updates and must not change.
PROTECTED = ("models", "projects", "outputs", "config.json", "提示词库",
             "runtime", "engine", "tools/ffmpeg")

# Engine update conventions (see tools/updater/README.md).
ENGINE_MANIFEST_ASSET = "engine_release.json"
ENGINE_STATE_FILE = "engine.json"
ENGINE_STAGING_PREFIX = ".ccai_engine_staging-"
ENGINE_BACKUP_PREFIX = "engine.ccai-backup-"
ENGINE_UPDATE_MARKER = ".ccai_engine_update.json"


class UpdateError(Exception):
    pass


def version_tuple(text: str) -> tuple[int, int, int] | None:
    m = re.fullmatch(r"[vV]?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?", str(text or "").strip())
    return tuple(int(x) for x in m.groups()) if m else None


def read_local_version(root: Path) -> str:
    try:
        return (root / "VERSION").read_text("utf-8").strip()
    except OSError:
        return "0.0.0"


def _get_json(url: str):
    req = urllib.request.Request(url, headers={
        "User-Agent": USER_AGENT,
        "Accept": "application/vnd.github+json",
    })
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            payload = r.read().decode("utf-8")
        try:
            return json.loads(payload)
        except ValueError as e:
            raise UpdateError("GitHub 返回的内容不是有效的 JSON。") from e
    except urllib.error.HTTPError as e:
        msg = ""
        try:
            msg = json.loads(e.read().decode("utf-8")).get("message", "")
        except Exception:
            pass
        if e.code == 404:
            raise UpdateError("GitHub 上还没有公开的 Release（或仓库/网络不可访问）。") from e
        if e.code in (403, 429):
            raise UpdateError(f"GitHub API 暂时限制请求（HTTP {e.code}）。请稍后再试。{msg}") from e
        raise UpdateError(f"GitHub 返回 HTTP {e.code}。{msg}") from e
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise UpdateError(f"无法连接 GitHub：{e}") from e


def latest_release() -> dict:
    rel = _get_json(LATEST_URL)
    if not isinstance(rel, dict):
        raise UpdateError("GitHub 返回的 Release 信息格式不正确。")
    if rel.get("draft"):
        raise UpdateError("GitHub 返回的是草稿 Release，无法用于更新。")
    tag = str(rel.get("tag_name") or "")
    if version_tuple(tag) is None:
        raise UpdateError(f"Release 标签格式无法识别：{tag!r}")
    if not rel.get("zipball_url"):
        raise UpdateError("Release 没有可下载的源码包。")
    return rel


def download(url: str, dest: Path, label: str = "更新包", attempts: int = 3) -> int:
    """Download with a small number of retries; resumes via HTTP Range when possible."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    last_error: Exception | None = None
    for attempt in range(1, attempts + 1):
        existing = dest.stat().st_size if dest.is_file() else 0
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
        if existing > 0:
            req.add_header("Range", f"bytes={existing}-")
        try:
            with urllib.request.urlopen(req, timeout=90) as r:
                status = getattr(r, "status", None) or r.getcode()
                clen = int(r.headers.get("Content-Length") or 0)
                if existing > 0 and status == 206:
                    mode = "ab"
                    total = existing
                    expected = existing + clen if clen else 0
                else:
                    mode = "wb"
                    total = 0
                    expected = clen if clen else 0
                last_print = -1
                with open(dest, mode) as f:
                    while True:
                        chunk = r.read(1024 * 256)
                        if not chunk:
                            break
                        f.write(chunk)
                        total += len(chunk)
                        step = total // (1024 * 1024)
                        if step != last_print:
                            last_print = step
                            if expected:
                                pct = total * 100 // expected
                                print(f"[更新] 正在下载{label} {total / 1048576:.1f} MB / {expected / 1048576:.1f} MB ({pct}%)", flush=True)
                            else:
                                print(f"[更新] 正在下载{label} {total / 1048576:.1f} MB", flush=True)
            final = dest.stat().st_size if dest.is_file() else 0
            if expected and final < expected:
                raise OSError(f"下载中断，已收到 {final} / {expected} 字节")
            if final < 100:
                raise UpdateError("下载到的更新包为空。")
            return final
        except UpdateError:
            raise
        except urllib.error.HTTPError as e:
            last_error = e
            if e.code == 416 and existing > 0:
                try:
                    dest.unlink()
                except OSError:
                    pass
            if attempt >= attempts or e.code < 500:
                raise UpdateError(f"下载{label}失败：HTTP {e.code}") from e
            print(f"[更新] 下载{label}遇到 HTTP {e.code}，正在重试（{attempt + 1}/{attempts}）…", flush=True)
            time.sleep(min(4.0, 1.0 * attempt))
        except (urllib.error.URLError, http.client.HTTPException, TimeoutError, OSError, ValueError) as e:
            last_error = e
            if attempt >= attempts:
                raise UpdateError(f"下载{label}失败：{e}") from e
            partial = dest.stat().st_size if dest.is_file() else 0
            print(f"[更新] 下载{label}中断（{e}），{partial / 1048576:.1f} MB 已保留，正在重试（{attempt + 1}/{attempts}）…", flush=True)
            time.sleep(min(4.0, 1.0 * attempt))
    raise UpdateError(f"下载{label}失败：{last_error}")


def _safe_extract(zf: zipfile.ZipFile, dest: Path) -> None:
    dest_resolved = dest.resolve()
    for info in zf.infolist():
        raw = info.filename.replace("\\", "/")
        if not raw or raw.startswith("/") or re.match(r"^[A-Za-z]:", raw):
            raise UpdateError("更新包含有非法绝对路径，已中止。")
        parts = PurePosixPath(raw).parts
        if not parts or any(p in ("", ".", "..") for p in parts):
            raise UpdateError("更新包含有非法相对路径，已中止。")
        out = (dest / raw).resolve()
        if out != dest_resolved and dest_resolved not in out.parents:
            raise UpdateError("更新包试图写到目标目录之外，已中止。")
        if info.is_dir():
            out.mkdir(parents=True, exist_ok=True)
            continue
        # Reject symlinks (zipfile stores Unix mode in external_attr).
        if (info.external_attr >> 16) & 0o170000 == 0o120000:
            raise UpdateError("更新包含有符号链接，已中止。")
        out.parent.mkdir(parents=True, exist_ok=True)
        with zf.open(info, "r") as src, open(out, "wb") as dst:
            shutil.copyfileobj(src, dst, length=1024 * 1024)


def unpack_source_archive(zip_path: Path, work: Path) -> Path:
    extracted = work / "extracted"
    extracted.mkdir()
    try:
        with zipfile.ZipFile(zip_path, "r") as zf:
            _safe_extract(zf, extracted)
    except UpdateError:
        raise
    except (zipfile.BadZipFile, RuntimeError, OSError) as e:
        raise UpdateError(f"更新包损坏或不完整：{e}") from e
    for version_file in extracted.rglob("VERSION"):
        pkg = version_file.parent
        if (pkg / "app" / "server" / "main.py").is_file() and (pkg / "tools" / "updater" / "update.py").is_file():
            return pkg
    raise UpdateError("更新包里找不到程序根目录（VERSION + app + updater）。")


# ---------------------------------------------------------------------------
# Engine release manifest / asset verification
# ---------------------------------------------------------------------------

def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _is_hex64(value) -> bool:
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value.lower()) is not None


def _manifest_rel_ok(rel) -> bool:
    if not isinstance(rel, str) or not rel or rel != rel.replace("\\", "/"):
        return False
    if rel.startswith("/") or re.match(r"^[A-Za-z]:", rel):
        return False
    parts = PurePosixPath(rel).parts
    return bool(parts) and all(p not in ("", ".", "..") for p in parts)


def validate_engine_manifest(data) -> dict:
    if not isinstance(data, dict):
        raise UpdateError("引擎更新清单格式不正确。")
    if data.get("schema") != 1:
        raise UpdateError(f"不支持的引擎更新清单版本：{data.get('schema')!r}")
    engine_version = str(data.get("engine_version") or "").strip()
    if not re.fullmatch(r"[0-9][0-9A-Za-z.+_-]{0,63}", engine_version):
        raise UpdateError(f"引擎版本号格式不正确：{engine_version!r}")
    build_id = str(data.get("build_id") or "").strip()
    if not build_id or len(build_id) > 160:
        raise UpdateError("引擎更新清单缺少有效的 build_id。")
    asset = str(data.get("asset") or "")
    if (not asset or "/" in asset or "\\" in asset or asset in (".", "..")
            or not asset.lower().endswith(".zip")):
        raise UpdateError(f"引擎更新包文件名不安全或不正确：{asset!r}")
    sha = str(data.get("sha256") or "").lower()
    if not _is_hex64(sha):
        raise UpdateError("引擎更新包的 SHA256 格式不正确。")
    size = data.get("size")
    if not isinstance(size, int) or isinstance(size, bool) or size <= 0:
        raise UpdateError("引擎更新包大小不正确。")
    raw_files = data.get("files")
    if not isinstance(raw_files, dict) or not raw_files:
        raise UpdateError("引擎更新清单缺少文件列表。")
    files: dict[str, dict[str, int | str]] = {}
    for rel, meta in raw_files.items():
        if not _manifest_rel_ok(rel) or rel == ENGINE_STATE_FILE:
            raise UpdateError(f"引擎清单包含非法文件路径：{rel!r}")
        if not isinstance(meta, dict):
            raise UpdateError(f"引擎清单文件项格式不正确：{rel}")
        fsize = meta.get("size")
        fsha = str(meta.get("sha256") or "").lower()
        if not isinstance(fsize, int) or isinstance(fsize, bool) or fsize < 0:
            raise UpdateError(f"引擎清单文件大小不正确：{rel}")
        if not _is_hex64(fsha):
            raise UpdateError(f"引擎清单文件 SHA256 格式不正确：{rel}")
        files[rel] = {"size": fsize, "sha256": fsha}
    if "bin/tela.exe" not in files:
        raise UpdateError("引擎更新包缺少 bin/tela.exe。")
    return {"schema": 1, "engine_version": engine_version, "build_id": build_id,
            "asset": asset, "sha256": sha, "size": size, "files": files}


def _release_asset(rel: dict, name: str):
    for a in rel.get("assets") or []:
        if isinstance(a, dict) and a.get("name") == name:
            return a
    return None


def fetch_engine_manifest(rel: dict):
    """Return the validated engine manifest published with this release, or None."""
    asset = _release_asset(rel, ENGINE_MANIFEST_ASSET)
    if asset is None:
        return None
    url = str(asset.get("browser_download_url") or asset.get("url") or "")
    if not url:
        raise UpdateError("Release 的引擎更新清单缺少下载地址。")
    try:
        data = _get_json(url)
    except UpdateError as e:
        raise UpdateError(f"无法读取引擎更新清单：{e}") from e
    return validate_engine_manifest(data)


def _get_engine_asset(rel: dict, manifest: dict) -> dict:
    asset = _release_asset(rel, manifest["asset"])
    if asset is None:
        raise UpdateError(f"Release 缺少引擎更新包：{manifest['asset']}")
    url = str(asset.get("browser_download_url") or "")
    if not url:
        raise UpdateError("Release 的引擎更新包缺少下载地址。")
    digest = str(asset.get("digest") or "").lower()
    if digest and digest != "sha256:" + manifest["sha256"]:
        raise UpdateError("GitHub Release 的引擎资产摘要与引擎更新清单不一致，已中止。")
    asize = asset.get("size")
    if isinstance(asize, int) and not isinstance(asize, bool) and asize != manifest["size"]:
        raise UpdateError("GitHub Release 的引擎资产大小与引擎更新清单不一致，已中止。")
    return asset


def read_local_engine_state(root: Path):
    p = root / "engine" / ENGINE_STATE_FILE
    if not p.is_file():
        return None
    try:
        data = json.loads(p.read_text("utf-8"))
    except (OSError, ValueError):
        return None
    try:
        return validate_engine_manifest(data)
    except UpdateError:
        return None


def engine_is_current(root: Path, manifest: dict) -> bool:
    local = read_local_engine_state(root)
    if not local:
        return False
    for key in ("schema", "engine_version", "build_id", "asset", "sha256"):
        if local.get(key) != manifest.get(key):
            return False
    if local.get("files") != manifest.get("files"):
        return False
    for rel, meta in manifest["files"].items():
        p = root / "engine" / rel
        try:
            if not p.is_file() or p.stat().st_size != meta["size"]:
                return False
        except OSError:
            return False
    return True


def _engine_executable_version(exe: Path):
    """Run the staged tela.exe --version. Returns (version_or_None, detail)."""
    try:
        r = subprocess.run(
            [str(exe), "--version"], cwd=str(exe.parent),
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
        )
    except (OSError, subprocess.TimeoutExpired) as e:
        return None, str(e)
    out = ((r.stdout or "") + "\n" + (r.stderr or "")).strip()
    m = re.search(r"sfumato\s+tela\s+([0-9][0-9A-Za-z.+_-]*)", out)
    if r.returncode != 0 or not m:
        return None, (out[:300] or f"exit code {r.returncode}")
    return m.group(1), ""


def local_engine_label(root: Path) -> str:
    state = read_local_engine_state(root)
    if state:
        return f"v{state['engine_version']}（构建 {state['build_id']}）"
    exe = root / "engine" / "bin" / "tela.exe"
    if exe.is_file():
        ver, _ = _engine_executable_version(exe)
        if ver:
            return f"v{ver}（旧版，无更新器清单）"
    return "未安装或无法识别"


def _verify_engine_dir(engine_dir: Path, manifest: dict) -> None:
    if not engine_dir.is_dir():
        raise UpdateError("引擎目录不存在。")
    expected = manifest["files"]
    found: set[str] = set()
    for cur, dirs, files in os.walk(engine_dir, followlinks=False):
        for d in list(dirs):
            if (Path(cur) / d).is_symlink():
                raise UpdateError("引擎目录包含符号链接，已中止。")
        for fn in files:
            p = Path(cur) / fn
            rel = p.relative_to(engine_dir).as_posix()
            if rel == ENGINE_STATE_FILE:
                continue
            if p.is_symlink():
                raise UpdateError("引擎目录包含符号链接，已中止。")
            found.add(rel)
            meta = expected.get(rel)
            if meta is None:
                raise UpdateError(f"引擎更新包包含清单外文件：{rel}")
            try:
                if p.stat().st_size != meta["size"]:
                    raise UpdateError(f"引擎文件大小不符：{rel}")
                if _sha256_file(p) != meta["sha256"]:
                    raise UpdateError(f"引擎文件校验失败：{rel}")
            except OSError as e:
                raise UpdateError(f"无法读取引擎文件：{rel}（{e}）") from e
    missing = sorted(set(expected) - found)
    if missing:
        shown = "、".join(missing[:5]) + ("…" if len(missing) > 5 else "")
        raise UpdateError(f"引擎更新包缺少文件：{shown}")


def write_engine_state(engine_dir: Path, manifest: dict) -> None:
    (engine_dir / ENGINE_STATE_FILE).write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def extract_engine_package(zip_path: Path, staging_dir: Path, manifest: dict) -> Path:
    """Safely extract an engine zip (``engine/...``) and fully verify it."""
    staging_dir.mkdir(parents=False, exist_ok=False)
    try:
        with zipfile.ZipFile(zip_path, "r") as zf:
            _safe_extract(zf, staging_dir)
    except UpdateError:
        raise
    except (zipfile.BadZipFile, RuntimeError, OSError) as e:
        raise UpdateError(f"引擎更新包损坏或不完整：{e}") from e
    entries = list(staging_dir.iterdir())
    engine_new = staging_dir / "engine"
    if len(entries) != 1 or not engine_new.is_dir():
        raise UpdateError("引擎更新包目录结构不正确（应只包含 engine/ 目录）。")
    _verify_engine_dir(engine_new, manifest)
    write_engine_state(engine_new, manifest)
    return engine_new


def _download_engine_asset(rel: dict, manifest: dict, work_dir: Path) -> Path:
    asset = _get_engine_asset(rel, manifest)
    dest = work_dir / manifest["asset"]
    print(f"[更新] 发布在 Release 中的引擎更新包：{manifest['asset']}（{manifest['size'] / 1048576:.1f} MB）", flush=True)
    got = download(str(asset["browser_download_url"]), dest, label="引擎更新包")
    if got != manifest["size"]:
        raise UpdateError(f"引擎更新包大小与清单不一致（下载 {got} 字节，清单 {manifest['size']} 字节），已中止。")
    print("[更新] 正在校验引擎更新包 SHA256…", flush=True)
    if _sha256_file(dest) != manifest["sha256"]:
        raise UpdateError("引擎更新包 SHA256 校验失败，已中止；本次没有修改任何文件。")
    print("[更新] 引擎更新包 SHA256 校验通过。", flush=True)
    return dest


# ---------------------------------------------------------------------------
# Filesystem helpers / interrupt recovery
# ---------------------------------------------------------------------------

def _write_json_file(path: Path, data) -> None:
    tmp = path.with_name(path.name + ".ccai-tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def _simple_name(name) -> bool:
    return (isinstance(name, str) and bool(name) and name not in (".", "..")
            and "/" not in name and "\\" not in name)


def _unique_path(parent: Path, base: str) -> Path:
    p = parent / base
    n = 1
    while p.exists():
        p = parent / f"{base}-{n}"
        n += 1
    return p


def _rmtree(path: Path) -> None:
    def _onerror(func, p, exc_info):
        try:
            os.chmod(p, stat.S_IWRITE | stat.S_IREAD)
            func(p)
        except OSError:
            pass
    shutil.rmtree(path, onerror=_onerror)
    if path.exists():
        raise OSError(f"无法删除目录：{path}")


def _require_free_space(path: Path, needed: int, what: str) -> None:
    try:
        free = shutil.disk_usage(path).free
    except OSError:
        return
    if free < needed:
        raise UpdateError(
            f"{what}磁盘空间不足：需要约 {needed / 1048576:.0f} MB，可用约 {free / 1048576:.0f} MB。"
            "请清理后重试；本次没有修改任何文件。")


def _find_running_engine() -> list[int]:
    """Return PIDs of tela.exe processes (Windows). Empty list if undetectable."""
    if os.name != "nt":
        return []
    try:
        r = subprocess.run(
            ["tasklist", "/FI", "IMAGENAME eq tela.exe", "/FO", "CSV", "/NH"],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=15,
        )
    except (OSError, subprocess.TimeoutExpired):
        return []
    pids: list[int] = []
    for line in (r.stdout or "").splitlines():
        m = re.match(r'\s*"tela\.exe"\s*,\s*"(\d+)"', line, re.I)
        if m:
            pids.append(int(m.group(1)))
    return pids


def recover_interrupted_engine_update(root: Path):
    """Restore the old engine if a previous engine swap was interrupted. Returns a message."""
    marker_path = root / ENGINE_UPDATE_MARKER
    if not marker_path.is_file():
        return None
    try:
        marker = json.loads(marker_path.read_text("utf-8"))
    except (OSError, ValueError) as e:
        raise UpdateError(f"引擎更新中断标记损坏，无法自动恢复：{e}") from e
    if not isinstance(marker, dict) or marker.get("schema") != 1:
        raise UpdateError("引擎更新中断标记格式不正确，无法自动恢复。")
    status = marker.get("status")
    engine_dir = root / "engine"
    backup_name = marker.get("backup")
    staging_name = marker.get("staging")
    had_engine = bool(marker.get("had_engine"))
    backup = None
    staging = None
    if backup_name is not None:
        if not _simple_name(backup_name) or not str(backup_name).startswith(ENGINE_BACKUP_PREFIX):
            raise UpdateError("引擎更新中断标记里的备份路径不合法。")
        backup = root / str(backup_name)
    if staging_name is not None:
        if not _simple_name(staging_name) or not str(staging_name).startswith(ENGINE_STAGING_PREFIX):
            raise UpdateError("引擎更新中断标记里的暂存路径不合法。")
        staging = root / str(staging_name)
    msg = ""
    try:
        if status == "swapping":
            if backup is not None and backup.is_dir():
                if engine_dir.exists():
                    _rmtree(engine_dir)
                os.replace(backup, engine_dir)
                msg = f"检测到上次引擎更新中断，已自动恢复旧引擎备份（{backup.name}）。"
            elif had_engine:
                raise UpdateError(
                    f"上次引擎更新中断，但找不到旧引擎备份 {backup_name!r}；"
                    f"请手动检查 {engine_dir}，或重新下载完整包。")
            else:
                if engine_dir.exists():
                    _rmtree(engine_dir)
                msg = "检测到上次引擎安装中断，已清理未完成的引擎目录；请重新检查更新。"
            marker["status"] = "done"
            _write_json_file(marker_path, marker)
        elif status == "done":
            msg = "检测到上次引擎更新留下的清理标记，已清理。"
        else:
            raise UpdateError(f"无法识别上次引擎更新标记状态：{status!r}")
        if staging is not None and staging.exists():
            _rmtree(staging)
        marker_path.unlink()
    except UpdateError:
        raise
    except OSError as e:
        raise UpdateError(f"自动恢复上次引擎更新失败：{e}") from e
    return msg or None


# ---------------------------------------------------------------------------
# Program update (original allowlist behaviour)
# ---------------------------------------------------------------------------

def _is_allowed(rel: str) -> bool:
    if rel in UPDATE_FILES:
        return True
    return any(rel.startswith(d.rstrip("/") + "/") for d in UPDATE_DIRS)


def _allowed_files(root: Path):
    for d in UPDATE_DIRS:
        base = root / d
        if base.is_dir():
            for f in sorted(base.rglob("*")):
                if f.is_file():
                    yield f.relative_to(root).as_posix()
    for rel in UPDATE_FILES:
        if (root / rel).is_file():
            yield rel


def _snapshot_protected(root: Path, exclude=()) -> dict[str, tuple[int, int]]:
    state: dict[str, tuple[int, int]] = {}
    for name in PROTECTED:
        if name in exclude:
            continue
        p = root / name
        if not p.exists():
            continue
        if p.is_file():
            st = p.stat()
            state[name] = (st.st_size, st.st_mtime_ns)
            continue
        if p.is_dir():
            for cur, dirs, files in os.walk(p, followlinks=False):
                dirs.sort(); files.sort()
                for fn in files:
                    f = Path(cur) / fn
                    try:
                        st = f.stat()
                        state[f.relative_to(root).as_posix()] = (st.st_size, st.st_mtime_ns)
                    except OSError:
                        pass
    return state


def _backup_allowlist(root: Path, backup_path: Path) -> int:
    backup_path.parent.mkdir(parents=True, exist_ok=True)
    n = 0
    with zipfile.ZipFile(backup_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for rel in _allowed_files(root):
            try:
                zf.write(root / rel, rel)
                n += 1
            except OSError:
                pass
    return n


def _restore_backup(root: Path, backup_path: Path) -> None:
    """Restore all pre-update program files from the backup zip."""
    if not backup_path.is_file():
        return
    wanted = set()
    with zipfile.ZipFile(backup_path, "r") as zf:
        wanted = set(zf.namelist())
    # Remove files that did not exist before the attempted update.
    for rel in list(_allowed_files(root)):
        if rel not in wanted:
            try:
                target = root / rel
                try:
                    os.chmod(target, stat.S_IWRITE | stat.S_IREAD)
                except OSError:
                    pass
                target.unlink()
            except OSError:
                pass
    with zipfile.ZipFile(backup_path, "r") as zf:
        for info in zf.infolist():
            target = root / info.filename
            target.parent.mkdir(parents=True, exist_ok=True)
            if target.exists():
                # Some bundled icons are read-only; clear that bit before rewriting.
                try:
                    os.chmod(target, stat.S_IWRITE | stat.S_IREAD)
                except OSError:
                    pass
            with zf.open(info, "r") as src, open(target, "wb") as dst:
                shutil.copyfileobj(src, dst, length=1024 * 1024)


def _copy_package(pkg: Path, root: Path) -> int:
    # Every expected file must exist in the verified remote package first.
    for d in UPDATE_DIRS:
        if not (pkg / d).is_dir():
            raise UpdateError(f"更新包缺少目录：{d}")
    for rel in UPDATE_FILES:
        if not (pkg / rel).is_file():
            raise UpdateError(f"更新包缺少文件：{rel}")
    n = 0
    for rel in _allowed_files(pkg):
        if not _is_allowed(rel):
            raise UpdateError(f"拒绝写入白名单外路径：{rel}")
        src = pkg / rel
        if src.is_symlink():
            raise UpdateError(f"更新包包含符号链接：{rel}")
        dst = root / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        if dst.exists():
            # Windows os.replace fails when the destination is read-only (the
            # shipped icon assets are). Make the destination writable first.
            try:
                os.chmod(dst, stat.S_IWRITE | stat.S_IREAD)
            except OSError:
                pass
        tmp = dst.with_name(dst.name + ".ccai-new")
        shutil.copyfile(src, tmp)
        os.replace(tmp, dst)
        n += 1
    for d in ("app", "scripts"):
        cache = root / d
        if cache.is_dir():
            for pc in list(cache.rglob("__pycache__")):
                if pc.is_dir():
                    shutil.rmtree(pc, ignore_errors=True)
    return n


def install_update(pkg: Path, root: Path, remote_ver: str) -> dict:
    """Apply verified program package; protected paths are fingerprinted before/after."""
    before = _snapshot_protected(root)
    backups = Path(os.environ.get("LOCALAPPDATA") or tempfile.gettempdir()) / "CccStudioUpdater" / "backups"
    stamp = time.strftime("%Y%m%d-%H%M%S")
    backup = backups / f"pre-v{remote_ver}-{stamp}.zip"
    try:
        backed = _backup_allowlist(root, backup)
        copied = _copy_package(pkg, root)
        after = _snapshot_protected(root)
        if before != after:
            changed = sorted(set(before) ^ set(after) | {k for k in before if k in after and before[k] != after[k]})
            raise UpdateError("受保护目录在更新过程中发生变化：" + ", ".join(changed[:6]))
        if read_local_version(root).strip() != remote_ver:
            raise UpdateError("更新后 VERSION 与目标版本不一致。")
        return {"files": copied, "backup": str(backup), "backed_files": backed,
                "protected_files": len(before)}
    except Exception:
        if backup.is_file():
            try:
                _restore_backup(root, backup)
            except Exception:
                print(f"[更新] 回滚也失败了，请使用备份：{backup}", flush=True)
        raise


# ---------------------------------------------------------------------------
# Engine install (swap whole engine/ with backup + rollback)
# ---------------------------------------------------------------------------

def _rotate_engine_backups(root: Path, keep: Path | None) -> None:
    if keep is None:
        return
    keep_name = keep.name
    for p in root.iterdir():
        if p.name.startswith(ENGINE_BACKUP_PREFIX) and p.is_dir() and p.name != keep_name:
            try:
                _rmtree(p)
            except OSError as e:
                print(f"[更新] 清理旧引擎备份 {p.name} 失败（不影响本次更新）：{e}", flush=True)


def install_engine_package(root: Path, manifest: dict, staged_engine: Path, stamp: str) -> dict:
    engine_dir = root / "engine"
    had_engine = engine_dir.exists()
    if had_engine and not engine_dir.is_dir():
        raise UpdateError("engine 路径不是目录，无法更新。")
    before = _snapshot_protected(root, exclude=("engine",))
    backup = _unique_path(root, ENGINE_BACKUP_PREFIX + stamp) if had_engine else None
    staging_dir = staged_engine.parent
    marker_path = root / ENGINE_UPDATE_MARKER
    marker = {
        "schema": 1, "status": "swapping",
        "backup": backup.name if backup is not None else None,
        "had_engine": had_engine,
        "staging": staging_dir.name,
        "target_version": manifest["engine_version"],
        "target_build_id": manifest["build_id"],
        "started_at": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    try:
        _write_json_file(marker_path, marker)
    except OSError as e:
        raise UpdateError(f"无法创建引擎更新标记（未修改引擎）：{e}") from e
    try:
        if had_engine:
            os.replace(engine_dir, backup)
        os.replace(staged_engine, engine_dir)
        installed = read_local_engine_state(root)
        if installed != manifest:
            raise UpdateError("引擎安装后的清单校验失败。")
        after = _snapshot_protected(root, exclude=("engine",))
        if before != after:
            changed = sorted(set(before) ^ set(after) | {k for k in before if k in after and before[k] != after[k]})
            raise UpdateError("受保护目录在引擎更新过程中发生变化：" + ", ".join(changed[:6]))
    except Exception:
        restored = False
        try:
            if backup is not None and backup.is_dir():
                if engine_dir.exists():
                    _rmtree(engine_dir)
                os.replace(backup, engine_dir)
                restored = True
            elif not had_engine:
                if engine_dir.exists():
                    _rmtree(engine_dir)
                restored = True
            else:
                # Failure happened before the old engine was moved away.
                restored = engine_dir.is_dir()
        except Exception as re:
            print(f"[更新] 引擎回滚失败：{re}；请保留旧引擎备份：{backup}", flush=True)
        if restored:
            print("[更新] 引擎安装失败，旧引擎保持/已恢复。", flush=True)
            try:
                _write_json_file(marker_path, {**marker, "status": "done"})
                marker_path.unlink()
            except OSError:
                pass
        raise
    # Mark the swap resolved before touching backups; a leftover marker is harmless.
    try:
        _write_json_file(marker_path, {**marker, "status": "done"})
        marker_path.unlink()
    except OSError:
        pass
    try:
        _rotate_engine_backups(root, backup)
    except Exception as e:
        print(f"[更新] 清理旧引擎备份时出错（不影响本次更新）：{e}", flush=True)
    return {
        "backup": str(backup) if backup is not None and backup.is_dir() else None,
        "engine_version": manifest["engine_version"],
        "build_id": manifest["build_id"],
    }


# ---------------------------------------------------------------------------
# Running-instance detection / UI
# ---------------------------------------------------------------------------

_DEFAULT_PORTS = (17910, 17911, 17912, 17913, 18080, 18081)


def _ports_from_config(root: Path):
    ports = set(_DEFAULT_PORTS)
    try:
        cfg = json.loads((root / "config.json").read_text("utf-8"))
        p = int(cfg.get("backend_port") or 0)
        if p:
            ports.add(p)
    except Exception:
        pass
    return sorted(ports)


def find_running_server(root: Path):
    for p in _ports_from_config(root):
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{p}/api/status", timeout=0.7) as r:
                st = json.loads(r.read().decode("utf-8"))
            return p, st
        except Exception:
            continue
    return None


def _gui(title: str, text: str, flags: int) -> int:
    if os.name == "nt":
        try:
            return int(ctypes.windll.user32.MessageBoxW(None, text, title, flags))
        except Exception:
            pass
    print(text, flush=True)
    return 1


class UI:
    def __init__(self, no_gui: bool):
        self.no_gui = no_gui

    def info(self, text: str, title: str = APP_TITLE):
        if self.no_gui:
            print(text, flush=True)
        else:
            _gui(title, text, 0x40)

    def error(self, text: str):
        if self.no_gui:
            print("ERROR: " + text, flush=True)
        else:
            _gui(APP_TITLE, text, 0x10)

    def confirm(self, text: str) -> bool:
        if self.no_gui:
            print(text, flush=True)
            return True  # --yes is required in no-GUI mode before we get here
        return _gui(APP_TITLE, text, 0x24) == 6  # MB_YESNO|MB_ICONQUESTION, IDYES


def _running_server_error(ui: UI, port: int, st: dict) -> int:
    q = st.get("queue") or {}
    if q.get("running") or q.get("queued"):
        ui.error(
            f"检测到 Ccc Studio 有任务正在运行/排队（{q.get('running', 0)} 个运行，{q.get('queued', 0)} 个排队）。\n"
            "请等任务完成或取消，并在 Ccc Studio 顶栏点击『停止服务』后再更新。\n本次没有下载或修改任何文件。")
    else:
        ui.error(
            f"检测到 Ccc Studio 本地服务正在运行（端口 {port}）。\n"
            "请先在 Ccc Studio 顶栏点击『停止服务』（会先停 Tela 引擎再退出后端），\n"
            "关闭正在运行的任务后，再重新双击『检查更新』。\n本次没有下载或修改任何文件。")
    return 2


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Ccc Studio GitHub updater")
    ap.add_argument("--root", default=str(Path(__file__).resolve().parents[2]), help="安装目录（默认自动识别）")
    ap.add_argument("--check-only", action="store_true", help="只检查版本，不下载、不询问")
    ap.add_argument("--yes", action="store_true", help="自动确认（自动化测试用）")
    ap.add_argument("--no-gui", action="store_true", help="用控制台文本而不是 Windows 弹窗")
    ap.add_argument("--skip-running-check", action="store_true", help="跳过运行中服务检查（仅测试用）")
    args = ap.parse_args(argv)
    root = Path(args.root).resolve()
    ui = UI(args.no_gui)
    if not (root / "app" / "server" / "main.py").is_file() or not (root / "VERSION").is_file():
        ui.error(f"找不到 Ccc Studio 安装目录：\n{root}")
        return 2
    # If a previous engine swap was interrupted (power loss / crash), recover
    # the old engine before looking at versions. Do this only for update runs.
    if not args.check_only and (root / ENGINE_UPDATE_MARKER).is_file():
        if not args.skip_running_check:
            running = find_running_server(root)
            if running:
                ui.error(
                    "检测到上次引擎更新被中断，且 Ccc Studio 本地服务正在运行。\n"
                    "请先在 Ccc Studio 顶栏点击『停止服务』并关闭 Ccc Studio，\n"
                    "再重新双击『检查更新』以自动恢复旧引擎。")
                return 2
            pids = _find_running_engine()
            if pids:
                ui.error(
                    "检测到上次引擎更新被中断，且 Tela 引擎进程仍在运行"
                    f"（PID {', '.join(str(p) for p in pids)}）。\n"
                    "请先在 Ccc Studio 顶栏点击『停止服务』，等引擎退出后再重新双击『检查更新』以恢复旧引擎。")
                return 2
        try:
            rec_msg = recover_interrupted_engine_update(root)
            if rec_msg:
                print("[更新] " + rec_msg, flush=True)
        except UpdateError as e:
            ui.error(f"检测到上次引擎更新未完成，且自动恢复失败：\n{e}")
            return 1
    local = read_local_version(root)
    local_t = version_tuple(local)
    if local_t is None:
        ui.error(f"本地 VERSION 格式无法识别：{local}")
        return 2
    print(f"[更新] 当前版本 v{local}，正在检查 GitHub…", flush=True)
    try:
        rel = latest_release()
    except UpdateError as e:
        ui.error(f"检查更新失败：\n{e}")
        return 1
    tag = str(rel["tag_name"])
    remote = tag.lstrip("vV")
    remote_t = version_tuple(remote)
    if remote_t is None:
        ui.error(f"GitHub 上的版本号无法识别：{tag}")
        return 1
    try:
        target_manifest = fetch_engine_manifest(rel)
    except UpdateError as e:
        ui.error(f"检查引擎更新失败：\n{e}")
        return 1
    app_newer = remote_t > local_t
    engine_update = target_manifest is not None and not engine_is_current(root, target_manifest)
    engine_local = local_engine_label(root)
    engine_target = (
        f"v{target_manifest['engine_version']}（构建 {target_manifest['build_id']}）"
        if target_manifest else "")
    if engine_update:
        try:
            _get_engine_asset(rel, target_manifest)
        except UpdateError as e:
            ui.error(f"检查引擎更新包失败：\n{e}")
            return 1
    if args.check_only:
        if target_manifest is None:
            engine_line = f"[更新] 本机引擎：{engine_local}；该 Release 未发布引擎更新清单（仅程序更新）"
        else:
            state_txt = "需要更新" if engine_update else "已与该 Release 一致"
            engine_line = f"[更新] 本机引擎：{engine_local}；Release 引擎：{engine_target}；{state_txt}"
        print(f"[更新] 本机程序 v{local}；GitHub 最新 Release {tag}；"
              f"{'程序有新版本' if app_newer else '程序已是最新或本地更新'}", flush=True)
        print(engine_line, flush=True)
        return 0
    if not app_newer and not engine_update:
        if target_manifest is None:
            ui.info(
                f"当前已是最新版本。\n\n本机版本：v{local}\nGitHub 最新：{tag}\n\n"
                f"项目主页：{REPO_URL}")
        else:
            ui.info(
                "当前程序与引擎均已是最新。\n\n"
                f"程序：v{local}\n引擎：{engine_target}\nGitHub 最新：{tag}\n\n"
                f"项目主页：{REPO_URL}")
        return 0
    notes = str(rel.get("body") or "").strip()
    if len(notes) > 1600:
        notes = notes[:1600].rstrip() + "\n…"
    if app_newer and engine_update:
        headline = "发现 Ccc Studio 更新！"
    elif engine_update:
        headline = "发现 Ccc Studio 引擎更新！"
    else:
        headline = "发现 Ccc Studio 程序更新！"
    plan = []
    if app_newer:
        plan.append(f"程序本体：v{local} → {tag}")
    elif target_manifest is not None:
        plan.append(f"程序本体：v{local}（不变）")
    if target_manifest is None:
        plan.append(f"Tela 引擎：{engine_local}（该 Release 未发布引擎清单，本次不更新引擎）")
    elif engine_update:
        plan.append(f"Tela 引擎：{engine_local} → {engine_target}")
        plan.append(f"引擎更新包下载大小：约 {target_manifest['size'] / 1048576:.1f} MB")
    else:
        plan.append(f"Tela 引擎：{engine_target}（已是最新，不改动 engine/）")
    msg = headline + "\n\n" + "\n".join(plan) + "\n"
    if notes:
        msg += f"\n更新说明：\n{notes}\n"
    msg += "\n是否确认更新？\n\n"
    if app_newer:
        msg += "程序更新只替换 app / assets / scripts / 更新器 / 启动器 / 文档；\n"
    if engine_update:
        msg += "引擎更新会整体替换 engine/ 目录，先完整备份旧引擎，校验失败自动回滚；\n"
    msg += (
        "不会触碰 models、projects、outputs、config.json、提示词库、runtime 或 FFmpeg。\n"
        "更新前请先在 Ccc Studio 顶栏点击『停止服务』，并关闭正在运行的任务。")
    if args.no_gui and not args.yes:
        print(msg); print("未加 --yes，已取消。"); return 2
    if not args.yes and not ui.confirm(msg):
        print("[更新] 用户取消，未下载、未修改。", flush=True)
        return 0
    if not args.skip_running_check:
        running = find_running_server(root)
        if running:
            return _running_server_error(ui, running[0], running[1])
        if engine_update:
            pids = _find_running_engine()
            if pids:
                ui.error(
                    "检测到 Tela 引擎进程仍在运行"
                    f"（PID {', '.join(str(p) for p in pids)}）。\n"
                    "请先在 Ccc Studio 顶栏点击『停止服务』，等引擎退出后再重新双击『检查更新』。\n"
                    "本次没有下载或修改任何文件。")
                return 2
    started = f"v{local} → {tag}" if app_newer else f"v{local}（程序不变）"
    if engine_update:
        started += f"；引擎 {engine_local} → {engine_target}"
    print(f"[更新] 已确认：{started}，开始下载…", flush=True)
    program_result = None
    engine_result = None
    staging_dir: Path | None = None
    try:
        with tempfile.TemporaryDirectory(prefix="ccai_update_") as td:
            work = Path(td)
            pkg = None
            if app_newer:
                zpath = work / "update.zip"
                download(str(rel["zipball_url"]), zpath, label="程序更新包")
                pkg = unpack_source_archive(zpath, work)
                pkg_ver = read_local_version(pkg)
                if version_tuple(pkg_ver) != remote_t:
                    raise UpdateError(f"更新包内 VERSION（{pkg_ver}）与 Release（{remote}）不一致。")
                print("[更新] 程序更新包校验通过。", flush=True)
            staged_engine = None
            if engine_update:
                _require_free_space(work, target_manifest["size"] + 64 * 1024 * 1024, "临时目录")
                needed_root = sum(m["size"] for m in target_manifest["files"].values()) + 128 * 1024 * 1024
                _require_free_space(root, needed_root, "安装目录")
                engine_zip = _download_engine_asset(rel, target_manifest, work)
                stamp = time.strftime("%Y%m%d-%H%M%S")
                staging_dir = _unique_path(root, ENGINE_STAGING_PREFIX + stamp)
                print("[更新] 正在解压并逐个校验引擎文件…", flush=True)
                staged_engine = extract_engine_package(engine_zip, staging_dir, target_manifest)
                print("[更新] 正在验证随包 tela.exe 可执行文件版本…", flush=True)
                ver, detail = _engine_executable_version(staged_engine / "bin" / "tela.exe")
                if ver != target_manifest["engine_version"]:
                    raise UpdateError(
                        f"引擎版本校验失败：清单为 {target_manifest['engine_version']}，"
                        f"可执行文件报告为 {ver or '无法运行'}（{detail}）。")
                print(f"[更新] 引擎更新包校验通过（tela {ver}）。", flush=True)
            # Re-check in-use state right before any modification.
            if not args.skip_running_check:
                running = find_running_server(root)
                if running:
                    port = running[0]
                    raise UpdateError(
                        f"下载完成后检测到 Ccc Studio 本地服务正在运行（端口 {port}）。\n"
                        "请先在 Ccc Studio 顶栏点击『停止服务』后重试。\n"
                        "本次没有修改任何程序或引擎文件。")
                if engine_update:
                    pids = _find_running_engine()
                    if pids:
                        raise UpdateError(
                            "下载期间检测到 Tela 引擎进程已启动（PID "
                            f"{', '.join(str(p) for p in pids)}）；请停止 Ccc Studio/引擎后重试。")
            try:
                if app_newer:
                    print("[更新] 正在替换程序本体（仅白名单路径）…", flush=True)
                    program_result = install_update(pkg, root, remote)
                if engine_update:
                    assert staged_engine is not None
                    print(f"[更新] 正在安装 Tela 引擎 {engine_target}（旧引擎先备份）…", flush=True)
                    engine_result = install_engine_package(root, target_manifest, staged_engine, stamp)
                    staged_engine = None
            except Exception as e:
                if program_result is not None:
                    try:
                        print("[更新] 引擎更新失败，正在回滚程序文件…", flush=True)
                        _restore_backup(root, Path(program_result["backup"]))
                    except Exception as re:
                        print(f"[更新] 回滚程序文件失败：{re}；备份：{program_result['backup']}", flush=True)
                if isinstance(e, UpdateError):
                    raise
                raise UpdateError(f"{type(e).__name__}: {e}") from e
            lines = ["更新成功！", ""]
            lines.append(f"程序：v{local} → {tag}" if app_newer else f"程序：v{local}（未变）")
            if engine_update:
                lines.append(f"引擎：{engine_local} → {engine_target}")
            else:
                lines.append(f"引擎：{engine_local}（未变）")
            lines += [
                "", "模型、项目、素材、生成结果和 config.json 均未改动。",
                "请重新打开 Ccc Studio。", "", "更新前备份：",
            ]
            if program_result is not None:
                lines.append(f"程序：{program_result['backup']}")
            if engine_update:
                lines.append(f"引擎：{engine_result.get('backup') or '（首次安装，无旧引擎备份）'}")
            ui.info("\n".join(lines))
            return 0
    except UpdateError as e:
        ui.error(
            f"更新失败：\n{e}\n\n程序文件已保持/恢复为更新前状态；"
            "模型和用户数据未被触碰。若引擎更新已开始，会自动恢复旧引擎（回滚失败时会额外提示备份位置）。")
        return 1
    except Exception as e:
        ui.error(f"更新失败（未知错误）：\n{type(e).__name__}: {e}")
        return 1
    finally:
        if staging_dir is not None and staging_dir.exists():
            try:
                _rmtree(staging_dir)
            except Exception as e:
                print(f"[更新] 清理暂存目录失败：{e}（可手动删除 {staging_dir}）", flush=True)


if __name__ == "__main__":
    raise SystemExit(main())
