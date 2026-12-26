"""Tela H3 Studio — FastAPI backend entry point.

Run:  .venv/Scripts/python.exe -m uvicorn app.server.main:app --port <auto>
The backend manages the tela serve subprocess, a serial job queue, ffmpeg
editing pipelines and serves the WebUI static frontend.
"""
from __future__ import annotations

import asyncio
import json
import mimetypes
import os
import queue as pyqueue
import threading
import time
import webbrowser
from pathlib import Path
from urllib.parse import quote

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles

from . import config, engine, ffmpeg_ops, jobs, metrics, models_scan, netports, output_names, projects, tela_client

app = FastAPI(title="Tela H3 Studio", version="0.1.0")


@app.middleware("http")
async def _no_cache_static(request, call_next):
    """Frontend JS/CSS must always revalidate — stale cached modules break
    new page code after updates (missing exports etc.)."""
    resp = await call_next(request)
    p = request.url.path
    if p.startswith("/js/") or p.startswith("/css/") or p in ("/", "/index.html", "/projects.html"):
        resp.headers["Cache-Control"] = "no-cache"
    return resp


BACKEND_PORT = 0  # set by run_server.set_port() before uvicorn.run


def set_port(port: int) -> None:
    global BACKEND_PORT
    BACKEND_PORT = int(port)


@app.on_event("startup")
def _startup() -> None:
    global BACKEND_PORT
    jobs.recover_on_boot()
    jobs.set_auto_free(bool(config.load_config().get("auto_free_between_jobs", True)))
    jobs.ensure_worker()
    # run_server.set_port() already resolved it; pick only as fallback
    if BACKEND_PORT == 0:
        try:
            BACKEND_PORT = netports.pick_port(int(config.load_config().get("backend_port", 0) or 0),
                                              [17910, 17911, 17912, 18080, 18081])
        except Exception:
            BACKEND_PORT = 17910
    (config.LOGS_DIR / "backend_url.txt").write_text(
        f"http://127.0.0.1:{BACKEND_PORT}", "utf-8")
    if config.load_config().get("engine_autostart"):
        threading.Thread(target=engine.start, name="engine-autostart", daemon=True).start()
    import os as _os
    if _os.environ.get("TELA_STUDIO_OPEN") == "1":
        threading.Thread(target=_delayed_open, daemon=True).start()


def _delayed_open() -> None:
    time.sleep(2.5)
    try:
        webbrowser.open(f"http://127.0.0.1:{BACKEND_PORT}")
    except Exception:
        pass


# ------------------------------------------------------------------ helpers

def _require_engine() -> None:
    if not engine.is_running():
        raise HTTPException(409, "engine not running — call /api/engine/start first")


# ------------------------------------------------------------------ config

@app.get("/api/config")
def api_config_get():
    return config.load_config()


@app.post("/api/config")
def api_config_set(patch: dict):
    try:
        return config.update_config(patch)
    except Exception as exc:
        raise HTTPException(400, str(exc))


# ------------------------------------------------------- output naming

@app.get("/api/output-naming")
def api_output_naming_get():
    return output_names.describe()


@app.post("/api/output-naming")
def api_output_naming_set(patch: dict):
    try:
        return output_names.update_settings(patch)
    except ValueError as exc:
        raise HTTPException(400, str(exc))


# ------------------------------------------------------------------ models

@app.get("/api/models")
def api_models():
    cfg = config.load_config()
    # when the configured dir already points at the bundled library (or is
    # empty), still merge the auto-detected ComfyUI dir so local extras
    # (uncensored encoders etc.) remain selectable
    extra = None
    cfg_dir = str(Path(cfg.get("comfyui_models_dir", "") or "")).replace("\\", "/").lower()
    bundled = str(config.BUNDLED_MODELS).replace("\\", "/").lower()
    if not cfg_dir or cfg_dir == bundled:
        # fallback not configured separately -> still offer local ComfyUI extras
        extra = config._autodetect_models_dir() or None
    scan = models_scan.scan_models(cfg.get("comfyui_models_dir", "") or str(config.BUNDLED_MODELS),
                                   str(config.BUNDLED_MODELS), extra)
    if engine.is_running():
        try:
            scan["engine_models"] = tela_client.list_models()
        except Exception:
            scan["engine_models"] = {}
    return scan


@app.get("/api/upscale/models")
def api_upscale_models():
    """Check the shipped Tela upscalers and their matching VAEs before offering
    them in the Project Studio comparison dialog."""
    cfg = config.load_config()
    roots = []
    for p in (cfg.get("comfyui_models_dir"), config.BUNDLED_MODELS):
        try:
            rp = Path(p).resolve()
            if rp.is_dir() and rp not in roots:
                roots.append(rp)
        except (OSError, TypeError):
            pass

    def first_file(sub, token):
        hits = []
        for root in roots:
            d = root / sub
            if d.is_dir():
                hits += [f for f in d.glob("*.safetensors") if token in f.name.lower()]
        return sorted(hits, key=lambda f: f.name.lower())[0] if hits else None

    specs = [
        ("relayvsr", "RelayVSR x2", "relayvsr", "RelayVSR x4（未随包提供）"),
        ("seedvr2", "SeedVR2 3B", "seedvr2", "SeedVR2 7B（未随包提供）"),
    ]
    items = []
    for value, label, token, missing_note in specs:
        model = first_file("upscale_models", token)
        vae = first_file("vae", token)
        model_ok = bool(model and model.is_file() and model.stat().st_size > 1024 * 1024)
        vae_ok = bool(vae and vae.is_file() and vae.stat().st_size > 1024 * 1024)
        items.append({
            "value": value, "label": label, "ready": model_ok and vae_ok,
            "model_ok": model_ok, "vae_ok": vae_ok,
            "model_file": model.name if model else "",
            "vae_file": vae.name if vae else "",
            "model_mb": round(model.stat().st_size / 1048576) if model_ok else 0,
            "missing_note": missing_note,
        })
    return {"items": items, "missing_variants": ["relayvsr-x4", "seedvr2-7b"]}


