#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Ccc Studio updater (Windows-first, standard library only).

Double-click ``检查更新.bat`` in the project root. The updater checks the
latest GitHub Release for this project, asks for confirmation, downloads the
release source archive, and replaces ONLY the program's own files.

It never writes to models/, projects/, outputs/, config.json, runtime/,
engine/ or tools/ffmpeg/. The protected tree is fingerprinted before and after
the update; any unexpected change fails the update and restores the backup.
"""
from __future__ import annotations

import argparse
import ctypes
import json
import os
import re
import shutil
import stat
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
USER_AGENT = "Ccc-Studio-Updater/0.1"
APP_TITLE = "Ccc Studio 检查更新"

# Program body only. These paths are the ONLY paths an update may replace.
UPDATE_DIRS = ("app", "assets", "scripts", "tools/updater", "旧启动器（备用）")
UPDATE_FILES = (
    "launcher.pyw", "run_server.py", "README.md", "使用说明.txt",
    "CHANGELOG.md", "NOTICE.md", "config.example.json", "VERSION",
    "检查更新.bat", "check_update.bat",
)
PROTECTED = ("models", "projects", "outputs", "config.json", "提示词库",
             "runtime", "engine", "tools/ffmpeg")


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
            return json.loads(r.read().decode("utf-8"))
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


def download(url: str, dest: Path) -> int:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
    total = 0
    last_print = -1
    try:
        with urllib.request.urlopen(req, timeout=90) as r, open(dest, "wb") as f:
            expected = int(r.headers.get("Content-Length") or 0)
            while True:
                chunk = r.read(1024 * 256)
                if not chunk:
                    break
                f.write(chunk)
                total += len(chunk)
                pct = (total * 100 // expected) if expected else 0
                step = total // (1024 * 1024)
                if step != last_print:
                    last_print = step
                    print(f"[更新] 正在下载更新包 {total / 1048576:.1f} MB" + (f" / {expected / 1048576:.1f} MB ({pct}%)" if expected else ""), flush=True)
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as e:
        raise UpdateError(f"下载更新包失败：{e}") from e
    if total < 100:
        raise UpdateError("下载到的更新包为空。")
    return total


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


def _snapshot_protected(root: Path) -> dict[str, tuple[int, int]]:
    state: dict[str, tuple[int, int]] = {}
    for name in PROTECTED:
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
    changed = []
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
        changed.append(rel)
    for d in ("app", "scripts"):
        cache = root / d
        if cache.is_dir():
            for pc in list(cache.rglob("__pycache__")):
                if pc.is_dir():
                    shutil.rmtree(pc, ignore_errors=True)
    return n


def install_update(pkg: Path, root: Path, remote_ver: str) -> dict:
    """Apply verified package; protected paths are fingerprinted before/after."""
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
    if args.check_only:
        print(f"[更新] 本机 v{local}；GitHub 最新 Release {tag}；{'有新版本' if remote_t > local_t else '已是最新或本地更新'}")
        return 0
    if remote_t <= local_t:
        ui.info(f"当前已是最新版本。\n\n本机版本：v{local}\nGitHub 最新：{tag}\n\n项目主页：{REPO_URL}")
        return 0
    notes = str(rel.get("body") or "").strip()
    if len(notes) > 1600:
        notes = notes[:1600].rstrip() + "\n…"
    msg = (f"发现 Ccc Studio 新版本！\n\n本机：v{local}\nGitHub：{tag}\n"
           + (f"\n更新说明：\n{notes}\n" if notes else "")
           + "\n是否确认更新？\n\n"
           + "只会更新程序本体（app / assets / scripts / 更新器 / 启动器 / 文档），\n"
           + "不会触碰 models、projects、outputs、config.json、runtime、engine 或 FFmpeg。\n"
           + "更新前请先关闭正在运行的 Ccc Studio。")
    if args.no_gui and not args.yes:
        print(msg); print("未加 --yes，已取消。"); return 2
    if not args.yes and not ui.confirm(msg):
        print("[更新] 用户取消，未下载、未修改。", flush=True)
        return 0
    if not args.skip_running_check:
        running = find_running_server(root)
        if running:
            port, st = running
            q = st.get("queue") or {}
            if q.get("running") or q.get("queued"):
                ui.error(f"检测到 Ccc Studio 有任务正在运行/排队（{q.get('running', 0)} 个运行，{q.get('queued', 0)} 个排队）。\n请等任务完成并关闭 Ccc Studio 后再更新。\n本次没有下载或修改任何文件。")
            else:
                ui.error(f"检测到 Ccc Studio 本地服务正在运行（端口 {port}）。\n为避免文件占用和混合旧/新代码，请先关闭 Ccc Studio 后再重新双击检查更新。\n本次没有下载或修改任何文件。")
            return 2
    print(f"[更新] 已确认：v{local} → {tag}，开始下载更新包…", flush=True)
    try:
        with tempfile.TemporaryDirectory(prefix="ccai_update_") as td:
            work = Path(td)
            zpath = work / "update.zip"
            download(str(rel["zipball_url"]), zpath)
            pkg = unpack_source_archive(zpath, work)
            pkg_ver = read_local_version(pkg)
            if version_tuple(pkg_ver) != remote_t:
                raise UpdateError(f"更新包内 VERSION（{pkg_ver}）与 Release（{remote}）不一致。")
            print(f"[更新] 校验通过，正在替换程序本体（仅白名单路径）…", flush=True)
            result = install_update(pkg, root, remote)
            print(f"[更新] 已更新 {result['files']} 个文件。受保护文件指纹 {result['protected_files']} 个未變。", flush=True)
            ui.info(f"更新成功！\n\nv{local} → {tag}\n\n模型、项目、素材、生成结果和 config.json 均未改动。\n请重新打开 Ccc Studio。\n\n更新前备份：\n{result['backup']}")
            return 0
    except UpdateError as e:
        ui.error(f"更新失败：\n{e}\n\n程序文件已保持/恢复为更新前状态；模型和用户数据未被触碰。")
        return 1
    except Exception as e:
        ui.error(f"更新失败（未知错误）：\n{type(e).__name__}: {e}")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
