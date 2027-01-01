"""Tela H3 Studio — FastAPI backend entry point.

Run:  .venv/Scripts/python.exe -m uvicorn app.server.main:app --port <auto>
The backend manages the tela serve subprocess, a serial job queue, ffmpeg
editing pipelines and serves the WebUI static frontend.
"""
from __future__ import annotations

import asyncio
import json
import math
import mimetypes
import os
import queue as pyqueue
import re
import subprocess
import threading
import time
import uuid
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


# ------------------------------------------------ official model recipes (tela pull)
#
# `tela pull --list` / `tela pull <recipe> --offline` are official Tela 0.6.1
# maintenance commands. The recipe manifest is small and bundled with the
# engine, so read it directly for display; actual SHA256 verification and
# downloads always run through the official CLI in a worker thread.

_PULL_LOCK = threading.Lock()
_PULL_TASKS: dict[str, dict] = {}
_PULL_PROCS: dict[str, subprocess.Popen] = {}
_PULL_ACTIVE: str | None = None


def _pull_manifest() -> dict:
    # Tela supports a custom manifest through TELA_RECIPES; respect it here so
    # the manager always describes the same recipes the CLI would fetch.
    override = (os.environ.get("TELA_RECIPES") or "").strip()
    path = Path(override) if override else config.ENGINE_DIR / "presets" / "recipes.json"
    try:
        data = json.loads(path.read_text("utf-8"))
    except Exception as exc:
        raise HTTPException(500, f"无法读取 Tela 模型配方清单: {exc}") from exc
    if not isinstance(data.get("recipes"), dict):
        raise HTTPException(500, "Tela 模型配方清单格式无效")
    return data


def _pull_describe(data: dict) -> list[dict]:
    """Describe recipes and non-hashing local file status (size check only)."""
    models_dir = config.BUNDLED_MODELS
    out: list[dict] = []
    for name, rec in (data.get("recipes") or {}).items():
        rec = rec if isinstance(rec, dict) else {}
        components: list[dict] = []
        for comp in rec.get("components") or []:
            comp = comp if isinstance(comp, dict) else {}
            variants: list[dict] = []
            for v in comp.get("variants") or []:
                v = v if isinstance(v, dict) else {}
                dest = str(v.get("dest") or "")
                want = int(v.get("bytes") or 0)
                local_path = models_dir / dest
                exists = False
                size = 0
                try:
                    if dest and local_path.is_file():
                        exists = True
                        size = local_path.stat().st_size
                except OSError:
                    exists, size = False, 0
                variants.append({
                    "format": v.get("format"),
                    "bytes": want,
                    "repo": v.get("repo"),
                    "path": v.get("path"),
                    "dest": dest,
                    "sha256": v.get("sha256"),
                    "rev": v.get("rev"),
                    "local": {
                        "exists": exists,
                        "bytes": size,
                        "size_ok": bool(exists and want and size == want),
                    },
                })
            components.append({
                "name": comp.get("name"),
                "default": comp.get("default"),
                "auto": comp.get("auto") or {},
                "variants": variants,
            })
        license_info = rec.get("license") if isinstance(rec.get("license"), dict) else {}
        out.append({
            "name": name,
            "description": rec.get("description") or "",
            "license": {
                "name": license_info.get("name") or "",
                "url": license_info.get("url") or "",
            },
            "components": components,
        })
    return out


def _pull_snapshot(tid: str) -> dict | None:
    with _PULL_LOCK:
        task = _PULL_TASKS.get(tid)
        if not task:
            return None
        return {
            "id": tid,
            "recipe": task["recipe"],
            "mode": task["mode"],
            "quant": dict(task["quant"]),
            "status": task["status"],
            "started_at": task["started_at"],
            "finished_at": task.get("finished_at"),
            "returncode": task.get("returncode"),
            "error": task.get("error") or "",
            "cancel_requested": bool(task.get("cancel_requested")),
            "command": list(task.get("cmd") or []),
            "log": list(task.get("log") or []),
        }