# ------------------------------------------------------------------ system

@app.get("/api/status")
def api_status():
    cfg = config.load_config()
    st = engine.status()
    with jobs._lock:  # noqa: SLF001
        counts = {"queued": 0, "running": 0}
        for j in jobs._JOBS.values():  # noqa: SLF001
            if j["status"] in counts:
                counts[j["status"]] += 1
    st.update({
        "queue": counts,
        "queue_paused": jobs.is_paused(),
        "auto_free": jobs.is_auto_free(),
        "recycle_engine_after_render": bool(cfg.get("recycle_engine_after_render", True)),
        "free_bytes": models_scan.disk_free_bytes(str(config.WORKSPACE)),
        "ffmpeg": [str(p) for p in config.ffmpeg_paths(cfg)],
        "workspace": str(config.WORKSPACE),
    })
    return st


@app.post("/api/queue/pause")
def api_queue_pause(body: dict):
    return jobs.set_paused(bool(body.get("paused", True)))


@app.post("/api/queue/autofree")
def api_queue_autofree(body: dict):
    jobs.set_auto_free(bool(body.get("enabled", True)))
    config.update_config({"auto_free_between_jobs": jobs.is_auto_free()})
    return {"ok": True, "enabled": jobs.is_auto_free()}


@app.get("/api/metrics")
def api_metrics():
    m = metrics.snapshot()
    m["queue_paused"] = jobs.is_paused()
    m["auto_free"] = jobs.is_auto_free()
    return m


@app.get("/api/engine/profile")
def api_engine_profile():
    return {"sig": engine.launch_sig(),
            "checkpoint_path": engine.current_checkpoint(),
            "loras": engine.launch_loras()}


@app.post("/api/system/doctor")
def api_doctor():
    doc = engine.refresh_doctor()
    doc["ffmpeg_ok"] = config.ffmpeg_paths(config.load_config())[1].exists()
    return JSONResponse(doc)


@app.post("/api/system/cleanup")
def api_system_cleanup(body: dict | None = None):
    """释放内存/显存：空闲时停止 tela serve，真正归还显存和宿主权重堆
    （/free 只会卸载显存，host shadow 仍留在进程里）+ Python GC +
    EmptyWorkingSet 修剪后端工作集 + 清理 staging 过期临时文件。
    有任务在跑时跳过引擎相关动作（避免中途中断解码/采样）。"""
    import gc as _gc
    import os as _os
    before = metrics.snapshot(force=True)
    notes = []
    engine_busy = any(j["status"] in ("running", "postprocess", "queued")
                      for j in jobs.list_jobs())
    # 1) 真正释放：/free 只清显存，进程退出才会把十几 GB 宿主权重堆还给系统
    if body is None or body.get("vram", True):
        if not engine.is_running():
            notes.append("引擎未运行，无需释放显存")
        elif engine_busy:
            notes.append("有任务进行中，跳过引擎释放（避免中断渲染）")
        else:
            res = engine.stop()
            notes.append("引擎已停止，显存与宿主权重堆已释放"
                         if res.get("stopped") else "引擎释放失败")
    # 2) Python GC
    _gc.collect()
    # 3) EmptyWorkingSet：把后端/引擎进程工作集修剪到 standby（任务进行中不动引擎）
    trimmed = []
    try:
        import ctypes
        k32 = ctypes.windll.kernel32
        psapi = ctypes.windll.psapi
        PROCESS_ALL_ACCESS = 0x1F0FFF

        def _trim(pid, label):
            if not pid:
                return
            h = k32.OpenProcess(PROCESS_ALL_ACCESS, False, int(pid))
            if h:
                try:
                    if psapi.EmptyWorkingSet(h):
                        trimmed.append(label)
                finally:
                    k32.CloseHandle(h)

        _trim(_os.getpid(), "backend")
        if engine.is_running() and not engine_busy:
            _trim(engine.status().get("pid"), "engine")
    except Exception:
        pass
    # 4) staging 过期临时文件（>1h）顺手清理
    cleaned_files = 0
    try:
        staging = config.OUTPUTS / "staging"
        now = time.time()
        if staging.is_dir():
            for f in staging.iterdir():
                try:
                    if f.is_file() and now - f.stat().st_mtime > 3600:
                        f.unlink()
                        cleaned_files += 1
                except OSError:
                    pass
    except Exception:
        pass
    time.sleep(1.2)
    after = metrics.snapshot(force=True)
    return {"ok": True, "notes": notes, "trimmed": trimmed, "cleaned_files": cleaned_files,
            "ram_used_before_mb": before["ram_used_mb"], "ram_used_after_mb": after["ram_used_mb"],
            "ram_freed_mb": max(0, before["ram_used_mb"] - after["ram_used_mb"]),
            "ram_percent_after": after["ram_percent"],
            "vram_before_mb": before["vram_used_mb"], "vram_after_mb": after["vram_used_mb"],
            "vram_freed_mb": max(0, before["vram_used_mb"] - after["vram_used_mb"])}


