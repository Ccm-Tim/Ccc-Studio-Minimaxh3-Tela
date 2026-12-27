#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Build the Tela engine update package and manifest for a Ccc Studio Release.

Usage (run from the project root):

    runtime\\python.exe tools\\release\\make_engine_package.py ^
        --build-id "tela-0.6.1-pr576-cu128-sm86-89-120" ^
        --out-dir "D:\\Ccc-release-artifacts"

Outputs:
  * <out-dir>\\<asset-name>       zip for the GitHub Release asset (layout: engine/...)
  * <out-dir>\\engine_release.json  copy of the manifest (upload as a Release asset)
  * <root>\\engine_release.json     manifest in the project root (tracked in the source repo)
  * <root>\\engine\\engine.json      installed-engine state for the full Windows package

The zip deliberately excludes engine/engine.json (the updater writes that file
after installing, using the verified manifest). Files are added in sorted order
with fixed timestamps so rebuilding unchanged inputs keeps the same SHA256.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[2]
MANIFEST_NAME = "engine_release.json"
STATE_NAME = "engine.json"
FIXED_DATE = (2026, 1, 1, 0, 0, 0)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def detect_engine_version(exe: Path) -> str:
    try:
        r = subprocess.run(
            [str(exe), "--version"], cwd=str(exe.parent),
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
        )
    except (OSError, subprocess.TimeoutExpired) as e:
        raise SystemExit(f"Cannot run {exe} --version: {e}")
    text = ((r.stdout or "") + "\n" + (r.stderr or "")).strip()
    m = re.search(r"sfumato\s+tela\s+([0-9][0-9A-Za-z.+_-]*)", text)
    if r.returncode != 0 or not m:
        raise SystemExit(f"Cannot detect Tela version from --version: {text[:300]!r}")
    return m.group(1)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Build the Ccc Studio engine Release asset + manifest")
    ap.add_argument("--root", default=str(ROOT), help="项目根目录（默认自动识别）")
    ap.add_argument("--engine-dir", default=None, help="engine 目录（默认 <root>/engine）")
    ap.add_argument("--out-dir", required=True, help="资产输出目录（不要放在 engine/ 内）")
    ap.add_argument("--asset-name", default=None, help="zip 资产名（默认 Ccc-Studio-engine-v<版本>-universal.zip）")
    ap.add_argument("--build-id", required=True, help="此引擎构建的唯一标识（更改引擎后必须换一个）")
    ap.add_argument("--engine-version", default=None, help="手动指定引擎版本（默认运行 tela.exe --version）")
    args = ap.parse_args(argv)

    root = Path(args.root).resolve()
    engine_dir = Path(args.engine_dir).resolve() if args.engine_dir else (root / "engine")
    out_dir = Path(args.out_dir).resolve()
    exe = engine_dir / "bin" / "tela.exe"
    if not engine_dir.is_dir() or not exe.is_file():
        raise SystemExit(f"engine/bin/tela.exe not found under {engine_dir}")
    if out_dir == engine_dir or engine_dir in out_dir.parents:
        raise SystemExit("--out-dir must not be inside engine/")
    build_id = str(args.build_id).strip()
    if not build_id or len(build_id) > 160:
        raise SystemExit("--build-id must be non-empty and at most 160 characters")
    version = args.engine_version or detect_engine_version(exe)
    if not re.fullmatch(r"[0-9][0-9A-Za-z.+_-]{0,63}", version):
        raise SystemExit(f"Invalid engine version: {version!r}")
    asset_name = args.asset_name or f"Ccc-Studio-engine-v{version}-universal.zip"
    if (PurePosixPath(asset_name).name != asset_name or "/" in asset_name
            or "\\" in asset_name or not asset_name.lower().endswith(".zip")):
        raise SystemExit(f"Invalid asset name: {asset_name!r}")

    out_dir.mkdir(parents=True, exist_ok=True)
    out_zip = out_dir / asset_name
    tmp_zip = out_dir / (asset_name + ".tmp")
    if tmp_zip.exists():
        tmp_zip.unlink()

    candidates: list[tuple[str, Path]] = []
    for p in engine_dir.rglob("*"):
        if not p.is_file():
            continue
        if p.is_symlink():
            raise SystemExit(f"Refusing symlink in engine tree: {p}")
        rel = p.relative_to(engine_dir).as_posix()
        if rel == STATE_NAME:
            continue
        candidates.append((rel, p))
    candidates.sort(key=lambda item: item[0])
    if not any(rel == "bin/tela.exe" for rel, _ in candidates):
        raise SystemExit("engine/bin/tela.exe is missing from the package file list")

    files: dict[str, dict[str, object]] = {}
    total = 0
    with zipfile.ZipFile(tmp_zip, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for rel, p in candidates:
            size = p.stat().st_size
            digest = sha256_file(p)
            total += size
            files[rel] = {"size": size, "sha256": digest}
            zi = zipfile.ZipInfo("engine/" + rel, date_time=FIXED_DATE)
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.create_system = 0
            zi.external_attr = (0o100644 << 16)
            with open(p, "rb") as src, zf.open(zi, "w") as dst:
                shutil.copyfileobj(src, dst, length=1024 * 1024)
    os.replace(tmp_zip, out_zip)
    zip_size = out_zip.stat().st_size
    zip_sha = sha256_file(out_zip)
    manifest = {
        "schema": 1,
        "engine_version": version,
        "build_id": build_id,
        "asset": asset_name,
        "sha256": zip_sha,
        "size": zip_size,
        "files": files,
    }
    manifest_text = json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    (root / MANIFEST_NAME).write_text(manifest_text, encoding="utf-8")
    (out_dir / MANIFEST_NAME).write_text(manifest_text, encoding="utf-8")
    (engine_dir / STATE_NAME).write_text(manifest_text, encoding="utf-8")

    print(f"[release] engine version : {version}")
    print(f"[release] build id       : {build_id}")
    print(f"[release] files hashed   : {len(files)} ({total / 1048576:.1f} MB uncompressed)")
    print(f"[release] asset          : {out_zip}")
    print(f"[release] asset size     : {zip_size} bytes ({zip_size / 1048576:.1f} MB)")
    print(f"[release] asset sha256   : {zip_sha}")
    print(f"[release] manifest       : {root / MANIFEST_NAME}")
    print(f"[release] installed state: {engine_dir / STATE_NAME}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