def _pull_worker(tid: str, cmd: list[str], env: dict) -> None:
    global _PULL_ACTIVE
    try:
        proc = subprocess.Popen(
            cmd, cwd=str(config.WORKSPACE), env=env,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            text=True, encoding="utf-8", errors="replace", bufsize=1,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        with _PULL_LOCK:
            _PULL_PROCS[tid] = proc
            task = _PULL_TASKS.get(tid)
            cancel_now = bool(task and task.get("cancel_requested"))
        if cancel_now:
            try:
                proc.terminate()
            except Exception:
                pass
        if proc.stdout is not None:
            for raw in proc.stdout:
                line = raw.rstrip("\r\n")
                if not line:
                    continue
                with _PULL_LOCK:
                    task = _PULL_TASKS.get(tid)
                    if task is not None:
                        task["log"].append(line[:2000])
                        if len(task["log"]) > 2000:
                            del task["log"][:len(task["log"]) - 2000]
        rc = proc.wait()
        with _PULL_LOCK:
            task = _PULL_TASKS.get(tid)
            if task is not None:
                task["returncode"] = rc
                task["finished_at"] = time.time()
                if task.get("cancel_requested"):
                    task["status"] = "cancelled"
                    task["error"] = "已取消"
                elif rc == 0:
                    task["status"] = "done"
                    task["error"] = ""
                else:
                    task["status"] = "error"
                    task["error"] = f"tela pull 退出码 {rc}"
    except Exception as exc:
        with _PULL_LOCK:
            task = _PULL_TASKS.get(tid)
            if task is not None and task.get("status") == "running":
                task["status"] = "error"
                task["error"] = f"无法运行 tela pull: {exc}"
                task["finished_at"] = time.time()
    finally:
        with _PULL_LOCK:
            _PULL_PROCS.pop(tid, None)
            if _PULL_ACTIVE == tid:
                _PULL_ACTIVE = None


def _pull_start(body: dict, offline: bool) -> dict:
    global _PULL_ACTIVE
    data = _pull_manifest()
    name = str(body.get("recipe") or "").strip()
    recipes = data.get("recipes") or {}
    if not name or name not in recipes:
        raise HTTPException(404, f"未知的 Tela 模型配方: {name}")
    rec = recipes[name] if isinstance(recipes[name], dict) else {}
    quant_raw = body.get("quant") or {}
    if not isinstance(quant_raw, dict):
        raise HTTPException(400, "quant 必须是 {组件: 格式} 对象")
    components = rec.get("components") or []
    comp_names = {str(c.get("name")) for c in components if isinstance(c, dict)}
    unknown = [str(k) for k in quant_raw if str(k) not in comp_names]
    if unknown:
        raise HTTPException(400, f"未知模型组件: {', '.join(unknown)}")
    selection: dict[str, str] = {}
    for comp in components:
        if not isinstance(comp, dict):
            continue
        cname = str(comp.get("name") or "")
        fmts = {str(v.get("format")) for v in (comp.get("variants") or []) if isinstance(v, dict)}
        fmt = str(quant_raw.get(cname) or comp.get("default") or "")
        if fmt not in fmts:
            raise HTTPException(400, f"组件 {cname} 不支持格式 {fmt}（可选: {', '.join(sorted(fmts))}）")
        selection[cname] = fmt
    if not offline and body.get("confirm") is not True:
        raise HTTPException(400, "下载会写入模型目录并可能占用数十 GB，需要 confirm=true 明确确认")
    with _PULL_LOCK:
        if _PULL_ACTIVE:
            raise HTTPException(409, "已有模型校验或下载任务在运行，请等待完成或先取消")
        tid = uuid.uuid4().hex[:10]
        cmd = [str(config.ENGINE_EXE), "pull", name, "--yes", "--models", str(config.BUNDLED_MODELS)]
        for cname, fmt in selection.items():
            cmd += ["--quant", f"{cname}={fmt}"]
        if offline:
            cmd.append("--offline")
        env = config.engine_env()
        if offline:
            env["TELA_OFFLINE"] = "1"
        _PULL_TASKS[tid] = {
            "recipe": name,
            "mode": "verify" if offline else "fetch",
            "quant": selection,
            "status": "running",
            "started_at": time.time(),
            "finished_at": None,
            "returncode": None,
            "error": "",
            "cancel_requested": False,
            "cmd": cmd,
            "log": [],
        }
        _PULL_ACTIVE = tid
        threading.Thread(target=_pull_worker, args=(tid, cmd, env), daemon=True,
                         name=f"tela-pull-{tid}").start()
    return _pull_snapshot(tid) or {}


@app.get("/api/models/pull")
def api_models_pull():
    data = _pull_manifest()
    with _PULL_LOCK:
        active_id = _PULL_ACTIVE
    return {
        "models_dir": str(config.BUNDLED_MODELS),
        "recipes": _pull_describe(data),
        "active_task": _pull_snapshot(active_id) if active_id else None,
    }


@app.post("/api/models/pull/verify")
def api_models_pull_verify(body: dict):
    return _pull_start(body or {}, offline=True)


@app.post("/api/models/pull/fetch")
def api_models_pull_fetch(body: dict):
    return _pull_start(body or {}, offline=False)


@app.get("/api/models/pull/task/{tid}")
def api_models_pull_task(tid: str):
    snap = _pull_snapshot(tid)
    if not snap:
        raise HTTPException(404, f"未找到模型任务: {tid}")
    return snap


@app.post("/api/models/pull/cancel")
def api_models_pull_cancel(body: dict):
    tid = str((body or {}).get("id") or "")
    with _PULL_LOCK:
        task = _PULL_TASKS.get(tid)
        if not task:
            raise HTTPException(404, f"未找到模型任务: {tid}")
        if task.get("status") == "running":
            task["cancel_requested"] = True
            proc = _PULL_PROCS.get(tid)
            if proc is not None:
                try:
                    proc.terminate()
                except Exception:
                    pass
    return _pull_snapshot(tid) or {}


# ------------------------------------------------------- official quantize (tela quantize)

_QUANTIZE_FORMATS = ("int4", "nvfp4")


def _quantize_base_name(src: Path) -> str:
    if src.name.lower() == "model.safetensors" and src.parent.parent.name.lower() == "text_encoders":
        base = src.parent.name
    else:
        base = src.stem
    base = re.sub(r"[^A-Za-z0-9._-]+", "_", base).strip("._-")
    return base or "quantized"


def _quantize_suggested_name(src: Path, out_dir: Path, fmt: str) -> str:
    base = _quantize_base_name(src)
    name = f"{base}_{fmt}.safetensors"
    n = 2
    while (out_dir / name).exists():
        name = f"{base}_{fmt}_{n}.safetensors"
        n += 1
    return name


@app.get("/api/models/quantize")
def api_models_quantize_options():
    """List raw checkpoints that `tela quantize` can bake, plus suggested outputs."""
    models_dir = config.BUNDLED_MODELS
    sources: list[dict] = []
    for kind, folder in (("diffusion", "diffusion_models"), ("text_encoder", "text_encoders")):
        root = models_dir / folder
        if not root.is_dir():
            continue
        try:
            candidates = sorted(root.rglob("*.safetensors"))
        except OSError:
            continue
        for p in candidates:
            if not p.is_file():
                continue
            low = p.name.lower()
            if re.match(r".*-\d{5}-of-\d{5}\.safetensors$", low):
                continue
            if any(tok in low for tok in ("_int4", "-int4", "nvfp4", "w4a8", "w4a4")):
                continue
            try:
                size = p.stat().st_size
                rel = p.relative_to(models_dir).as_posix()
            except (OSError, ValueError):
                continue
            sources.append({
                "path": str(p),
                "name": p.name,
                "rel": rel,
                "kind": kind,
                "bytes": size,
                "output_dir": str(root),
                "suggestions": {fmt: _quantize_suggested_name(p, root, fmt) for fmt in _QUANTIZE_FORMATS},
            })
    return {
        "models_dir": str(models_dir),
        "formats": list(_QUANTIZE_FORMATS),
        "sources": sources,
        "hessians": jobs.list_hessian_captures(),
    }


@app.get("/api/refmods")
def api_refmods():
    """List native Tela RefMods from the writable bundle and the ComfyUI fallback."""
    cfg = config.load_config()
    items: list[dict] = []
    seen: set[str] = set()
    dirs = [config.BUNDLED_MODELS / "refmods"]
    comfy = str(cfg.get("comfyui_models_dir") or "")
    if comfy:
        dirs.append(Path(comfy) / "refmods")
    for d in dirs:
        if not d.is_dir():
            continue
        for p in sorted(d.glob("*.safetensors")):
            if p.stem in seen:
                continue
            seen.add(p.stem)
            meta = {}
            side = p.with_suffix(".json")
            if side.is_file():
                try:
                    meta = json.loads(side.read_text("utf-8"))
                except (OSError, ValueError):
                    meta = {}
            items.append({
                "id": p.stem,
                "name": meta.get("name") or p.stem,
                "concept": meta.get("concept") or "",
                "description": meta.get("description") or "",
                "retention": meta.get("retention") or "",
                "dtype": meta.get("dtype") or "",
                "size": meta.get("size") or "",
                "mask": meta.get("mask") or "",
                "path": str(p).replace("\\", "/"),
                "size_mb": round(p.stat().st_size / (1024 * 1024), 2),
            })
    return {"items": items}


@app.get("/api/upscale/models")
def api_upscale_models():
    """Check the shipped Tela upscalers and their matching VAEs before offering
    them in the Project Studio comparison dialog."""
    cfg = config.load_config()
    specs = [
        ("relayvsr", "RelayVSR x2"),
        ("relayvsr-x4", "RelayVSR x4"),
        ("seedvr2", "SeedVR2 3B"),
        ("seedvr2-7b", "SeedVR2 7B"),
    ]
    items = []
    missing_variants = []
    for value, label in specs:
        model, vae = ffmpeg_ops.find_upscale_assets(value, cfg.get("comfyui_models_dir", ""))
        model_ok = bool(model and model.is_file() and model.stat().st_size > 1024 * 1024)
        vae_ok = bool(vae and vae.is_file() and vae.stat().st_size > 1024 * 1024)
        ready = model_ok and vae_ok
        if not ready:
            missing_variants.append(label)
        items.append({
            "value": value, "label": label, "ready": ready,
            "model_ok": model_ok, "vae_ok": vae_ok,
            "model_file": model.name if model else "",
            "vae_file": vae.name if vae else "",
            "model_mb": round(model.stat().st_size / 1048576) if model_ok else 0,
            "missing_note": "" if ready else f"{label}（模型或配套 VAE 未就绪）",
        })
    return {"items": items, "missing_variants": missing_variants}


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


@app.get("/api/projects/{pid}/latents")
def api_project_latents(pid: str):
    """List project latent files and Ccc early-stop handoff metadata."""
    if not projects.get(pid):
        raise HTTPException(404, "project not found")
    return {"items": jobs.list_latents(pid)}


@app.get("/api/projects/{pid}/requests")
def api_project_requests(pid: str):
    """List Ccc Request snapshots (`--save-request`) for a project."""
    if not projects.get(pid):
        raise HTTPException(404, "project not found")
    return {"items": jobs.list_requests(pid)}


@app.get("/api/projects/{pid}/images")
def api_project_images(pid: str):
    """List generated stills in the project's images/ folder."""
    if not projects.get(pid):
        raise HTTPException(404, "project not found")
    from urllib.parse import quote
    folder = projects._folder(pid) / "images"
    if not folder.is_dir():
        return {"items": []}
    norm = lambda p: str(Path(p).resolve()).replace("\\", "/").lower()
    titles = {}
    for j in jobs.list_jobs():
        if j.get("status") != "done" or not j.get("output_path"):
            continue
        pp = j.get("params") or {}
        if pp.get("project_id") == pid or pp.get("output_project_id") == pid:
            for out_path in (j.get("outputs") or [j["output_path"]]):
                if out_path:
                    titles[norm(out_path)] = j.get("title") or titles.get(norm(out_path), "")
    items = []
    for f in folder.iterdir():
        if not f.is_file() or f.suffix.lower() not in (".png", ".jpg", ".jpeg", ".webp"):
            continue
        try:
            fp = f.resolve()
            st = fp.stat()
            rel = fp.relative_to(config.PROJECTS_DIR.resolve()).as_posix()
        except (OSError, ValueError):
            continue
        items.append({
            "name": f.name,
            "title": titles.get(norm(fp)) or f.stem,
            "path": str(fp).replace("\\", "/"),
            "url": "/pmedia/" + quote(rel),
            "size": st.st_size,
            "mtime": st.st_mtime,
        })
    items.sort(key=lambda x: x.get("mtime") or 0, reverse=True)
    return {"items": items}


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
            for out_path in (j.get("outputs") or [j["output_path"]]):
                if out_path:
                    titles[norm(out_path)] = j.get("title") or titles.get(norm(out_path), "")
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
        if params.get("tela_from_source"):
            source = str(params.get("tela_from_source") or "")
            if not source or not Path(source).is_file():
                raise HTTPException(400, f"metadata source missing: {source}")
            if Path(source).suffix.lower() not in (".mp4", ".json"):
                raise HTTPException(400, "视频元数据源必须是带 Tela metadata 的 .mp4 或 RenderSpec .json 侧车")
        if not title:
            p0 = params.get("prompt", "")
            title = (p0[:24] + "…") if len(p0) > 24 else (p0 or "整链渲染")
    elif jtype == "image":
        if params.get("tela_from_source"):
            source = str(params.get("tela_from_source") or "")
            if not source or not Path(source).is_file():
                raise HTTPException(400, f"metadata source missing: {source}")
            if Path(source).suffix.lower() not in (".png", ".jpg", ".jpeg", ".webp", ".json"):
                raise HTTPException(400, "图片元数据源必须是带 Tela metadata 的 .png/.jpg/.jpeg/.webp 或 RenderSpec .json 侧车")
            if params.get("tela_from_frames") not in (None, ""):
                raise HTTPException(400, "图片元数据再创作不支持帧数覆盖")
        elif not params.get("prompt"):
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
    elif jtype == "preview":
        if not params.get("clips"):
            raise HTTPException(400, "preview job needs clips")
        for c in params["clips"]:
            if not Path(c.get("path", "")).exists():
                raise HTTPException(400, f"clip missing: {c.get('path')}")
        for extra in list(params.get("overlays") or []) + list(params.get("audio_tracks") or []):
            if not Path(str(extra.get("path", ""))).exists():
                raise HTTPException(400, f"extra track media missing: {extra.get('path')}")
        if not title:
            title = f"精确预览 {len(params['clips'])} 段"
    elif jtype == "chain":
        steps = params.get("steps") or []
        if not steps:
            raise HTTPException(400, "chain job needs steps")
        for k, st0 in enumerate(steps):
            if not (st0.get("params") or {}).get("prompt"):
                raise HTTPException(400, f"chain step {k + 1} needs a prompt")
        if not title:
            title = f"一键生成 {len(steps)} 组"
    elif jtype == "refmod":
        sources = params.get("sources") or []
        if not sources:
            raise HTTPException(400, "refmod job needs at least one source")
        for src in sources:
            sp = src.get("path") if isinstance(src, dict) else src
            if not sp or not Path(str(sp)).is_file():
                raise HTTPException(400, f"refmod source missing: {sp}")
        mask = str(params.get("mask") or "").strip()
        if mask and not Path(mask).is_file():
            raise HTTPException(400, f"refmod mask missing: {mask}")
        if not title:
            title = f"RefMod · {params.get('name') or params.get('refmod_name') or ''}".strip(" ·")
    elif jtype == "quantize":
        source = str(params.get("quantize_source") or "").strip()
        src = Path(source)
        if not source or not src.is_file():
            raise HTTPException(400, f"quantize source missing: {source}")
        if src.suffix.lower() != ".safetensors":
            raise HTTPException(400, "quantize source must be a .safetensors file")
        fmt = str(params.get("quantize_format") or "").lower()
        if fmt not in _QUANTIZE_FORMATS:
            raise HTTPException(400, f"quantize format must be int4 or nvfp4: {fmt}")
        allowed_dirs = {
            (config.BUNDLED_MODELS / "text_encoders").resolve(),
            (config.BUNDLED_MODELS / "diffusion_models").resolve(),
        }
        try:
            out_dir = Path(str(params.get("quantize_output_dir") or "")).resolve()
        except Exception as exc:
            raise HTTPException(400, f"quantize output dir invalid: {exc}") from exc
        if out_dir not in allowed_dirs:
            raise HTTPException(400, "量化输出目录必须是 models/text_encoders 或 models/diffusion_models")
        name = str(params.get("quantize_output_name") or "").strip()
        if not name:
            name = _quantize_suggested_name(src, out_dir, fmt)
        if not re.match(r"^[A-Za-z0-9._-]+\.safetensors$", name):
            raise HTTPException(400, "量化输出文件名只允许字母、数字、点、下划线、连字符，并以 .safetensors 结尾")
        target = out_dir / name
        if target.exists():
            raise HTTPException(409, f"量化输出文件已存在: {target.name}")
        for old_job in jobs.list_jobs():
            if old_job.get("type") != "quantize" or old_job.get("status") not in ("queued", "running", "postprocess"):
                continue
            old_p = old_job.get("params") or {}
            if old_p.get("quantize_output_name") != name:
                continue
            try:
                old_dir = Path(str(old_p.get("quantize_output_dir") or "")).resolve()
            except Exception:
                continue
            if old_dir == out_dir:
                raise HTTPException(409, f"已有相同输出文件的量化任务在队列中: {name}")
        had = str(params.get("quantize_hadamard") or "").strip().lower()
        if had and had not in ("none", "16"):
            raise HTTPException(400, "quantize hadamard 只能是 none 或 16")
        if had:
            params["quantize_hadamard"] = had
        av = params.get("quantize_av_lambda")
        if av not in (None, ""):
            try:
                avf = float(av)
            except (TypeError, ValueError) as exc:
                raise HTTPException(400, "quantize av-lambda 需要是数字") from exc
            if not math.isfinite(avf) or avf < 0:
                raise HTTPException(400, "quantize av-lambda 需要是非负有限数字")
            params["quantize_av_lambda"] = avf
        keep = str(params.get("quantize_keep_int8_blocks") or "").strip()
        if keep and not re.match(r"^\d+(?:,\d+)*$", keep):
            raise HTTPException(400, "keep-int8-blocks 需要是逗号分隔的块编号，例如 0,3,7")
        if keep:
            params["quantize_keep_int8_blocks"] = keep
        for key, label, want_dir in (("quantize_act_scales", "act-scales", False),
                                     ("quantize_hessians", "hessians", True)):
            raw = str(params.get(key) or "").strip()
            if raw:
                qp = Path(raw)
                if want_dir and not qp.is_dir():
                    raise HTTPException(400, f"{label} 目录不存在: {raw}")
                if not want_dir and not qp.is_file():
                    raise HTTPException(400, f"{label} 文件不存在: {raw}")
                params[key] = str(qp)
                if want_dir:
                    if not jobs._hessian_manifest_groups(qp):
                        raise HTTPException(400, f"hessians 目录没有完整 manifest: {raw}")
                    side = qp / "ccc-hessian.json"
                    if side.is_file():
                        try:
                            hmeta = json.loads(side.read_text("utf-8"))
                        except (OSError, ValueError) as exc:
                            raise HTTPException(400, f"hessian 侧车无法读取: {raw}") from exc
                        hsrc = str((hmeta or {}).get("source") or "").strip()
                        if hsrc:
                            try:
                                same = os.path.normcase(str(Path(hsrc).resolve())) == os.path.normcase(str(src.resolve()))
                            except OSError:
                                same = False
                            if not same:
                                raise HTTPException(
                                    400,
                                    "hessian 必须来自当前量化源 checkpoint（不允许跨微调/模型迁移校准数据）",
                                )
        lora = str(params.get("quantize_lora") or "").strip()
        if lora:
            params["quantize_lora"] = lora
        params["quantize_source"] = str(src)
        params["quantize_format"] = fmt
        params["quantize_output_dir"] = str(out_dir)
        params["quantize_output_name"] = name
        params.pop("output_dir", None)
        if not title:
            title = f"量化烘焙 · {src.name} → {name}"
    elif jtype == "hessian":
        source = str(params.get("hessian_source") or "").strip()
        src = Path(source)
        if not source or not src.is_file():
            raise HTTPException(400, f"hessian source missing: {source}")
        if src.suffix.lower() != ".safetensors":
            raise HTTPException(400, "hessian source must be a .safetensors file")
        try:
            spec = jobs.hessian_source_profile(src)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        raw_prompts = params.get("hessian_prompts")
        if isinstance(raw_prompts, (list, tuple)) and raw_prompts:
            prompts = [str(p or "").strip() for p in raw_prompts]
        else:
            prompts = [str(params.get("hessian_prompt") or "").strip()]
        prompts = [p for p in prompts if p]
        if not prompts:
            raise HTTPException(400, "hessian capture needs at least one prompt")
        if len(prompts) > 16:
            raise HTTPException(400, "hessian capture supports at most 16 prompts per job")
        if any(p.startswith("@") for p in prompts):
            raise HTTPException(400, "hessian prompt 不能以 @ 开头（Tela 会当作 prompt 文件）")
        prompt = prompts[0]
        try:
            hessian_steps = int(params.get("hessian_steps") or spec["steps"])
        except (TypeError, ValueError) as exc:
            raise HTTPException(400, "hessian steps 需要是整数") from exc
        if hessian_steps < 1 or hessian_steps > spec["steps"]:
            raise HTTPException(400, f"hessian steps 需在 1..{spec['steps']} 之间")
        size = str(params.get("hessian_size") or ("1024x1024" if spec["kind"] == "image" else "768x768")).strip()
        if not re.match(r"^(?:\d+x\d+|\d+(?:\.\d+)?mp)$", size, re.I):
            raise HTTPException(400, "hessian size 需为 WxH（32 的倍数）或 Xmp")
        if "x" in size.lower() and "mp" not in size.lower():
            try:
                w, h = (int(v) for v in size.lower().split("x", 1))
            except (TypeError, ValueError) as exc:
                raise HTTPException(400, "hessian size WxH 无效") from exc
            if w < 320 or h < 320 or w % 32 or h % 32:
                raise HTTPException(400, "hessian size 的宽高需 ≥320 且为 32 的倍数")
        if spec["kind"] == "image":
            frames = 1
        else:
            try:
                frames = int(params.get("hessian_frames") or spec["frames"])
            except (TypeError, ValueError) as exc:
                raise HTTPException(400, "hessian frames 需要是整数") from exc
            if frames < 1 or frames > 121:
                raise HTTPException(400, "hessian frames 需在 1..121 之间")
        try:
            seed = int(params.get("hessian_seed", -1))
        except (TypeError, ValueError) as exc:
            raise HTTPException(400, "hessian seed 需要是整数") from exc
        if seed != -1 and seed < 1:
            raise HTTPException(400, "hessian seed 需为 >=1 的固定种子或 -1 随机")
        params["hessian_source"] = str(src.resolve())
        params["hessian_prompt"] = prompt
        params["hessian_prompts"] = prompts
        params["hessian_steps"] = hessian_steps
        params["hessian_size"] = size
        params["hessian_seed"] = seed
        params["hessian_frames"] = frames
        params.pop("output_dir", None)
        if not title:
            title = (f"Hessian 采集 · {len(prompts)} 条 · {src.name}" if len(prompts) > 1
                     else f"Hessian 采集 · {src.name}")
    elif jtype == "guides":
        pid = str(params.get("project_id") or "").strip()
        if not pid or not projects.get(pid):
            raise HTTPException(400, "批量 Guide 需要有效的项目 ID（输出写入项目 videos/）")
        raw_guides = params.get("batch_guides") or []
        if not isinstance(raw_guides, (list, tuple)) or not raw_guides:
            raise HTTPException(400, "批量 Guide 至少需要一个 guide 视频")
        guides: list[str] = []
        seen: set[str] = set()
        for raw in raw_guides:
            p = Path(str(raw))
            if not p.is_file():
                raise HTTPException(400, f"Guide 视频不存在: {raw}")
            if p.suffix.lower() not in jobs._BATCH_VIDEO_EXTS:
                raise HTTPException(400, f"Guide 必须是视频文件: {p.name}")
            key = str(p.resolve()).lower()
            if key not in seen:
                seen.add(key)
                guides.append(str(p.resolve()))
        params["project_id"] = pid
        params["batch_guides"] = guides
        if not params.get("prompt"):
            raise HTTPException(400, "批量 Guide 需要提示词")
        err = jobs.validate_batch_guides_params(params)
        if err:
            raise HTTPException(400, err)
        params["preview"] = "off"
        params.pop("output_dir", None)
        if not title:
            title = f"批量 Guide · {len(guides)} 个视频"
    elif jtype == "latent":
        mode = str(params.get("latent_mode") or "export").strip().lower()
        if mode not in ("export", "stop", "resume", "decode", "request"):
            raise HTTPException(400, f"unknown latent mode: {mode}")
        if mode in ("export", "stop"):
            if not params.get("prompt"):
                raise HTTPException(400, "latent export needs a prompt")
            if not title:
                title = ("导出完整 latent" if mode == "export" else "早停 latent") + " · " + str(params.get("prompt"))[:20]
        elif mode == "request":
            rp = str(params.get("request_path") or "")
            if not rp or not Path(rp).is_file():
                raise HTTPException(400, f"request source missing: {rp}")
            if Path(rp).suffix.lower() != ".safetensors":
                raise HTTPException(400, "request source must be a .safetensors file")
            if not title:
                title = "Request 重采样 · " + Path(rp).stem
        else:
            lp = str(params.get("latent_path") or "")
            if not lp or not Path(lp).is_file():
                raise HTTPException(400, f"latent source missing: {lp}")
            if Path(lp).suffix.lower() != ".safetensors":
                raise HTTPException(400, "latent source must be a .safetensors file")
            if not title:
                title = ("续跑 latent" if mode == "resume" else "解码 latent") + " · " + Path(lp).stem
    else:
        raise HTTPException(400, f"unknown job type: {jtype}")
    return jobs.create_job(jtype, title, params)


@app.post("/api/tela_from/inspect")
def api_tela_from_inspect(body: dict):
    """Validate a Tela metadata file (video/image/JSON sidecar) and return its RenderSpec."""
    source = str(body.get("path") or "")
    p = Path(source)
    if not source or not p.is_file():
        raise HTTPException(404, f"metadata source missing: {source}")
    if p.suffix.lower() not in (".mp4", ".png", ".jpg", ".jpeg", ".webp", ".json"):
        raise HTTPException(400, "目前支持带 Tela metadata 的 .mp4/.png/.jpg/.jpeg/.webp 或 RenderSpec .json 侧车")
    cfg = config.load_config()
    cmd = [str(config.ENGINE_EXE), "render", "--from", str(p), "--dry-run"]
    try:
        r = subprocess.run(
            cmd, cwd=str(config.WORKSPACE), env=config.engine_env(cfg),
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=120, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except subprocess.TimeoutExpired as exc:
        raise HTTPException(400, f"Tela 读取元数据超时: {exc}") from exc
    except Exception as exc:
        raise HTTPException(400, f"无法运行 Tela 读取元数据: {exc}") from exc
    out = r.stdout or ""
    if r.returncode != 0:
        detail = ((r.stderr or "") + "\n" + out).strip()[-1200:]
        raise HTTPException(400, f"Tela 无法读取元数据（rc={r.returncode}）: {detail}")
    a, b = out.find("{"), out.rfind("}")
    if a < 0 or b <= a:
        raise HTTPException(400, f"Tela dry-run 没有返回 JSON: {out[-800:]}")
    try:
        spec = json.loads(out[a:b + 1])
    except Exception as exc:
        raise HTTPException(400, f"Tela dry-run JSON 解析失败: {exc}") from exc
    return {"spec": spec}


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
def api_probe_video(path: str, fps: float | None = None):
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
        if fps and fps > 0:
            try:
                info["normalized_fps"] = float(fps)
                info["normalized_frames"] = ffmpeg_ops._normalized_frame_count(
                    path, info, float(fps),
                    int(info.get("width") or 0), int(info.get("height") or 0))
            except Exception:
                info["normalized_frames"] = max(1, int(round(
                    float(info.get("duration") or 0) * float(fps))))
        return info
    except ffmpeg_ops.FfmpegError as exc:
        raise HTTPException(400, str(exc))


@app.post("/api/convert_image")
def api_convert_image(body: dict):
    """Convert an uploaded still image into a short MP4 for the timeline."""
    src = str(body.get("path") or "")
    if not src or not Path(src).exists():
        raise HTTPException(404, "image file not found")
    pid = str(body.get("project_id") or "")
    dest_dir = None
    if pid:
        try:
            if projects.get(pid):
                dest_dir = projects.asset_dir(pid, "inbox")
        except Exception:
            dest_dir = None
    if dest_dir is None:
        dest_dir = config.UPLOADS_DIR
    dest_dir.mkdir(parents=True, exist_ok=True)
    dst = dest_dir / f"{Path(src).stem}__still_{uuid.uuid4().hex[:6]}.mp4"
    try:
        out = ffmpeg_ops.convert_image_to_video(
            src, str(dst), duration=float(body.get("duration") or 5.0),
            fps=int(body.get("fps") or 24),
        )
    except ffmpeg_ops.FfmpegError as exc:
        raise HTTPException(400, str(exc))
    try:
        rel = Path(out).relative_to(config.PROJECTS_DIR)
        url = f"/pmedia/{rel.as_posix()}"
    except ValueError:
        try:
            rel = Path(out).relative_to(config.OUTPUTS)
            url = f"/media/{rel.as_posix()}"
        except ValueError:
            url = ""
    return {"path": out.replace("\\", "/"), "url": url, "duration": float(body.get("duration") or 5.0)}


@app.post("/api/clip_derive")
def api_clip_derive(body: dict):
    """Create an edited derivative of a clip (strip audio/mirror/reverse/freeze)."""
    src = str(body.get("path") or "")
    if not src or not Path(src).is_file():
        raise HTTPException(404, "clip source not found")
    operation = str(body.get("operation") or "").strip().lower()
    if operation not in ("strip_audio", "mirror", "reverse", "freeze"):
        raise HTTPException(400, f"unknown clip operation: {operation}")
    pid = str(body.get("project_id") or "")
    dest_dir = None
    if pid:
        try:
            if projects.get(pid):
                dest_dir = projects.asset_dir(pid, "derived")
        except Exception:
            dest_dir = None
    if dest_dir is None:
        dest_dir = config.UPLOADS_DIR
    dest_dir.mkdir(parents=True, exist_ok=True)
    dst = dest_dir / f"derive_{operation}_{uuid.uuid4().hex[:10]}.mp4"
    raw_end = body.get("trim_end")
    trim_end = None if raw_end in (None, "") else float(raw_end)
    try:
        out = ffmpeg_ops.derive_clip(
            src, str(dst), operation,
            trim_start=float(body.get("trim_start") or 0.0),
            trim_end=trim_end,
            time=float(body.get("time") or 0.0),
            duration=float(body.get("duration") or 3.0),
            fps=int(body.get("fps") or 24),
        )
    except ffmpeg_ops.FfmpegError as exc:
        raise HTTPException(400, str(exc))
    try:
        info = ffmpeg_ops.probe(out)
    except Exception:
        info = {}
    try:
        rel = Path(out).relative_to(config.PROJECTS_DIR)
        url = f"/pmedia/{rel.as_posix()}"
    except ValueError:
        try:
            rel = Path(out).relative_to(config.OUTPUTS)
            url = f"/media/{rel.as_posix()}"
        except ValueError:
            url = ""
    return {
        "path": out.replace("\\", "/"),
        "url": url,
        "operation": operation,
        "duration": float(info.get("duration") or 0.0),
        "has_audio": bool(info.get("has_audio")),
        "width": int(info.get("width") or 0),
        "height": int(info.get("height") or 0),
        "fps": float(info.get("fps") or 0.0),
    }


@app.post("/api/clip_adjust")
def api_clip_adjust(body: dict):
    """Render a clip with adjustment-panel values baked into a derived file."""
    src = str(body.get("path") or "")
    if not src or not Path(src).is_file():
        raise HTTPException(404, "clip source not found")
    adjust = body.get("adjust") if isinstance(body.get("adjust"), dict) else {}
    media = str(body.get("media") or "video").strip().lower()
    if media not in ("video", "audio"):
        raise HTTPException(400, f"unknown adjust media: {media}")
    raw_bake = body.get("bake_geometry", True)
    if isinstance(raw_bake, str):
        bake_geometry = raw_bake.strip().lower() not in ("0", "false", "no", "off", "")
    else:
        bake_geometry = bool(raw_bake)
    pid = str(body.get("project_id") or "")
    dest_dir = None
    if pid:
        try:
            if projects.get(pid):
                dest_dir = projects.asset_dir(pid, "derived")
        except Exception:
            dest_dir = None
    if dest_dir is None:
        dest_dir = config.UPLOADS_DIR
    dest_dir.mkdir(parents=True, exist_ok=True)
    ext = "m4a" if media == "audio" else "mp4"
    dst = dest_dir / f"adjust_{media}_{uuid.uuid4().hex[:10]}.{ext}"
    raw_end = body.get("trim_end")
    trim_end = None if raw_end in (None, "") else float(raw_end)
    fps_raw = body.get("fps")
    fps_val = None
    if fps_raw not in (None, ""):
        try:
            fps_val = float(fps_raw)
        except (TypeError, ValueError):
            fps_val = None
    try:
        out = ffmpeg_ops.adjust_clip(
            src, str(dst), adjust,
            trim_start=float(body.get("trim_start") or 0.0),
            trim_end=trim_end,
            media=media,
            bake_geometry=bake_geometry,
            fps=fps_val,
        )
    except ffmpeg_ops.FfmpegError as exc:
        raise HTTPException(400, str(exc))
    try:
        info = ffmpeg_ops.probe(out)
    except Exception:
        info = {}
    try:
        rel = Path(out).relative_to(config.PROJECTS_DIR)
        url = f"/pmedia/{rel.as_posix()}"
    except ValueError:
        try:
            rel = Path(out).relative_to(config.OUTPUTS)
            url = f"/media/{rel.as_posix()}"
        except ValueError:
            url = ""
    return {
        "path": out.replace("\\", "/"),
        "url": url,
        "media": media,
        "duration": float(info.get("duration") or 0.0),
        "has_audio": bool(info.get("has_audio")),
        "width": int(info.get("width") or 0),
        "height": int(info.get("height") or 0),
        "fps": float(info.get("fps") or 0.0),
    }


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
    body: {path} 或 {project_asset: [pid, kind]}（kind = refs|inbox|videos|merged|latents|requests|images，
    目录不存在时自动创建——用于"打开各组/合并输出文件夹"按钮）。"""
    import subprocess
    asset = body.get("project_asset")
    if asset:
        pid, kind = asset
        doc = projects.get(pid)
        if not doc:
            raise HTTPException(404, "project not found")
        if kind not in ("refs", "inbox", "videos", "merged", "upscaled", "latents", "images", "requests"):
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