@app.get("/api/engine/log")
def api_engine_log(n: int = 8000):
    p = config.LOGS_DIR / "engine.log"
    if not p.exists():
        return {"text": ""}
    try:
        return {"text": p.read_text("utf-8", errors="replace")[-n:]}
    except OSError:
        return {"text": ""}


# ------------------------------------------------------------------ engine

def _engine_active_jobs() -> list:
    return [j for j in jobs.list_jobs()
            if j.get("status") in ("running", "postprocess", "queued")]


@app.post("/api/engine/start")
def api_engine_start():
    res = engine.start()
    return res


@app.post("/api/engine/stop")
def api_engine_stop():
    active = _engine_active_jobs()
    if active:
        raise HTTPException(409, f"还有 {len(active)} 个任务正在运行或排队，未停止引擎；请先取消任务或等它结束。")
    return engine.stop()


def _exit_backend_after_reply() -> None:
    """Let the HTTP response reach the browser, then terminate this pythonw process."""
    time.sleep(0.8)
    os._exit(0)


@app.post("/api/service/stop")
def api_service_stop():
    """Stop Tela and the local Ccc Studio WebUI/backend together."""
    active = _engine_active_jobs()
    if active:
        raise HTTPException(409, f"还有 {len(active)} 个任务正在运行或排队，未停止服务；请先取消任务或等它结束。")
    result = engine.stop()
    if not result.get("stopped") and result.get("error") not in ("", "not running"):
        raise HTTPException(500, f"停止 Tela 引擎失败：{result.get('error')}")
    threading.Thread(target=_exit_backend_after_reply, name="cc-studio-shutdown", daemon=True).start()
    return {"ok": True, "engine": result}


@app.post("/api/engine/free")
def api_engine_free():
    if not engine.is_running():
        return {"ok": False, "error": "engine not running"}
    active = _engine_active_jobs()
    if active:
        raise HTTPException(409, f"还有 {len(active)} 个任务正在运行或排队，未释放显存；请先取消任务或等它结束。")
    return {"ok": tela_client.free_vram()}


@app.post("/api/engine/restart")
def api_engine_restart(body: dict | None = None):
    """Stop engine, optionally persist a config patch and/or apply one-shot
    launch overrides (per-project model/lora combo), then start again."""
    body = body or {}
    active = _engine_active_jobs()
    if active:
        raise HTTPException(409, f"还有 {len(active)} 个任务正在运行或排队，未重启引擎；请先取消任务或等它结束。")
    engine.stop()
    if body.get("patch"):
        config.update_config(body["patch"])
    res = engine.start(overrides=body.get("launch_overrides"))
    return res


# ------------------------------------------------------------------ projects

@app.get("/api/projects")
def api_projects():
    return projects.list_all()


@app.post("/api/projects")
def api_project_create(body: dict):
    name = str(body.get("name") or "").strip()
    error = projects.validate_project_name(name)
    if error:
        raise HTTPException(400, error)
    return projects.create(name, body)


@app.get("/api/projects/{pid}")
def api_project_get(pid: str):
    doc = projects.get(pid)
    if not doc:
        raise HTTPException(404, "project not found")
    return doc


@app.get("/api/projects/{pid}/merged")
def api_project_merged(pid: str):
    """List merged MP4s so Project Studio can play them inline even after
    job history was cleared. Default project folder + persisted custom outdir."""
    doc = projects.get(pid)
    if not doc:
        raise HTTPException(404, "project not found")
    from urllib.parse import quote
    default_dir = projects.asset_dir(pid, "merged")
    dirs = [default_dir]
    custom = (doc.get("settings") or {}).get("merge_outdir") or ""
    if custom:
        cp = Path(custom)
        try:
            if cp.is_dir() and cp.resolve() != default_dir.resolve():
                dirs.append(cp)
        except OSError:
            pass
    items = []
    seen = set()
    for d in dirs:
        try:
            files = list(d.glob("*.mp4"))
        except OSError:
            continue
        for f in files:
            try:
                if not f.is_file():
                    continue
                fp = f.resolve()
                key = str(fp).lower()
                if key in seen:
                    continue
                seen.add(key)
                stt = fp.stat()
            except OSError:
                continue
            url = ""
            # Only expose files already inside a mounted media root. A custom
            # folder outside these roots remains visible in the list but must
            # be opened via the existing folder button.
            for root, prefix in ((config.PROJECTS_DIR, "/pmedia/"),
                                 (config.OUTPUTS, "/media/")):
                try:
                    rel = fp.relative_to(root.resolve())
                    url = prefix + quote(rel.as_posix())
                    break
                except ValueError:
                    continue
            items.append({"name": f.name, "path": str(fp).replace("\\", "/"),
                          "url": url, "size": stt.st_size, "mtime": stt.st_mtime,
                          "playable": bool(url)})
    items.sort(key=lambda x: x.get("mtime") or 0, reverse=True)
    return {"items": items, "outdir": str(default_dir).replace("\\", "/")}


@app.get("/api/projects/{pid}/works")
def api_project_works(pid: str):
    """Project work library for the merge picker: generated videos + merged MP4s.
    Scans files so works remain available after job/clip history is cleared."""
    doc = projects.get(pid)
    if not doc:
        raise HTTPException(404, "project not found")
    from urllib.parse import quote
    norm = lambda p: str(Path(p).resolve()).replace("\\", "/").lower()
    titles = {}
    for c in doc.get("clips") or []:
        p = c.get("output_path") or ""
        if p:
            titles[norm(p)] = c.get("title") or ""
    for j in jobs.list_jobs():
        if j.get("status") != "done" or not j.get("output_path"):
            continue
        pp = j.get("params") or {}
        if pp.get("project_id") == pid or pp.get("output_project_id") == pid:
            titles[norm(j["output_path"])] = j.get("title") or titles.get(norm(j["output_path"]), "")
    items = []
    for kind, sub in (("generated", "videos"), ("merged", "merged")):
        d = projects.asset_dir(pid, sub)
        for f in d.glob("*.mp4"):
            try:
                if not f.is_file():
                    continue
                fp = f.resolve()
                p_norm = norm(fp)
                stt = fp.stat()
                rel = fp.relative_to(config.PROJECTS_DIR.resolve()).as_posix()
            except (OSError, ValueError):
                continue
            title = titles.get(p_norm) or (
                ("生成视频" if kind == "generated" else "合并成片") + " · " + f.name)
            items.append({
                "name": f.name, "kind": kind, "title": title,
                "path": str(fp).replace("\\", "/"),
                "url": "/pmedia/" + quote(rel),
                "size": stt.st_size, "mtime": stt.st_mtime,
            })
    items.sort(key=lambda x: x.get("mtime") or 0, reverse=True)
    return {"items": items}


@app.post("/api/projects/{pid}")
def api_project_update(pid: str, patch: dict):
    doc = projects.update(pid, patch)
    if not doc:
        raise HTTPException(404, "project not found")
    return doc


@app.delete("/api/projects/{pid}")
def api_project_delete(pid: str):
    if not projects.delete(pid):
        raise HTTPException(404, "project not found")
    return {"ok": True}


# --------------------------------------------------- project export/import

_EXPORT_SUBDIRS = ("anchors", "inbox", "merged", "refs", "upscaled", "videos")
_MAX_IMPORT_BYTES = 8 * 1024 ** 3


def _doc_strings(obj):
    if isinstance(obj, str):
        yield obj
    elif isinstance(obj, dict):
        for value in obj.values():
            yield from _doc_strings(value)
    elif isinstance(obj, list):
        for value in obj:
            yield from _doc_strings(value)


def _export_zip(pid: str) -> Path:
    """Build the project export archive: complete project folders + project doc.

    Layout: manifest.json, assets.json, assets/project.json and
    assets/{anchors,inbox,merged,refs,upscaled,videos}/ with nested paths kept.
    Legacy references to outputs/uploads are also included under assets/refs/.
    """
    import zipfile
    doc = projects.get(pid)
    if not doc:
        raise HTTPException(404, "project not found")
    folder = projects.REG / pid
    staging = config.OUTPUTS / "staging"
    staging.mkdir(parents=True, exist_ok=True)
    zip_path = staging / f"export_{pid}_{int(time.time())}.zip"
    assets: list[dict] = []
    uploads_root = (config.OUTPUTS / "uploads").resolve()
    external: dict[Path, set[str]] = {}
    for raw in _doc_strings(doc):
        if "/uploads/" not in raw.replace("\\", "/"):
            continue
        try:
            p = Path(raw).resolve()
            if p.is_file() and p.is_relative_to(uploads_root):
                external.setdefault(p, set()).add(raw)
        except (OSError, ValueError):
            continue
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        manifest = {"app": "ccc-project-studio", "version": 1,
                    "exported_at": time.time(), "old_pid": pid, "project": doc}
        zf.writestr("manifest.json", json.dumps(manifest, indent=2, ensure_ascii=False))
        for sub in _EXPORT_SUBDIRS:
            d = folder / sub
            zf.writestr(f"assets/{sub}/", b"")
            if not d.is_dir():
                continue
            for f in sorted(d.rglob("*")):
                if not f.is_file():
                    continue
                rel = f.relative_to(d).as_posix()
                arc = f"assets/{sub}/{rel}"
                zf.write(f, arc)
                assets.append({"zip": arc, "sub": sub,
                               "rel": rel, "orig_path": f.as_posix(),
                               "url": "/pmedia/" + quote(f"{pid}/{sub}/{rel}")})
        used = {a["zip"] for a in assets}
        for p in sorted(external, key=lambda x: x.as_posix().lower()):
            name = p.name
            arc = f"assets/refs/{name}"
            if arc in used:
                n = 2
                while f"assets/refs/{p.stem}_{n}{p.suffix}" in used:
                    n += 1
                name = f"{p.stem}_{n}{p.suffix}"
                arc = f"assets/refs/{name}"
            zf.write(p, arc)
            assets.append({"zip": arc, "sub": "refs", "rel": name,
                           "orig_path": p.as_posix(),
                           "url": "/media/uploads/" + quote(name), "legacy": True})
            used.add(arc)
        zf.writestr("assets/project.json", json.dumps(doc, indent=2, ensure_ascii=False))
        zf.writestr("assets.json", json.dumps(assets, indent=2, ensure_ascii=False))
    return zip_path


@app.get("/api/projects/{pid}/export")
def api_project_export(pid: str):
    zip_path = _export_zip(pid)
    doc = projects.get(pid) or {}
    date = time.strftime("%Y%m%d")
    from urllib.parse import quote
    safe = "".join(c for c in doc.get("name", pid) if c.isprintable()
                   and c not in '\\/:*?"<>|').strip() or pid
    fname = f"{date}_{safe}.zip"
    from starlette.background import BackgroundTask
    return FileResponse(zip_path, media_type="application/zip",
                        filename=f"project_{pid}.zip",
                        headers={"Content-Disposition":
                                 f"attachment; filename=\"project_{pid}.zip\"; "
                                 f"filename*=UTF-8''{quote(fname)}"},
                        background=BackgroundTask(_cleanup_file, zip_path))


def _cleanup_file(p: Path) -> None:
    try:
        p.unlink(missing_ok=True)
    except OSError:
        pass


@app.post("/api/projects_import")
async def api_project_import(file: UploadFile = File(...)):
    """Restore a project from an export zip: new project id, parameters,
    prompts and all project folders fully restored (files copied back into
    the new project folder, all path references rewritten)."""
    import zipfile
    import shutil
    staging = config.OUTPUTS / "staging"
    staging.mkdir(parents=True, exist_ok=True)
    tmp = staging / f"import_{int(time.time())}_{config.ascii_safe_name(file.filename or 'import.zip')}"
    size = 0
    with tmp.open("wb") as out:
        while chunk := await file.read(1 << 20):
            size += len(chunk)
            if size > _MAX_IMPORT_BYTES:
                out.close()
                _cleanup_file(tmp)
                raise HTTPException(413, "import file too large (8GB limit)")
            out.write(chunk)
    try:
        try:
            zf = zipfile.ZipFile(tmp)
        except zipfile.BadZipFile:
            raise HTTPException(400, "不是有效的项目导出包（zip）")
        with zf:
            names = zf.namelist()
            if "manifest.json" not in names:
                raise HTTPException(400, "导出包缺少 manifest.json")
            manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
            doc = manifest.get("project") or {}
            if not doc.get("settings") and not doc.get("segments"):
                raise HTTPException(400, "导出包内没有项目数据")
            old_pid = manifest.get("old_pid") or ""
            assets = []
            if "assets.json" in names:
                try:
                    assets = json.loads(zf.read("assets.json").decode("utf-8"))
                except Exception:
                    assets = []
            new = projects.create(doc.get("name", "导入项目"), {
                k: doc.get(k) for k in ("kind", "mode", "segments", "settings", "clips")
                if doc.get(k) is not None})
            pid = new["id"]
            # restore materials into the new project folder
            path_map: dict[str, str] = {}
            url_map: dict[str, str] = {}
            imported_files = 0
            allowed_subs = {"anchors", "inbox", "merged", "refs", "upscaled", "videos"}
            for a in assets:
                zname = str(a.get("zip") or "")
                if zname not in names:
                    continue
                sub = a.get("sub", "refs")
                if sub not in allowed_subs:
                    continue
                rel = str(a.get("rel") or "").replace("\\", "/")
                if not rel:
                    prefix = f"assets/{sub}/"
                    rel = zname[len(prefix):] if zname.startswith(prefix) else Path(zname).name
                parts = [x for x in rel.split("/") if x not in ("", ".")]
                if not parts or ".." in parts or any(":" in x for x in parts):
                    continue
                base = projects.asset_dir(pid, sub)
                dest = base.joinpath(*parts)
                try:
                    dest.resolve().relative_to(base.resolve())
                except (OSError, ValueError):
                    continue
                dest.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(zname) as src, dest.open("wb") as out:
                    shutil.copyfileobj(src, out)
                imported_files += 1
                norm_dest = str(dest).replace("\\", "/")
                orig = a.get("orig_path") or ""
                if orig:
                    path_map[orig] = norm_dest
                    alt = orig.replace("\\", "/")
                    path_map.setdefault(alt, norm_dest)
                    path_map.setdefault(alt.replace("/", "\\"), norm_dest)
                new_url = f"/pmedia/{pid}/{sub}/" + "/".join(quote(x) for x in parts)
                if a.get("url"):
                    url_map[a["url"]] = new_url
                if a.get("legacy"):
                    fname = Path(orig or zname).name
                    url_map.setdefault(f"/media/uploads/{fname}", new_url)
                    url_map.setdefault(f"/media/uploads/{quote(fname)}", new_url)
            old_folder = (projects.REG / old_pid).resolve().as_posix() if old_pid else ""
            new_folder = (projects.REG / pid).resolve().as_posix()

            def rewrite(obj):
                if isinstance(obj, dict):
                    return {k: rewrite(v) for k, v in obj.items()}
                if isinstance(obj, list):
                    return [rewrite(v) for v in obj]
                if isinstance(obj, str):
                    if obj in path_map:
                        return path_map[obj]
                    if obj in url_map:
                        return url_map[obj]
                    if old_folder and old_folder != new_folder and obj.startswith(old_folder + "/"):
                        return new_folder + obj[len(old_folder):]
                    if old_pid and old_pid != pid:
                        obj = obj.replace(f"/pmedia/{old_pid}/", f"/pmedia/{pid}/")
                    return obj
                return obj

            doc2 = rewrite({k: new.get(k) for k in ("kind", "mode", "segments", "settings", "clips")})
            # clear stale prep files (trimmed temp copies are not exported)
            def clear_prep(obj):
                if isinstance(obj, dict):
                    for k in ("prep_path", "prep_url"):
                        if k in obj:
                            obj[k] = None
                    for v in obj.values():
                        clear_prep(v)
                elif isinstance(obj, list):
                    for v in obj:
                        clear_prep(v)
            clear_prep(doc2)
            # clips referencing generated videos are not exported — keep only
            # entries whose file actually exists after import
            kept, dropped = [], 0
            for c in doc2.get("clips") or []:
                p = c.get("output_path") or ""
                if p and Path(p).exists():
                    kept.append(c)
                else:
                    dropped += 1
            doc2["clips"] = kept
            projects.update(pid, doc2)
            out = projects.get(pid) or new
            out["imported_dropped_clips"] = dropped
            out["imported_assets"] = len(assets)
            out["imported_files"] = imported_files
            return out
    finally:
        _cleanup_file(tmp)


@app.post("/api/projects/{pid}/render_chain")
def api_project_render_chain(pid: str):
    """Submit the whole storyboard as one tela shots job (native continuation)."""
    doc = projects.get(pid)
    if not doc:
        raise HTTPException(404, "project not found")
    segs = doc.get("segments") or []
    if not segs:
        raise HTTPException(400, "project has no segments")
    shots = [tela_client.build_shot_json(s) for s in segs]
    settings = doc.get("settings") or {}
    params: dict = {"shots": shots}
    for k in ("size", "frames", "seed", "audio", "prompt_neg", "step_cache", "spark", "knots"):
        if settings.get(k) not in (None, ""):
            params[k] = settings[k]
    job = jobs.create_job("render", f"整链 · {doc.get('name', pid)}", params)
    return job


# ------------------------------------------------------------------ jobs

@app.get("/api/jobs")
def api_jobs():
    return jobs.list_jobs()


@app.post("/api/jobs")
def api_job_create(body: dict):
    jtype = body.get("type")
    params = body.get("params") or {}
    title = body.get("title", "")
    if jtype == "render":
        if not params.get("prompt") and not params.get("shots"):
            raise HTTPException(400, "render job needs a prompt or shots")
        if not title:
            p0 = params.get("prompt", "")
            title = (p0[:24] + "…") if len(p0) > 24 else (p0 or "整链渲染")
    elif jtype == "image":
        if not params.get("prompt"):
            raise HTTPException(400, "image job needs a prompt")
        if not title:
            title = (params["prompt"][:24] + "…") if len(params["prompt"]) > 24 else "图片生成"
    elif jtype == "upscale":
        src = params.get("src", "")
        if not src or not Path(src).exists():
            raise HTTPException(400, f"upscale source missing: {src}")
        if not title:
            title = f"超分 {Path(src).stem} · {params.get('upscaler', 'relayvsr')}"
    elif jtype == "merge":
        if not params.get("clips"):
            raise HTTPException(400, "merge job needs clips")
        for c in params["clips"]:
            if not Path(c.get("path", "")).exists():
                raise HTTPException(400, f"clip missing: {c.get('path')}")
        if not title:
            title = f"合并 {len(params['clips'])} 段"
    elif jtype == "chain":
        steps = params.get("steps") or []
        if not steps:
            raise HTTPException(400, "chain job needs steps")
        for k, st0 in enumerate(steps):
            if not (st0.get("params") or {}).get("prompt"):
                raise HTTPException(400, f"chain step {k + 1} needs a prompt")
        if not title:
            title = f"一键生成 {len(steps)} 组"
    else:
        raise HTTPException(400, f"unknown job type: {jtype}")
    return jobs.create_job(jtype, title, params)


@app.get("/api/jobs/{jid}")
def api_job_get(jid: str):
    job = jobs.get_job(jid)
    if not job:
        raise HTTPException(404, "job not found")
    return job


@app.delete("/api/jobs/{jid}")
def api_job_cancel(jid: str):
    return jobs.cancel_job(jid)


@app.post("/api/jobs/{jid}/retry")
def api_job_retry(jid: str):
    res = jobs.retry_job(jid)
    if not res.get("id"):
        raise HTTPException(400, res.get("error", "retry failed"))
    return res


@app.delete("/api/jobs/{jid}/record")
def api_job_delete_record(jid: str, also_file: bool = False):
    return jobs.delete_record(jid, also_file=also_file)


@app.post("/api/jobs/clear_finished")
def api_jobs_clear_finished():
    return jobs.clear_finished()


@app.get("/api/jobs/{jid}/preview")
def api_job_preview(jid: str):
    job = jobs.get_job(jid)
    if not job or not job.get("engine_job_id"):
        raise HTTPException(404, "no live preview")
    png = tela_client.fetch_preview_png(job["engine_job_id"])
    if png is None:
        raise HTTPException(404, "preview not ready")
    return Response(content=png, media_type="image/png")


@app.get("/api/jobs/{jid}/events")
async def api_job_events(jid: str):
    q: pyqueue.Queue = pyqueue.Queue()

    def _cb(event: dict) -> None:
        q.put(event)

    jobs.subscribe(jid, _cb)

    async def gen():
        try:
            # initial snapshot
            job = jobs.get_job(jid)
            if job:
                yield f"data: {json.dumps({'job_id': jid, **{k: job[k] for k in ('status', 'progress', 'stage', 'preview_available')}})}\n\n"
            while True:
                try:
                    ev = await asyncio.to_thread(q.get, True, 15.0)
                    yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"
                    if ev.get("status") in ("done", "failed", "cancelled"):
                        break
                except pyqueue.Empty:
                    yield ": keepalive\n\n"
        finally:
            jobs.unsubscribe(jid, _cb)

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache",
                                      "X-Accel-Buffering": "no"})


# ------------------------------------------------------------------ library

@app.get("/api/library")
def api_library():
    out = []
    for j in jobs.list_jobs():
        if j.get("output_path"):
            out.append(j)
    return out


# ------------------------------------------------------------------ upload

@app.post("/api/upload")
async def api_upload(file: UploadFile = File(...), project_id: str = Form(""),
                     ref_kind: str = Form("")):
    import hashlib
    raw = await file.read()
    if len(raw) > 400 * 1024 * 1024:
        raise HTTPException(413, "file too large (400MB limit)")
    digest = hashlib.sha256(raw).hexdigest()
    name = config.ascii_safe_name(file.filename or "file.bin",
                                  prefix=str(int(time.time())))
    # project-aware storage: reference materials -> <project>/refs,
    # external clips -> <project>/inbox; otherwise the shared uploads dir
    dest_dir = None
    if project_id:
        try:
            from . import projects as _projects
            if _projects.get(project_id):
                dest_dir = _projects.asset_dir(project_id,
                                               "refs" if ref_kind != "clip" else "inbox")
        except Exception:
            dest_dir = None
    if dest_dir is None:
        dest_dir = config.UPLOADS_DIR

    # content-hash dedup: identical material already in this folder is reused
    for existing in dest_dir.glob(f"{digest[:16]}__*"):
        if existing.is_file():
            try:
                rel = existing.relative_to(config.PROJECTS_DIR)
                url = f"/pmedia/{rel.as_posix()}"
            except ValueError:
                rel = existing.relative_to(config.OUTPUTS)
                url = f"/media/{rel.as_posix()}"
            return {"path": str(existing).replace("\\", "/"), "url": url,
                    "name": existing.name, "size": existing.stat().st_size,
                    "deduped": True,
                    "is_video": existing.name.lower().endswith((".mp4", ".mov", ".mkv", ".webm"))}

    dest = dest_dir / f"{digest[:16]}__{name}"
    dest.write_bytes(raw)
    try:
        rel = dest.relative_to(config.OUTPUTS)
        url = f"/media/{rel.as_posix()}"
    except ValueError:
        # project folder assets live under projects/, mounted at /pmedia
        rel = dest.relative_to(config.PROJECTS_DIR)
        url = f"/pmedia/{rel.as_posix()}"
    return {"path": str(dest).replace("\\", "/"), "url": url, "name": dest.name,
            "size": len(raw), "deduped": False,
            "is_video": dest.name.lower().endswith((".mp4", ".mov", ".mkv", ".webm"))}


# ------------------------------------------------------------------ probes

@app.get("/api/probe_video")
def api_probe_video(path: str):
    if not Path(path).exists():
        raise HTTPException(404, "file not found")
    try:
        info = ffmpeg_ops.probe(path)
        # The reference video editor needs the exact frame count for its
        # frame-accurate dual-handle timeline. Packet counting is cheap.
        try:
            info["frames"] = ffmpeg_ops.video_frame_count(path)
        except Exception:
            info["frames"] = max(1, int(round(float(info.get("duration") or 0) *
                                               float(info.get("fps") or 24))))
        return info
    except ffmpeg_ops.FfmpegError as exc:
        raise HTTPException(400, str(exc))


@app.post("/api/prepare_ref")
def api_prepare_ref(body: dict):
    """Pre-process a reference (trim video/audio to [start,end), re-time fps).

    tela's ref syntax has no time-range modifier, so time trims are done here
    with ffmpeg and staged under ASCII names.
    """
    import time as _t
    src = body.get("path", "")
    if not src or not Path(src).exists():
        raise HTTPException(404, f"file not found: {src}")
    kind = body.get("kind", "video")
    start = body.get("start")
    end = body.get("end")
    fps = body.get("fps")
    include_audio = body.get("include_audio", True)
    if isinstance(include_audio, str):
        include_audio = include_audio.strip().lower() not in ("0", "false", "no", "off", "")
    else:
        include_audio = bool(include_audio)
    needs = ((start and start > 0) or end or
             (kind == "video" and fps and float(fps) != 24) or
             (kind == "video" and not include_audio))
    name = Path(src).stem
    safe = "".join(c if c.isascii() and (c.isalnum() or c in "_-") else "_" for c in name)[:48]
    suffix = ".wav" if kind == "audio" else ".mp4"
    dest = config.UPLOADS_DIR / f"prep_{int(_t.time())}_{safe}{suffix}"
    try:
        if kind == "audio":
            ffmpeg_ops.prepare_audio_ref(src, str(dest), start, end)
        else:
            ffmpeg_ops.prepare_video_ref(src, str(dest), start, end,
                                         float(fps) if (needs and fps) else None,
                                         include_audio=include_audio)
    except ffmpeg_ops.FfmpegError as exc:
        raise HTTPException(400, str(exc)[:400])
    url = f"/media/uploads/{dest.name}"
    return {"path": str(dest).replace("\\", "/"), "url": url, "name": dest.name}


@app.post("/api/open_folder")
def api_open_folder(body: dict):
    """Reveal a file (or open a folder) in Windows Explorer.
    body: {path} 或 {project_asset: [pid, kind]}（kind = refs|inbox|videos|merged，
    目录不存在时自动创建——用于"打开各组/合并输出文件夹"按钮）。"""
    import subprocess
    asset = body.get("project_asset")
    if asset:
        pid, kind = asset
        doc = projects.get(pid)
        if not doc:
            raise HTTPException(404, "project not found")
        if kind not in ("refs", "inbox", "videos", "merged", "upscaled"):
            raise HTTPException(400, "bad asset kind")
        p = projects.asset_dir(pid, kind)   # 不存在则创建
    else:
        p = Path(body.get("path", ""))
        if body.get("create") and not p.exists():
            try:
                p.mkdir(parents=True, exist_ok=True)
            except OSError as exc:
                raise HTTPException(400, f"cannot create folder: {exc}")
    if not p.exists():
        raise HTTPException(404, "path not found")
    try:
        if p.is_dir():
            subprocess.Popen(["explorer", str(p)])
        else:
            subprocess.Popen(["explorer", "/select,", str(p)])
        return {"ok": True, "path": str(p)}
    except Exception as exc:
        raise HTTPException(500, str(exc))


_pick_file_lock = threading.Lock()
_video_suffixes = {".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi", ".mts", ".m2ts"}


@app.post("/api/dialog/open_file")
def api_dialog_open_file(body: dict):
    """Open the Windows native file picker (Explorer-style dialog) for a video.

    The browser cannot read an absolute path from an <input type=file>. Since
    this app runs locally, a WinForms dialog run by the server can return the
    real path, letting the upscale picker browse folders, thumbnails, details,
    and modification dates just like Explorer. Returns {canceled:true} on X.
    """
    if not _pick_file_lock.acquire(blocking=False):
        raise HTTPException(409, "已有文件选择窗口正在打开")
    try:
        import os
        import subprocess
        script = Path(__file__).with_name("pick_file.ps1")
        initial = str(body.get("initial_dir") or "").strip()
        project_id = str(body.get("project_id") or "").strip()
        project_dir = config.PROJECTS_DIR / project_id if project_id else None
        if project_dir and not project_dir.is_dir():
            project_dir = None
        env = os.environ.copy()
        env["TELA_PICK_TITLE"] = "选择要超分的视频 — Ccc Studio"
        env["TELA_PICK_FILTER"] = ("视频文件 (*.mp4;*.mov;*.mkv;*.webm;*.m4v;*.avi;*.mts;*.m2ts)"
                                  "|*.mp4;*.mov;*.mkv;*.webm;*.m4v;*.avi;*.mts;*.m2ts"
                                  "|所有文件 (*.*)|*.*")
        # For upscale picks, default to the CURRENT PROJECT folder (so its
        # videos/, merged/, refs/ etc. are immediately visible). Only fall
        # back to the last source directory when no project is active.
        if project_dir:
            env["TELA_PICK_DIR"] = str(project_dir)
        elif initial and Path(initial).is_dir():
            env["TELA_PICK_DIR"] = str(Path(initial))
        try:
            proc = subprocess.run(
                ["powershell.exe", "-NoProfile", "-STA", "-NonInteractive",
                 "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass",
                 "-File", str(script)],
                env=env, capture_output=True, text=True, encoding="utf-8",
                errors="replace", timeout=600, creationflags=0x08000000,
            )
        except subprocess.TimeoutExpired:
            raise HTTPException(504, "文件选择窗口超时")
        if proc.returncode == 2:
            return {"ok": False, "canceled": True, "path": ""}
        if proc.returncode != 0:
            detail = (proc.stderr or proc.stdout or "").strip()[-600:]
            raise HTTPException(500, f"文件选择窗口失败: {detail}")
        if not proc.stdout.strip():
            return {"ok": False, "canceled": True, "path": ""}
        chosen = Path(proc.stdout.strip())
        if not chosen.is_file():
            raise HTTPException(400, f"所选文件不存在: {chosen}")
        if chosen.suffix.lower() not in _video_suffixes:
            raise HTTPException(400, "请选择视频文件（mp4/mov/mkv/webm/m4v/avi/mts/m2ts）")
        return {"ok": True, "canceled": False,
                "path": str(chosen).replace("\\", "/"), "name": chosen.name}
    finally:
        _pick_file_lock.release()


@app.get("/api/local_video_preview")
def api_local_video_preview(path: str):
    """Stream a user-chosen local video for the in-page A/B preview."""
    try:
        p = Path(path).expanduser().resolve(strict=True)
    except (OSError, RuntimeError):
        raise HTTPException(404, "file not found")
    if not p.is_file():
        raise HTTPException(404, "file not found")
    if p.suffix.lower() not in _video_suffixes:
        raise HTTPException(400, "not a video file")
    media_type = mimetypes.guess_type(str(p))[0] or "application/octet-stream"
    return FileResponse(str(p), media_type=media_type)


# ------------------------------------------------------------------ static

config.OUTPUTS.mkdir(parents=True, exist_ok=True)
config.PROJECTS_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/media", StaticFiles(directory=str(config.OUTPUTS)), name="media")
app.mount("/pmedia", StaticFiles(directory=str(config.PROJECTS_DIR)), name="pmedia")
app.mount("/", StaticFiles(directory=str(config.WEB_DIR), html=True), name="web")
