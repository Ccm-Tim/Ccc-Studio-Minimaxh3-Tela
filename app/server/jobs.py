"""Serial job queue with disk persistence.

tela keeps weights resident in VRAM -> exactly one GPU job at a time. The
queue is FIFO; render/upscale/merge all run through the same worker thread.
Every job persists a sidecar JSON (full params) into outputs/library for the
gallery and one-click parameter replay.
"""
from __future__ import annotations

import json
import queue as pyqueue
import re
import secrets
import shutil
import struct
import subprocess
import threading
import time
import uuid
from pathlib import Path

from . import config, engine, ffmpeg_ops, models_scan, output_names, tela_client

_JOBS: dict[str, dict] = {}
_ORDER: list[str] = []
_q: pyqueue.Queue[str] = pyqueue.Queue()
_lock = threading.Lock()
_worker: threading.Thread | None = None
_cancel_flags: set[str] = set()
_paused: bool = False                # queue pause: stop pulling next job (running one continues)
_auto_free: bool = True              # park VRAM after each completed job
_subs: dict[str, list] = {}          # job_id -> [callable(event_dict)]
_global_subs: list = []
_chain_children: dict[str, str] = {}  # chain job id -> its active render child
_HESSIAN_BYTES_PER_GROUP = 31_473_612_800  # exact H3 upper-triangle data: 50 blocks x (2*hidden + k_inner + ffn)
_HESSIAN_ACT_SAMPLES_BYTES = 825_772_800  # 256-token reservoir per layer/group (also combined at the root)
_HESSIAN_FILE_OVERHEAD = 10_000_000  # manifests + root act-scales + capture latent + sidecar
_BATCH_VIDEO_EXTS = (".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi")


def is_paused() -> bool:
    return _paused


def set_paused(v: bool) -> dict:
    global _paused
    _paused = bool(v)
    return {"ok": True, "paused": _paused}


def set_auto_free(v: bool) -> None:
    global _auto_free
    _auto_free = bool(v)


def is_auto_free() -> bool:
    return _auto_free


def _job_path(job_id: str) -> Path:
    return config.LIBRARY_DIR / f"{job_id}.json"


def _persist(job: dict) -> None:
    try:
        _job_path(job["id"]).write_text(
            json.dumps(job, indent=2, ensure_ascii=False), "utf-8")
    except OSError as exc:
        print(f"[jobs] persist failed for {job['id']}: {exc}")


def _broadcast(job_id: str, event: dict) -> None:
    for cb in list(_subs.get(job_id, [])) + list(_global_subs):
        try:
            cb(event)
        except Exception:
            pass


def _update(job_id: str, **fields) -> None:
    with _lock:
        job = _JOBS.get(job_id)
        if not job:
            return
        job.update(fields)
        job["updated_at"] = time.time()
        _persist(job)
    _broadcast(job_id, {"job_id": job_id, **fields})


def get_job(job_id: str) -> dict | None:
    with _lock:
        return _JOBS.get(job_id)


def list_jobs() -> list[dict]:
    with _lock:
        out = [dict(_JOBS[jid]) for jid in reversed(_ORDER)]
    # The upscale history must not advertise files that were moved or deleted.
    # Cheap stat on done upscale jobs; server-side check keeps media roots local.
    for job in out:
        if job.get("type") == "upscale" and job.get("status") == "done":
            out_path = job.get("output_path") or ""
            try:
                job["output_exists"] = bool(out_path) and Path(out_path).is_file()
            except OSError:
                job["output_exists"] = False
    return out


def subscribe(job_id: str | None, cb) -> None:
    if job_id is None:
        _global_subs.append(cb)
    else:
        _subs.setdefault(job_id, []).append(cb)


def unsubscribe(job_id: str | None, cb) -> None:
    try:
        ( _subs.get(job_id) if job_id else _global_subs ).remove(cb)  # noqa: E501
    except (ValueError, KeyError):
        pass


# ------------------------------------------------------------- creation

def create_job(jtype: str, title: str, params: dict) -> dict:
    import re as _re
    params = dict(params or {})
    # shift must be "video/audio" numbers; legacy labels like "标准 12/3" fall back
    shift = params.get("shift")
    if shift is not None and not _re.match(r"^\s*\d+(\.\d+)?\s*/\s*\d+(\.\d+)?\s*$", str(shift)):
        params["shift"] = "12/3"
    # WxH sizes must be multiples of 32 (tela hard requirement); snap W/H up
    size = params.get("size")
    if isinstance(size, str) and "x" in size.lower() and "mp" not in size.lower():
        try:
            w, h = size.lower().split("x")
            snap = lambda v: max(320, int((int(v) + 31) // 32 * 32))
            sw, sh = snap(w), snap(h)
            if (sw, sh) != (int(w), int(h)):
                params["size"] = f"{sw}x{sh}"
        except Exception:
            pass
    jid = f"{jtype}_{int(time.time())}_{uuid.uuid4().hex[:6]}"
    latent_mode = (str(params.get("latent_mode") or "export").strip().lower()
                   if jtype == "latent" else "")
    latent_file_job = jtype == "latent" and latent_mode in ("export", "stop", "request")
    out_dir = {"render": config.SEGMENTS_DIR, "upscale": config.UPSCALED_DIR,
               "merge": config.MERGED_DIR, "image": config.IMAGES_DIR,
               "preview": config.MERGED_DIR,
               "chain": config.MERGED_DIR,
               "refmod": config.BUNDLED_MODELS / "refmods",
               "quantize": config.BUNDLED_MODELS / "diffusion_models",
               "hessian": config.BUNDLED_MODELS / "hessians",
               "guides": config.SEGMENTS_DIR,
               "latent": (config.OUTPUTS / "latents") if latent_file_job else config.SEGMENTS_DIR}[jtype]
    # project jobs live inside the project folder (videos/ merged/)
    p_id = params.get("project_id")
    if not p_id and jtype == "upscale":
        # The gallery-level upscale modal has no pid. If its chosen source is
        # inside a project's folder, that project still owns the new result.
        try:
            from . import projects as _projects
            rel = Path(params.get("src", "")).resolve().relative_to(config.PROJECTS_DIR.resolve())
            if rel.parts and _projects.get(rel.parts[0]):
                p_id = rel.parts[0]
                params["project_id"] = p_id
        except Exception:
            pass
    if p_id:
        try:
            from . import projects as _projects
            if _projects.get(p_id):
                if jtype == "merge":
                    out_dir = _projects.asset_dir(p_id, "merged")
                elif jtype == "preview":
                    out_dir = _projects.asset_dir(p_id, "previews")
                elif jtype == "render":
                    out_dir = _projects.asset_dir(p_id, "videos")
                elif jtype == "upscale":
                    out_dir = _projects.asset_dir(p_id, "upscaled")
                elif jtype == "latent":
                    out_dir = _projects.asset_dir(p_id, "latents" if latent_file_job else "videos")
                elif jtype == "image":
                    out_dir = _projects.asset_dir(p_id, "images")
                elif jtype == "guides":
                    out_dir = _projects.asset_dir(p_id, "videos")
        except Exception:
            pass
    if jtype == "quantize" and params.get("quantize_output_dir"):
        out_dir = Path(str(params["quantize_output_dir"]))
    # custom output directory (explicit override, e.g. user-typed export path)
    custom = params.get("output_dir")
    if custom:
        Path(custom).mkdir(parents=True, exist_ok=True)
        out_dir = Path(custom)
    preview_target: Path | None = None
    if jtype == "latent" and latent_mode == "stop" and params.get("latent_preview"):
        preview_dir = None
        if p_id:
            try:
                from . import projects as _projects
                if _projects.get(p_id):
                    preview_dir = _projects.asset_dir(p_id, "latents") / "previews"
            except Exception:
                preview_dir = None
        if preview_dir is None:
            preview_dir = config.OUTPUTS / "latents" / "previews"
        preview_dir.mkdir(parents=True, exist_ok=True)
        preview_target = preview_dir / f"{jid}_preview.mp4"
    if jtype == "latent" and latent_file_job:
        out_dir.mkdir(parents=True, exist_ok=True)
        target = out_dir / f"{jid}.safetensors"
    elif jtype == "refmod":
        out_dir.mkdir(parents=True, exist_ok=True)
        target = out_dir / f"{jid}.safetensors"
    elif jtype == "quantize":
        out_dir.mkdir(parents=True, exist_ok=True)
        target = out_dir / str(params.get("quantize_output_name") or f"{jid}.safetensors")
    elif jtype == "hessian":
        out_dir.mkdir(parents=True, exist_ok=True)
        target = out_dir / jid / "capture.safetensors"
    elif jtype == "guides":
        out_dir.mkdir(parents=True, exist_ok=True)
        target = out_dir / f"_batch_{jid}"
    else:
        ext = ".png" if jtype == "image" else ".mp4"
        named_target = output_names.allocate("render" if jtype == "latent" else jtype, out_dir)
        target = named_target if named_target is not None else out_dir / f"{jid}{ext}"
    job = {
        "id": jid, "type": jtype, "title": title,
        "status": "queued", "stage": "", "progress": 0.0,
        "params": params, "engine_job_id": "", "output_path": "",
        "error": "", "created_at": time.time(),
        "started_at": 0.0, "ended_at": 0.0,
        "target": str(target),
        "preview_target": str(preview_target) if preview_target else "",
        "hessian_path": str(target.parent) if jtype == "hessian" else "",
        "batch_dir": str(target) if jtype == "guides" else "",
        "outputs": [],
    }
    with _lock:
        _JOBS[jid] = job
        _ORDER.append(jid)
    _persist(job)
    _broadcast(jid, {"job_id": jid, "status": "queued"})
    _q.put(jid)
    ensure_worker()
    return dict(job)


def cancel_job(job_id: str) -> dict:
    with _lock:
        job = _JOBS.get(job_id)
        child_id = _chain_children.get(job_id) if job and job.get("type") == "chain" else None
    if not job:
        return {"ok": False, "error": "no such job"}
    if job["status"] in ("done", "failed", "cancelled"):
        return {"ok": False, "error": f"job already {job['status']}"}
    _cancel_flags.add(job_id)
    if job.get("engine_job_id"):
        tela_client.delete_job(job["engine_job_id"])
    _update(job_id, status="cancelled", stage="cancelled by user", ended_at=time.time())
    if child_id:
        # A chain runs its current render child in the same worker thread.
        # Cancelling only the parent would leave that child burning GPU time.
        cancel_job(child_id)
    return {"ok": True}


def retry_job(job_id: str) -> dict:
    with _lock:
        old = _JOBS.get(job_id)
    if not old:
        return {"ok": False, "error": "no such job"}
    return create_job(old["type"], old["title"], old["params"])


def delete_record(job_id: str, also_file: bool = False) -> dict:
    """Remove a finished/failed record from the queue history (and optionally its file)."""
    from pathlib import Path as _P
    with _lock:
        job = _JOBS.get(job_id)
    if not job:
        return {"ok": False, "error": "no such job"}
    if job["status"] in ("queued", "running", "postprocess"):
        return {"ok": False, "error": "任务进行中，请先取消再删除"}
    out = job.get("output_path")
    if also_file and job.get("type") == "hessian":
        ok, err = _remove_hessian_capture(job)
        if not ok:
            return {"ok": False, "error": err}
    if also_file and job.get("type") == "guides":
        ok, err = _remove_guides_outputs(job)
        if not ok:
            return {"ok": False, "error": err}
    if also_file and out:
        p = _P(out)
        if p.exists():
            try:
                p.unlink()
            except OSError as exc:
                return {"ok": False, "error": f"文件删除失败: {exc}"}
        if job.get("type") == "latent":
            try:
                if p.suffix.lower() == ".safetensors":
                    p.with_name(p.name + ".json").unlink(missing_ok=True)
                if job.get("preview_path"):
                    _P(job["preview_path"]).unlink(missing_ok=True)
            except OSError:
                pass
    request_out = job.get("request_path")
    if also_file and request_out:
        try:
            rp = _P(request_out)
            rp.unlink(missing_ok=True)
            rp.with_name(rp.name + ".json").unlink(missing_ok=True)
        except OSError:
            pass
    try:
        _job_path(job_id).unlink(missing_ok=True)
    except OSError:
        pass
    with _lock:
        _JOBS.pop(job_id, None)
        if job_id in _ORDER:
            _ORDER.remove(job_id)
    _broadcast(job_id, {"job_id": job_id, "status": "deleted"})
    return {"ok": True}


def clear_finished() -> dict:
    """Drop every done/failed/cancelled record (files kept)."""
    with _lock:
        ids = [jid for jid, j in _JOBS.items()
               if j["status"] in ("done", "failed", "cancelled")]
    removed = 0
    for jid in ids:
        if delete_record(jid, also_file=False).get("ok"):
            removed += 1
    return {"ok": True, "removed": removed}


# -------------------------------------------------------------- recovery

def recover_on_boot() -> None:
    """Load persisted jobs; anything stuck mid-flight is marked interrupted."""
    if not config.LIBRARY_DIR.is_dir():
        return
    for f in sorted(config.LIBRARY_DIR.glob("*.json")):
        try:
            job = json.loads(f.read_text("utf-8"))
        except Exception:
            continue
        jid = job.get("id")
        if not jid:
            continue
        if job.get("status") in ("queued", "running", "postprocess"):
            job["status"] = "failed"
            job["error"] = "interrupted by server restart"
            job["ended_at"] = time.time()
            f.write_text(json.dumps(job, indent=2, ensure_ascii=False), "utf-8")
            if job.get("type") == "hessian":
                _remove_hessian_capture(job)
            elif job.get("type") == "guides":
                _remove_guides_outputs(job)
        with _lock:
            if jid not in _JOBS:
                _JOBS[jid] = job
                _ORDER.append(jid)
    migrate_legacy_upscale_outputs()


def migrate_legacy_upscale_outputs() -> None:
    """Move persisted upscale outputs from outputs/upscaled into the project.

    Runs at startup. Only moves files with a known project id and an intact
    output file; missing files stay as records (hidden by output_exists)."""
    try:
        from . import projects as _projects
        for jid in list(_ORDER):
            with _lock:
                job = _JOBS.get(jid)
                if not job:
                    continue
                job = dict(job)
            if job.get("type") != "upscale" or job.get("status") != "done":
                continue
            pid = (job.get("params") or {}).get("project_id")
            out = job.get("output_path") or ""
            if not pid or not out or not _projects.get(pid):
                continue
            try:
                src = Path(out)
                if not src.is_file():
                    continue
                dest_dir = _projects.asset_dir(pid, "upscaled")
                try:
                    src.resolve().relative_to(dest_dir.resolve())
                    continue
                except ValueError:
                    pass
                dest = dest_dir / src.name
                if dest.exists():
                    stem, suffix = dest.stem, dest.suffix
                    n = 2
                    while dest.exists():
                        dest = dest_dir / f"{stem}_{n}{suffix}"
                        n += 1
                shutil.move(str(src), str(dest))
                with _lock:
                    live = _JOBS.get(jid)
                    if live:
                        live["output_path"] = str(dest).replace("\\", "/")
                        live["target"] = str(dest)
                        _persist(live)
            except Exception as exc:
                print(f"[jobs] migrate upscale output failed for {jid}: {exc}")
    except Exception as exc:
        print(f"[jobs] upscale output migration skipped: {exc}")


# --------------------------------------------------------------- worker

def ensure_worker() -> None:
    global _worker
    if _worker is not None and _worker.is_alive():
        return
    _worker = threading.Thread(target=_worker_loop, name="job-worker", daemon=True)
    _worker.start()


def _worker_loop() -> None:
    while True:
        jid = _q.get()
        # queue paused: hold the job back in queued state until resumed
        while _paused:
            time.sleep(0.8)
        with _lock:
            job = _JOBS.get(jid)
        if not job or job.get("status") not in ("queued",):
            continue
        if jid in _cancel_flags:
            _cancel_flags.discard(jid)
            continue
        try:
            # Memory hygiene between queue items: /free does not return the
            # host shadow, so when RAM is tight stop the serve and wait for
            # Windows to actually reclaim its private bytes. Performance-priority
            # mode deliberately keeps the hot engine (the user accepted the risk).
            try:
                from . import metrics
                recycle = bool(config.load_config().get("recycle_engine_after_render", True))
                if recycle and metrics.ram_available_mb() < _ram_target_mb() and engine.is_running():
                    _update(jid, stage="low host RAM: releasing engine memory…")
                    _stop_engine_and_wait(jid, timeout_s=60.0)
            except Exception:
                pass
            _run_job(job)
            if (_auto_free and engine.is_running()
                    and config.load_config().get("recycle_engine_after_render", True)):
                _update(jid, stage="parking engine VRAM (auto-free)")
                try:
                    tela_client.free_vram()
                except Exception:
                    pass
        except Exception as exc:
            with _lock:
                cur = _JOBS.get(jid) or {}
                was_cancelled = jid in _cancel_flags or cur.get("status") == "cancelled"
                ended_at = cur.get("ended_at")
            if was_cancelled:
                # Rendering can surface an exception after the user already
                # cancelled the job. Preserve "cancelled" instead of turning
                # an intentional stop into a misleading "render failed".
                _update(jid, status="cancelled", error="", ended_at=ended_at or time.time())
            else:
                _update(jid, status="failed", error=str(exc)[:1500], ended_at=time.time())
        finally:
            _cancel_flags.discard(jid)
            with _lock:
                _chain_children.pop(jid, None)


def _cancelled(jid: str) -> bool:
    return jid in _cancel_flags


def _resolve_render_seed(params: dict) -> tuple[int, int]:
    """Resolve random seeds before submitting so the actual seed is persistent.

    Tela otherwise chooses a random seed invisibly. Keeping the chosen value
    on the job lets the Seed menu's “Use Last Queued Seed” reproduce a prior
    random-seed render. The positive value stays in Tela's safe 32-bit range;
    params.seed stays -1 for “random each time” so retries re-roll.
    """
    try:
        requested = int(params.get("seed", -1))
    except (TypeError, ValueError):
        requested = -1
    if requested > 0:
        return requested, requested
    return requested, secrets.randbelow(2147483647) + 1


def _is_host_oom(msg: str) -> bool:
    return "host RAM" in msg or "headroom" in msg


def _ram_target_mb() -> int:
    """Minimum free physical RAM we want before starting a fresh engine."""
    from . import metrics
    total = int(metrics.snapshot().get("ram_total_mb") or 0)
    return min(8192, max(4096, total // 4)) if total else 6000


def _wait_host_ram(min_avail_mb: int, timeout_s: float = 90.0,
                   jid: str | None = None) -> bool:
    from . import metrics
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        if jid and _cancelled(jid):
            return False
        avail = metrics.ram_available_mb()
        if avail >= min_avail_mb:
            print(f"[jobs] host RAM recovered: {avail}MB >= {min_avail_mb}MB")
            return True
        time.sleep(2.0)
    print(f"[jobs] host RAM wait timed out: {metrics.ram_available_mb()}MB < {min_avail_mb}MB")
    return False


def _stop_engine_and_wait(jid: str | None = None, timeout_s: float = 90.0) -> int:
    """Tela /free only parks VRAM; host shadow weights remain (~17-19GB).

    Terminating the serve is the only external way to give that heap back to
    Windows. Used before a retry and optionally after every render (config
    recycle_engine_after_render)."""
    try:
        if engine.is_running():
            engine.stop()
    except Exception as exc:
        print(f"[jobs] engine stop during memory reclaim failed: {exc}")
    import gc as _gc
    _gc.collect()
    target = _ram_target_mb()
    _wait_host_ram(target, timeout_s=timeout_s, jid=jid)
    return target


def _ensure_render_memory_gate(jid: str | None = None,
                               min_avail_mb: int | None = None) -> bool:
    """If host RAM is tight, terminate (not merely /free) the engine and wait
    for the 17-19GB host weight heap to actually leave process private bytes."""
    from . import metrics
    target = int(min_avail_mb or _ram_target_mb())
    avail = metrics.ram_available_mb()
    if avail >= target:
        return False
    print(f"[jobs] render RAM gate: avail {avail}MB < {target}MB → recycle engine")
    _update(jid, stage="host RAM low: recycling engine memory…") if jid else None
    _stop_engine_and_wait(jid, timeout_s=60.0)
    return True


def _retry_render_after_oom(jid: str, exc: Exception, attempt: int) -> None:
    msg = str(exc)
    _update(jid, stage="主机内存不足：正在停止引擎、释放权重堆后重试…",
            progress=0.01, error="第 %d 次内存不足: %s" % (attempt, msg[:200]))
    print(f"[jobs] {jid} host RAM OOM at decode; recycle engine then retry (attempt {attempt})")
    _stop_engine_and_wait(jid, timeout_s=90.0)


def _run_job(job: dict) -> None:
    jid = job["id"]
    _update(jid, status="running", stage="starting", started_at=time.time())
    jtype = job.get("type")
    if jtype in ("render", "chain") and config.load_config().get("recycle_engine_after_render", True):
        _ensure_render_memory_gate(jid)
    # Only a single render is retried here. A chain retries the failed child
    # inside _run_chain; retrying the whole parent would duplicate earlier
    # groups (and any uploaded/generated earlier outputs).
    if jtype == "render":
        attempts = 0
        while True:
            try:
                _run_render(job)
                return
            except Exception as exc:
                if not _is_host_oom(str(exc)) or attempts >= 1:
                    raise
                attempts += 1
                _retry_render_after_oom(jid, exc, attempts)
    elif jtype == "image":
        if (job.get("params") or {}).get("tela_from_source"):
            _run_tela_from(job)
        else:
            _run_image(job)
    elif jtype == "quantize":
        _run_quantize(job)
    elif jtype == "hessian":
        _run_hessian(job)
    elif jtype == "guides":
        _run_guides(job)
    elif jtype == "upscale":
        _run_upscale(job)
    elif jtype in ("merge", "preview"):
        _run_merge(job)
    elif jtype == "chain":
        _run_chain(job)
    elif jtype == "refmod":
        _run_refmod(job)
    elif jtype == "latent":
        _run_latent(job)


def _ensure_checkpoint(wanted: str | None, jid: str) -> None:
    """Make sure the running serve was launched with `wanted` checkpoint.

    Empty/None -> the config default checkpoint (so video jobs after an image
    job automatically switch back). Tela keeps one DiT resident; switching
    models requires a relaunch. The encoder has a disk cache so a switch
    typically costs well under a minute after the first time.
    """
    cfg = config.load_config()
    if not wanted:
        wanted = cfg["defaults"].get("checkpoint_path") or ""
    wanted = wanted.replace("\\", "/")
    if not wanted:
        return
    if engine.is_running() and engine.current_checkpoint() == wanted:
        return
    if engine.is_running():
        _update(jid, stage="switching model (engine relaunch)")
        engine.stop()
    res = engine.start(overrides={"checkpoint_path": wanted, "checkpoint": ""})
    if not res.get("started"):
        raise RuntimeError(f"engine failed to start: {res.get('error', '')[:400]}")


# ---------------------------------------------------------- render type

def _ensure_engine() -> None:
    if not engine.is_running():
        res = engine.start()
        if not res.get("started"):
            raise RuntimeError(f"engine failed to start: {res.get('error', '')[:400]}")


RELAY_FRAMES = 39     # minimum span Tela accepts for a joint A/V lock


def _previous_group_video(project_id: str, group_id: str) -> str:
    """Return the most recently completed video of the group before group_id."""
    from . import projects as _projects
    doc = _projects.get(project_id)
    if not doc:
        raise RuntimeError(f"接力目标项目不存在: {project_id}")
    groups = (doc.get("settings") or {}).get("gen_groups") or []
    idx = next((i for i, g in enumerate(groups) if g.get("id") == group_id), -1)
    if idx < 0:
        raise RuntimeError("接力目标生成组不存在（可能已被删除）")
    if idx == 0:
        raise RuntimeError("第 1 组没有上一组，不能使用无缝接力；请上传接力视频或关闭该选项")
    prev = groups[idx - 1]
    # Prefer the explicitly linked latest job, but only if it really completed.
    linked = prev.get("last_job_id")
    if linked:
        j = get_job(linked)
        p = (j or {}).get("output_path") or ""
        if j and j.get("status") == "done" and p and Path(p).is_file():
            return p
        # Job history may have been cleared in the UI while project clips and
        # their generated files persist. The project clip is then the source
        # of truth for that completed job.
        for c in (doc.get("clips") or []):
            cp = c.get("output_path") or ""
            if c.get("job_id") == linked and cp and Path(cp).is_file():
                return cp
    last_output = prev.get("last_output_path") or ""
    if last_output and Path(last_output).is_file():
        return last_output
    # Fallback: newest COMPLETED render of the previous group. This survives a
    # stale/failed last_job_id and manual regenerations done outside a chain.
    cands = []
    for j in list_jobs():
        if j.get("type") != "render" or j.get("status") != "done":
            continue
        pp = j.get("params") or {}
        if pp.get("project_id") != project_id or pp.get("group_id") != prev.get("id"):
            continue
        p = j.get("output_path") or ""
        if p and Path(p).is_file():
            cands.append(j)
    if cands:
        cands.sort(key=lambda j: float(j.get("ended_at") or j.get("updated_at") or 0),
                   reverse=True)
        return cands[0]["output_path"]
    # Last resort after UI history cleanup: project clips survive and now carry
    # group_id for newly generated clips. Pick the latest matching clip that
    # still exists on disk.
    clip_hits = [c for c in (doc.get("clips") or [])
                 if c.get("group_id") == prev.get("id")
                 and c.get("output_path") and Path(c["output_path"]).is_file()]
    if clip_hits:
        return clip_hits[-1]["output_path"]
    raise RuntimeError(
        f"第 {idx + 1} 组需要无缝接力，但上一组「{prev.get('name') or prev.get('id')}」"
        "还没有已完成视频。请先生成上一组、上传接力视频，或关闭无缝衔接")


def _prepare_relay(job: dict) -> str | None:
    """Resolve relay source, cut its last 39 video+audio frames and wire the
    anchor into the render request for a joint Tela A/V lock. Must run every
    time the engine job is submitted because the anchor is prepared at
    execution time from the latest completed video."""
    params = job["params"]
    if not params.get("seamless"):
        return None
    pid = str(params.get("project_id") or "")
    gid = str(params.get("group_id") or "")
    upload = str(params.get("relay_source") or "").strip()
    chain_prev = str(params.get("relay_prev_path") or "").strip()
    if upload:
        source, kind = upload, "upload"
    elif chain_prev:
        source, kind = chain_prev, "chain_previous"
    elif pid and gid:
        source, kind = _previous_group_video(pid, gid), "previous_group"
    else:
        raise RuntimeError("无缝接力缺少来源：没有上传接力视频，也无法定位上一组")
    if not Path(source).is_file():
        raise RuntimeError(f"接力视频不存在: {source}")
    if pid:
        from . import projects as _projects
        anchor_dir = _projects.asset_dir(pid, "anchors")
    else:
        anchor_dir = config.OUTPUTS / "staging" / "anchors"
        anchor_dir.mkdir(parents=True, exist_ok=True)
    anchor = anchor_dir / f"{job['id']}_tail{RELAY_FRAMES}.mp4"
    if params.get("net_frames") is None:
        try:
            net = int(params.get("frames") or 0)
        except (TypeError, ValueError):
            net = 0
        if net <= 0:
            raise RuntimeError("无缝接力组缺少有效的生成帧数")
        params["net_frames"] = net
        # Tela only accepts 17k+5 total frames. The nearest legal total to
        # net + RELAY_FRAMES is chosen; for the old 22-frame span this was
        # usually net+17 (net-5 after cutting). With the 39-frame A/V anchor
        # it is net+34 (also net-5 after cutting, but the full output needs
        # 17 more frames -> ~4.5% more decode/compute than the 22f setup).
        k = max(1, int(round((net + RELAY_FRAMES - 5) / 17.0)))
        params["frames"] = 17 * k + 5
        params["_frames_before_relay_snap"] = net + RELAY_FRAMES
    info = ffmpeg_ops.make_tail_anchor(source, str(anchor), RELAY_FRAMES)
    params["overlap_frames"] = RELAY_FRAMES
    params["anchor_path"] = str(anchor).replace("\\", "/")
    params["relay_source_path"] = source.replace("\\", "/")
    params["relay_source_kind"] = kind
    audio_locked = bool(info.get("audio_locked"))
    params["extend"] = (f"{Path(anchor).as_posix()}:{RELAY_FRAMES}" +
                        ("" if audio_locked else ":no-audio"))
    params["anchor_has_audio"] = bool(info.get("has_audio"))
    params["anchor_audio_locked"] = audio_locked
    _update(job["id"], stage="relay anchor ready",
            relay_source_kind=kind,
            relay_source_path=source.replace("\\", "/"),
            anchor_path=str(anchor).replace("\\", "/"),
            anchor_frames=RELAY_FRAMES,
            anchor_source_frames=info.get("source_frames"),
            anchor_has_audio=bool(info.get("has_audio")),
            anchor_audio_locked=audio_locked,
            overlap_verified=False, audio_overlap_verified=False)
    return str(anchor)


def _find_codecopsd_lora() -> Path | None:
    cfg = config.load_config()
    roots = [config.BUNDLED_MODELS / "loras"]
    comfy = str(cfg.get("comfyui_models_dir") or "")
    if comfy:
        roots.append(Path(comfy) / "loras")
    preferred = "codecopsd_minimax_h3_ref2va.safetensors"
    for root in roots:
        cand = root / preferred
        if cand.is_file():
            return cand
    for root in roots:
        if not root.is_dir():
            continue
        hits = sorted(root.rglob("codecopsd_*.safetensors"))
        if hits:
            return hits[0]
    return None


def _resolve_profile(params: dict) -> dict:
    """Resolve the per-job checkpoint / LoRA / quantization profile.

    Shared by normal serve renders and CLI latent jobs. The result is also
    persisted next to early-stop latents so the second half uses the exact
    same model stack even if the project settings are changed later.
    """
    from . import projects as _projects
    wanted_ckpt = params.get("checkpoint_path") or ""
    wanted_loras = None
    cfg_defaults = config.load_config().get("defaults") or {}
    wanted_quant = str(cfg_defaults.get("dit_quant") or "")
    wanted_te = str(cfg_defaults.get("text_encoder") or "")
    wanted_text_quant = str(cfg_defaults.get("text_quant") or "")
    wanted_plato_key = ""
    proj_id = params.get("project_id")
    if proj_id:
        doc = _projects.get(proj_id)
        if doc:
            s = doc.get("settings", {})
            wanted_ckpt = s.get("checkpoint_path") or wanted_ckpt
            loras = []
            if s.get("accel_lora"):
                loras.append(s["accel_lora"])
            loras.extend(s.get("other_loras") or [])
            wanted_loras = loras
    remake_ckpt = str(params.get("remake_checkpoint") or "").strip()
    refvsr_adapter = str(params.get("refvsr_adapter") or "").strip()
    anyflow_mode = str(params.get("anyflow2") or "").strip().lower()
    anyflow_adapter = str(params.get("anyflow2_adapter") or "").strip()
    anyflow_base = str(params.get("anyflow2_base") or "").strip()
    pih3_mode = str(params.get("pih3_dwd") or "").strip().lower()
    pih3_adapter = str(params.get("pih3_dwd_adapter") or "").strip()
    pih3_base = str(params.get("pih3_dwd_base") or "").strip()
    plato_mode = str(params.get("plato_mode") or "").strip().lower()
    plato_encoder = str(params.get("plato_encoder") or "").strip()
    plato_key = str(params.get("plato_key") or "").strip()
    fasth3_mode = str(params.get("fasth3_omni") or "").strip().lower()
    fasth3_ckpt = str(params.get("fasth3_checkpoint") or "").strip()
    anyflow = False
    dwd = False
    plato = False
    fast_h3 = False
    dwd_adapter_path = ""
    if anyflow_mode:
        if pih3_mode:
            raise RuntimeError("AnyFlow 2.0 与 pi-H3 1.5 DWD 只能二选一")
        if remake_ckpt or refvsr_adapter:
            raise RuntimeError("AnyFlow 2.0 不能与 Viggle Remake / TaoMate 同时使用")
        if anyflow_mode not in ("ref2va", "t2va"):
            raise RuntimeError(f"AnyFlow 2.0 模式无效: {anyflow_mode}")
        if not anyflow_adapter or not anyflow_base:
            raise RuntimeError("AnyFlow 2.0 缺少适配器或基座路径，请刷新模型列表后重试")

        def _locate_model_file(raw: str, label: str) -> Path:
            p = Path(raw)
            if p.is_file():
                return p
            cfg2 = config.load_config()
            roots = [config.BUNDLED_MODELS]
            comfy = str(cfg2.get("comfyui_models_dir") or "")
            if comfy:
                roots.append(Path(comfy))
            for root in roots:
                if root.is_dir():
                    hits = sorted(root.rglob(p.name))
                    if hits:
                        return hits[0]
            raise RuntimeError(f"AnyFlow 2.0 {label}不存在: {raw}")

        ap = _locate_model_file(anyflow_adapter, "LoRA 适配器")
        bp = _locate_model_file(anyflow_base, "基座模型")
        an, bn = ap.name.lower(), bp.name.lower()
        if anyflow_mode == "ref2va" and "ref2va" not in an:
            raise RuntimeError("Ref2VA 模式需要 anyflow2_h3_ref2va_*.safetensors 适配器")
        if anyflow_mode == "t2va" and "t2va" not in an:
            raise RuntimeError("T2VA 模式需要 anyflow2_h3_t2va_*.safetensors 适配器")
        if anyflow_mode == "ref2va" and "ref2va" not in bn:
            raise RuntimeError("Ref2VA 模式需要 H3 Ref2VA 基座")
        if anyflow_mode == "t2va" and not ("fl2va" in bn or "t2va" in bn):
            raise RuntimeError("T2VA 模式需要 H3 FL2VA/T2VA 基座")
        if "int8" in bn:
            wanted_quant = "int8"
        elif "bf16" in bn:
            wanted_quant = "bf16"
        else:
            raise RuntimeError("AnyFlow 2.0 需要 INT8/BF16 基座模型")
        # AnyFlow's official preset overrides the project accelerator/LoRA stack:
        # only the selected AnyFlow adapter is loaded with :fold, and the basis
        # supplies its 4-step euler schedule.
        wanted_ckpt = str(bp)
        wanted_loras = [{"path": str(ap), "strength": 1.0, "mode": "fold"}]
        anyflow = True
    if pih3_mode:
        if remake_ckpt or refvsr_adapter:
            raise RuntimeError("pi-H3 1.5 DWD 不能与 Viggle Remake / TaoMate 同时使用")
        if pih3_mode not in ("2step", "4step"):
            raise RuntimeError(f"pi-H3 DWD 模式无效: {pih3_mode}")
        if not pih3_adapter or not pih3_base:
            raise RuntimeError("pi-H3 DWD 缺少适配器或基座路径，请刷新模型列表后重试")

        def _locate_dwd_file(raw: str, label: str) -> Path:
            p = Path(raw)
            if p.is_file():
                return p
            cfg2 = config.load_config()
            roots = [config.BUNDLED_MODELS]
            comfy = str(cfg2.get("comfyui_models_dir") or "")
            if comfy:
                roots.append(Path(comfy))
            for root in roots:
                if root.is_dir():
                    hits = sorted(root.rglob(p.name))
                    if hits:
                        return hits[0]
            raise RuntimeError(f"pi-H3 DWD {label}不存在: {raw}")

        ap = _locate_dwd_file(pih3_adapter, "DWD 适配器")
        bp = _locate_dwd_file(pih3_base, "FL2VA 基座")
        an, bn = ap.name.lower(), bp.name.lower()
        if "pi_h3" not in an or "dwd_adapter" not in an or pih3_mode not in an:
            raise RuntimeError(f"pi-H3 DWD 需要 pi_h3_1_5_{pih3_mode}_dwd_adapter*.safetensors")
        if "hybrid" in bn or "fl2va" not in bn:
            raise RuntimeError("pi-H3 DWD 需要纯 H3 FL2VA 基座（不能使用 hybrid/Ref2VA 模型）")
        if "int8" in bn:
            wanted_quant = "int8"
        elif "bf16" in bn:
            wanted_quant = "bf16"
        else:
            raise RuntimeError("pi-H3 DWD 需要 INT8/BF16 的 FL2VA 基座模型")
        # DWD is a decoder-free overlay on H3 FL2VA. Use no project LoRAs:
        # the adapter is a serve-level launch default (HTTP policy denies the
        # per-request field) and the next normal job relaunches without it.
        wanted_ckpt = str(bp)
        wanted_loras = []
        dwd_adapter_path = str(ap)
        dwd = True
    if plato_mode:
        if anyflow or dwd or remake_ckpt:
            raise RuntimeError("Plato Keys 不能与 AnyFlow / pi-H3 DWD / Viggle Remake 同时使用")
        plato_base, _, plato_quant = plato_mode.partition("_")
        plato_quant = plato_quant.strip().lower()
        if plato_base not in ("2b", "4b", "8b"):
            raise RuntimeError(f"Plato Keys 模式无效: {plato_mode}")
        if plato_quant and plato_quant not in ("nvfp4", "w4a8", "int4"):
            raise RuntimeError(f"Plato Keys 量化格式无效: {plato_mode}")
        if not plato_encoder or not plato_key:
            raise RuntimeError("Plato Keys 缺少小文本编码器或投影 key，请刷新模型列表后重试")
        ep = Path(plato_encoder)
        if plato_quant:
            if not ep.is_file():
                cand = config.BUNDLED_MODELS / "text_encoders" / Path(plato_encoder).name
                if cand.is_file():
                    ep = cand
                else:
                    raise RuntimeError(f"Plato 量化小文本编码器文件不存在: {plato_encoder}")
            wanted_text_quant = "nvfp4" if plato_quant == "nvfp4" else "w4a8"
        else:
            if not ep.is_dir():
                cand = config.BUNDLED_MODELS / "text_encoders" / Path(plato_encoder).name
                if cand.is_dir():
                    ep = cand
                else:
                    raise RuntimeError(f"Plato 小文本编码器目录不存在: {plato_encoder}")
            if not (ep / "config.json").is_file() or not (
                    (ep / "model.safetensors").is_file()
                    or (ep / "model.safetensors.index.json").is_file()):
                raise RuntimeError(
                    "Plato 小文本编码器需要 Qwen3-VL HF 目录（config.json + "
                    "model.safetensors 或 model.safetensors.index.json）"
                )
            wanted_text_quant = "bf16"
        kp = Path(plato_key)
        if not kp.is_file():
            cfg2 = config.load_config()
            roots = [config.BUNDLED_MODELS / "plato_keys"]
            comfy = str(cfg2.get("comfyui_models_dir") or "")
            if comfy:
                roots.append(Path(comfy) / "plato_keys")
            hits = []
            for root in roots:
                if root.is_dir():
                    hits.extend(sorted(root.rglob(kp.name)))
            if hits:
                kp = hits[0]
            else:
                raise RuntimeError(f"Plato 投影 key 不存在: {plato_key}")
        if f"qwen3vl_{plato_base}_to_h3_32b" not in kp.name.lower():
            raise RuntimeError(
                f"{plato_base.upper()} 模式需要 qwen3vl_{plato_base}_to_h3_32b_*.safetensors 投影 key"
            )
        # A small Qwen3-VL encoder only works together with its matching key.
        # HF directory profiles stay BF16; standalone tela-quantize files use
        # their NVFP4/W4A8 loader with the same projection key.
        wanted_te = str(ep)
        wanted_plato_key = str(kp)
        plato = True
    if fasth3_mode:
        if anyflow or dwd or plato or remake_ckpt or refvsr_adapter:
            raise RuntimeError("FastH3 Omni 不能与 AnyFlow / pi-H3 DWD / Plato / Remake / TaoMate 同时使用")
        if fasth3_mode not in ("on", "1", "true", "8step"):
            raise RuntimeError(f"FastH3 Omni 模式无效: {fasth3_mode}")
        if not fasth3_ckpt:
            raise RuntimeError("FastH3 Omni 缺少 checkpoint 路径，请刷新模型列表后重试")
        fp = Path(fasth3_ckpt)
        if not fp.is_file():
            cfg2 = config.load_config()
            roots = [config.BUNDLED_MODELS / "diffusion_models"]
            comfy = str(cfg2.get("comfyui_models_dir") or "")
            if comfy:
                roots.append(Path(comfy) / "diffusion_models")
            hits = []
            for root in roots:
                if root.is_dir():
                    hits.extend(sorted(root.rglob(fp.name)))
            if hits:
                fp = hits[0]
            else:
                raise RuntimeError(f"FastH3 Omni checkpoint 不存在: {fasth3_ckpt}")
        fn = fp.name.lower()
        if "fasth3" not in fn:
            raise RuntimeError("FastH3 Omni 需要 fasth3_*.safetensors checkpoint")
        if "int8" in fn:
            wanted_quant = "int8"
        elif "bf16" in fn:
            wanted_quant = "bf16"
        else:
            raise RuntimeError("FastH3 Omni 需要 INT8 或 BF16 checkpoint")
        # FastH3 PDD uses the checkpoint's own 8-step sigma head. Do not load
        # project LoRAs or force a steps/knots schedule for this profile.
        wanted_ckpt = str(fp)
        wanted_loras = []
        fast_h3 = True
    if refvsr_adapter and not remake_ckpt:
        # TaoMate-RefVSR uses the rank-128 Ref2VA adapter LoRA. The official
        # invocation is `--lora none --lora adapter.safetensors:1.0`, so use
        # ONLY this adapter for the job; the next normal job restores the
        # project's acceleration/other LoRA stack from settings.
        ap = Path(refvsr_adapter)
        if not ap.is_file():
            cfg = config.load_config()
            roots = [config.BUNDLED_MODELS / "loras"]
            comfy = str(cfg.get("comfyui_models_dir") or "")
            if comfy:
                roots.append(Path(comfy) / "loras")
            hits = []
            for root in roots:
                if root.is_dir():
                    hits.extend(sorted(root.rglob(ap.name)))
            if hits:
                ap = hits[0]
            else:
                raise RuntimeError(
                    f"TaoMate adapter LoRA not found: {refvsr_adapter} "
                    "（请把 adapter.safetensors 放到 models/loras/TaoMate-RefVSR/ 后刷新项目）"
                )
        wanted_loras = [{"path": str(ap), "strength": 1.0, "mode": ""}]
    if remake_ckpt:
        # Viggle Remake uses a dedicated checkpoint, no LoRAs, and a matching
        # quantization (INT4 -> w4a8; INT8 -> int8). Apply this AFTER reading
        # the project settings so the per-job override wins; the next normal
        # job restores the project's model/LoRA stack from the same settings.
        wanted_ckpt = remake_ckpt
        wanted_loras = []
        wanted_quant = str(params.get("remake_quant") or "w4a8")
        if not Path(remake_ckpt).is_file():
            candidate = config.BUNDLED_MODELS / "diffusion_models" / Path(remake_ckpt).name
            if candidate.is_file():
                remake_ckpt = wanted_ckpt = str(candidate)
            else:
                raise RuntimeError(
                    f"Remake checkpoint not found: {remake_ckpt} "
                    "（请在 models/diffusion_models/ 放置 Viggle Remake 模型后，在项目里重新选择）"
                )
    # CodecOPSD reference pruning needs its standalone :ref LoRA loaded as a
    # serve-level overlay. Detect it from the per-group override or the global
    # engine default, then append it beside the project's own LoRAs.
    effective_ref_tokens = str(
        params.get("ref_tokens") or cfg_defaults.get("ref_tokens") or ""
    ).strip().lower()
    codecopsd = effective_ref_tokens == "codec" or effective_ref_tokens.startswith("codec:")
    if codecopsd:
        if anyflow or dwd or fast_h3 or remake_ckpt:
            raise RuntimeError(
                "CodecOPSD ref-tokens codec 暂不能与 AnyFlow 2.0 / pi-H3 1.5 DWD / "
                "FastH3 Omni / Viggle Remake 同时使用"
            )
        if refvsr_adapter:
            raise RuntimeError("CodecOPSD ref-tokens codec 暂不能与 TaoMate/Latent 超分交接同时使用")
        codec_lora = _find_codecopsd_lora()
        if not codec_lora:
            raise RuntimeError(
                "CodecOPSD LoRA 未安装：请把 codecopsd_minimax_h3_ref2va.safetensors "
                "放到 models/loras/ 后刷新模型"
            )
        if wanted_loras is None:
            wanted_loras = []
        try:
            already = any(
                isinstance(item, dict) and Path(str(item.get("path") or "")) == codec_lora
                for item in wanted_loras
            )
        except OSError:
            already = False
        if not already:
            wanted_loras.append({"path": str(codec_lora), "strength": 1.0, "mode": "ref"})
    # A saved model may have been renamed/removed. Resolve before comparing the
    # launch signature, otherwise every job would relaunch the engine with the
    # same stale path even after engine.start() falls back to the first model.
    wanted_ckpt = engine.resolve_checkpoint_for_profile(wanted_ckpt or "")
    dwd_adapter_norm = dwd_adapter_path.replace("\\", "/")
    wanted_te_norm = wanted_te.replace("\\", "/")
    wanted_plato_norm = wanted_plato_key.replace("\\", "/")
    wanted_sig = (
        f"{(wanted_ckpt or '').replace(chr(92), '/')}|"
        f"{'|'.join(str(l['path']) + ':' + str(l.get('strength')) for l in (wanted_loras or []))}"
        f"|dwd:{dwd_adapter_norm}|te:{wanted_te_norm}|plato:{wanted_plato_norm}"
    )
    special_steps = 0
    if anyflow:
        special_steps = 4
    elif dwd:
        special_steps = 2 if pih3_mode == "2step" else 4
    elif fast_h3:
        # The Comfy FastH3 Omni checkpoint exposes a 32-bin PDD bank but no
        # pdd_sigmas; Tela's default without --steps is 6. The model card's
        # intended schedule is 8 steps, so force it explicitly.
        special_steps = 8
    return {"checkpoint": wanted_ckpt, "loras": wanted_loras or [], "quant": wanted_quant,
            "remake": bool(remake_ckpt), "anyflow": anyflow, "dwd": dwd, "plato": plato,
            "fast_h3": fast_h3, "codecopsd": codecopsd,
            "dwd_adapter": dwd_adapter_norm,
            "text_encoder": wanted_te, "text_quant": wanted_text_quant,
            "plato_key": wanted_plato_key, "plato_mode": plato_mode if plato else "",
            "sampler": ("piflow" if dwd else ("euler" if (anyflow or fast_h3) else "")),
            "steps": special_steps,
            "shift": "12/3" if (anyflow or dwd or fast_h3) else "", "sig": wanted_sig}


def _ensure_profile(params: dict, jid: str) -> None:
    """Make sure the running serve matches the project's saved model combo
    (checkpoint + accel/other loras with strengths). Falls back to config
    defaults when the project has no saved combo."""
    profile = _resolve_profile(params)
    wanted_ckpt = profile["checkpoint"]
    wanted_loras = profile["loras"]
    wanted_quant = profile["quant"]
    wanted_sig = profile["sig"]
    anyflow = bool(profile.get("anyflow"))
    dwd = bool(profile.get("dwd"))
    plato = bool(profile.get("plato"))
    fast_h3 = bool(profile.get("fast_h3"))
    special = anyflow or dwd or fast_h3
    if engine.is_running() and engine.launch_sig() == wanted_sig and engine.launch_quant() == wanted_quant:
        if not special or (
                engine.launch_sampler().lower() == str(profile.get("sampler") or "").lower()
                and str(engine.launch_steps()) == str(profile.get("steps") or "")):
            return
    if engine.is_running():
        _update(jid, stage="switching to project model profile (engine relaunch)")
        engine.stop()
    overrides = {"checkpoint_path": wanted_ckpt, "loras": wanted_loras}
    if wanted_quant:
        overrides["dit_quant"] = wanted_quant
    if special:
        overrides["sampler"] = profile["sampler"]
        overrides["steps"] = profile["steps"]
        overrides["shift"] = profile["shift"]
        overrides["spark"] = "on"
    overrides["dwd_adapter"] = profile.get("dwd_adapter") or ""
    if plato:
        overrides["text_encoder"] = profile["text_encoder"]
        overrides["text_quant"] = profile["text_quant"]
    overrides["plato_key"] = profile.get("plato_key") or ""
    launch_cfg = None
    if profile["remake"] or special:
        # Remake cannot run with these serve-level flags. They are defaults in
        # the user's engine config, so clear them on this dedicated launch
        # (including spectral, which Tela explicitly rejects with --remake).
        # AnyFlow basis, DWD heads and FastH3 PDD need the same clean launch.
        launch_cfg = config.load_config()
        defaults = launch_cfg.setdefault("defaults", {})
        for flag in ("step_cache", "spectral", "ref_tokens", "ref_cache"):
            defaults[flag] = ""
    res = engine.start(cfg=launch_cfg, overrides=overrides)
    if not res.get("started"):
        raise RuntimeError(f"engine failed to start: {res.get('error', '')[:400]}")


def _tune_render_for_memory(params: dict) -> None:
    """Long/high-res outputs hold a big RGB decode buffer after sampling.
    The live TAE preview is not needed for correctness and holds extra
    VRAM/host buffers; disable it for large jobs (only when mode is auto)."""
    if str(params.get("preview") or "auto").lower() != "auto":
        return
    if params.get("preview_force"):
        # Explicit opt-in from the group's "强制开启预览" button. Tela still
        # applies its own VRAM-budget fallback if it cannot fit even a TAE
        # preview; the user already accepted the memory risk.
        return
    try:
        s = str(params.get("size") or "").lower()
        if s.endswith("mp"):
            pixels = float(s[:-2]) * 1_000_000.0
        else:
            w, h = (int(v) for v in s.split("x", 1))
            pixels = float(w * h)
        frames = int(params.get("frames") or 0)
        raw_mb = pixels * frames * 3.0 / (1024.0 * 1024.0)
        if raw_mb >= 320.0:
            params["preview"] = "off"
            params["_preview_off_for_memory"] = round(raw_mb, 1)
            print(f"[jobs] long-render memory guard: estimated decode buffer "
                  f"{raw_mb:.0f}MB -> preview=off")
    except Exception:
        pass


def _run_tela_from(job: dict) -> None:
    """Recreate a video or image from Tela metadata / RenderSpec JSON via the CLI."""
    jid = job["id"]
    params = job["params"]
    target = Path(job["target"])
    source = Path(str(params.get("tela_from_source") or ""))
    is_image = job.get("type") == "image"
    allowed = (".png", ".jpg", ".jpeg", ".webp", ".json") if is_image else (".mp4", ".json")
    if not source.is_file() or source.suffix.lower() not in allowed:
        kind = "图片" if is_image else "视频"
        raise RuntimeError(f"Tela metadata 源文件不存在或不是支持的{kind}格式: {source}")
    cmd = [str(config.ENGINE_EXE), "render", "--from", str(source)]
    override_prompt = str(params.get("tela_from_prompt_override") or "").strip()
    if override_prompt:
        cmd += ["--prompt", override_prompt]
    seed = params.get("tela_from_seed")
    if seed not in (None, ""):
        cmd += ["--seed", str(int(seed))]
    size = str(params.get("tela_from_size") or "").strip()
    if size:
        if not re.match(r"^\d{2,5}x\d{2,5}$", size.lower()):
            raise RuntimeError(f"尺寸覆盖格式无效（应为 WxH）: {size}")
        for dim in size.lower().split("x"):
            if int(dim) < 32 or int(dim) % 32 != 0:
                raise RuntimeError("尺寸覆盖的宽高必须是 32 的正整数倍")
        cmd += ["--size", size.lower()]
    frames = params.get("tela_from_frames")
    if frames not in (None, ""):
        if is_image:
            raise RuntimeError("图片元数据再创作不支持帧数覆盖")
        n = int(frames)
        if n < 5:
            raise RuntimeError("帧数覆盖需要 ≥ 5")
        cmd += ["--frames", str(n)]
    # device is carried by the embedded RenderSpec; passing --device again
    # would accumulate duplicate "device=0" options across chained remixes.
    cmd += ["--metadata", "embed", "-o", str(target)]
    target.parent.mkdir(parents=True, exist_ok=True)
    if engine.is_running():
        _update(jid, stage="释放引擎内存以运行 Tela CLI")
        _stop_engine_and_wait(jid, timeout_s=90.0)
    log_path = config.LOGS_DIR / f"from_{jid}.log"
    _update(jid, stage="从 Tela 元数据再创作")
    ok = _run_latent_cli(
        jid, cmd, log_path, "从 Tela 元数据再创作", [target],
        finish_stage="finishing metadata remix",
    )
    if not ok:
        return
    if not target.is_file() or target.stat().st_size <= 0:
        raise RuntimeError("Tela --from 完成但没有生成输出文件")
    _update(jid, status="done", stage="done", progress=1.0, output_path=target.as_posix(),
            ended_at=time.time())


def _run_render(job: dict) -> None:
    jid = job["id"]
    params = job["params"]
    if params.get("tela_from_source"):
        _run_tela_from(job)
        return
    audio_warning = ""
    # _ensure_profile starts a cold engine with the project's exact profile in
    # one launch. The old _ensure_engine()+_ensure_profile() pair could load the
    # weights twice (defaults first, then project LoRA profile) on every group.
    _ensure_profile(params, jid)
    _update(jid, stage="preparing relay anchor")
    anchor_path = _prepare_relay(job)
    _tune_render_for_memory(params)
    _update(jid, stage="submitting to engine")

    requested_seed, actual_seed = _resolve_render_seed(params)
    _update(jid, seed_requested=requested_seed, seed_used=actual_seed)
    send_params = {**params, "seed": actual_seed}
    if params.get("fasth3_omni"):
        # The Comfy PDD checkpoint has no pdd_sigmas; use the model card's
        # intended 8-step euler schedule and never forward stale knots.
        send_params.pop("knots", None)
        send_params.update({"sampler": "euler", "steps": 8, "cfg": 1, "shift": "12/3", "spark": "on"})
    payload = tela_client.build_render_payload(send_params)
    # 503 "still loading weights" is expected right after engine start: retry
    eng_id = ""
    deadline = time.time() + 1800
    while True:
        if _cancelled(jid):
            return
        try:
            eng_id = tela_client.submit_video(payload)
            break
        except tela_client.TelaError as exc:
            if "503" in str(exc) and time.time() < deadline:
                _update(jid, stage="waiting for engine weights to load")
                time.sleep(5.0)
                continue
            raise
    _update(jid, engine_job_id=eng_id, stage="rendering")

    poll_fail = 0
    while True:
        if _cancelled(jid):
            tela_client.delete_job(eng_id)
            return
        try:
            st = tela_client.poll_job(eng_id)
            poll_fail = 0
        except Exception as exc:
            if "poll failed 404" in str(exc):
                raise RuntimeError(
                    "Tela 已找不到这个渲染任务（404）：引擎可能被重启过。"
                    "Tela 无法断点续跑，请重新生成。"
                ) from exc
            poll_fail += 1
            if poll_fail > 900:  # tolerate long engine restarts / weight reloads
                raise RuntimeError(f"lost engine job: {exc}")
            time.sleep(2.0)
            continue
        status = st.get("status")
        prog = st.get("progress")
        if isinstance(prog, (int, float)):
            _update(jid, progress=min(0.95, float(prog) / 100.0 * 0.95))
            # keep a flag telling the API a preview may exist
            _update(jid, preview_available=bool(st.get("preview_available")))
        if status == "completed":
            break
        if status == "failed":
            msg = ""
            err = st.get("error")
            if isinstance(err, dict):
                msg = err.get("message", "") or json.dumps(err)[:600]
            else:
                msg = str(err)[:600]
            raise RuntimeError(f"engine render failed: {msg}")
        time.sleep(0.5)

    _update(jid, stage="downloading", progress=0.96)
    target = job["target"]
    tela_client.download_content(eng_id, target)
    tela_client.delete_job(eng_id)
    if anchor_path:
        _update(jid, stage="verifying relay overlap", progress=0.98)
        check = ffmpeg_ops.compare_frame_prefix(target, anchor_path, RELAY_FRAMES)
        if not check.get("ok"):
            _update(jid, overlap_check=check)
            raise RuntimeError(
                f"接力校验失败：输出前 {RELAY_FRAMES} 帧没有复现上一段/上传视频的末尾 {RELAY_FRAMES} 帧"
                f"（mean_corr={check.get('mean_corr')}, min_corr={check.get('min_corr')}）。"
                "已拒绝标记为无缝，也没有自动裁帧；可重试或改上传接力视频。")
        _update(jid, overlap_verified=True, overlap_check=check)
        if params.get("anchor_audio_locked"):
            audio_check = ffmpeg_ops.compare_audio_prefix(target, anchor_path, RELAY_FRAMES)
            _update(jid, audio_overlap_check=audio_check,
                    audio_overlap_verified=bool(audio_check.get("ok")))
            if not audio_check.get("ok"):
                # Keep the expensive render. Picture lock already passed; the
                # audio check is a quality warning, not a reason to throw the
                # whole video away or break a multi-group chain.
                audio_warning = (
                    f"音频锁定未确认：corr={audio_check.get('corr')}, "
                    f"mean_abs_diff={audio_check.get('mean_abs_diff')}, "
                    f"分窗均值={audio_check.get('window_corr_mean')}, "
                    f"最小窗={audio_check.get('window_corr_min')}, "
                    f"包络={audio_check.get('envelope_corr')}。"
                    "视频画面已锁定并通过验证，已保留并自动加入剪辑台；请试听接缝，必要时重新生成。"
                )
                _update(jid, relay_audio_warning=audio_warning,
                        stage="done · ⚠ 音频锁定未确认")
                print(f"[relay] {jid} audio warning only: {audio_warning}")
    # Keep the full output: any head/tail overlap cutting is an explicit
    # per-clip choice in Project Studio at merge time.
    _update(jid, output_path=target.replace("\\", "/"), progress=0.99)
    _link_group_last_job(params.get("project_id") or "", params.get("group_id") or "", jid)
    # Tela /free only parks VRAM; host shadow weights (~17-19GB) stay. Recycle
    # the serve after every finished render by default so the next group starts
    # from a clean heap. The next render cold-loads weights (about 20-60s) but
    # no longer inherits this group's host heap, scratch arenas or codecs.
    if config.load_config().get("recycle_engine_after_render", True) and engine.is_running():
        _update(jid, stage="render done · recycling engine memory…")
        try:
            engine.stop()
            import gc as _gc
            _gc.collect()
        except Exception as exc:
            print(f"[jobs] post-render engine recycle failed: {exc}")
    _update(jid, status="done", stage=("done · ⚠ 音频锁定未确认" if audio_warning else "done"),
            progress=1.0, error="", relay_audio_warning=audio_warning,
            ended_at=time.time())


# ----------------------------------------------------------- chain type

def _link_group_last_job(project_id: str, group_id: str, child_job_id: str) -> None:
    """Record a chain step's job id on its group so later manual seamless
    submissions can find the previous group's video."""
    if not project_id or not group_id:
        return
    try:
        from . import projects as _projects
        doc = _projects.get(project_id)
        if not doc:
            return
        s = doc.setdefault("settings", {})
        for g in (s.get("gen_groups") or []):
            if g.get("id") == group_id:
                g["last_job_id"] = child_job_id
                j = get_job(child_job_id) or {}
                op = j.get("output_path") or ""
                if op:
                    g["last_output_path"] = op
                break
        else:
            return
        _projects.update(project_id, {"settings": s})
    except Exception as exc:
        print(f"[jobs] link_group failed: {exc}")


def _run_chain(job: dict) -> None:
    """一键生成：按提交快照逐组渲染。无缝组在运行时才绑定 extend——拿到上
    一组刚完成的成片后自动接力（因此组间无需人工等待）。每组创建一个真实
    的 render 子任务记录并就地执行（不入队，队列串行无死锁；子任务完成后
    项目 clips 自动入列、组上记录 last_job_id）。"""
    jid = job["id"]
    params = job["params"]
    steps = params.get("steps") or []
    if not steps:
        raise RuntimeError("chain job has no steps")
    # 稳定模式：干净堆起跑（释放权重堆 + 内存碎片）。性能优先模式：保留已
    # 预热的 serve，不主动杀；若 profile 不同由 _ensure_profile 自行切换。
    if config.load_config().get("recycle_engine_after_render", True):
        print("[chain] pre-flight engine restart: 释放权重堆，保证解码余量")
        _stop_engine_and_wait(jid, timeout_s=60.0)
    else:
        print("[chain] performance-priority: keep warm engine if profile matches")
    prev_path = str(params.get("prev_video") or "")
    total = len(steps)
    for i, step in enumerate(steps):
        if _cancelled(jid):
            return
        name = step.get("name") or f"组{i + 1}"
        _update(jid, stage=f"第 {i + 1}/{total} 组 · {name}",
                progress=max(0.01, i / total))
        gp = dict(step.get("params") or {})
        gp["group_id"] = str(step.get("group_id") or gp.get("group_id") or "")
        if step.get("seamless"):
            gp["seamless"] = True
            if prev_path:
                gp["relay_prev_path"] = prev_path
        if not gp.get("prompt"):
            raise RuntimeError(f"第 {i + 1} 组（{name}）缺少提示词")
        # 创建真实的 render 子任务记录并就地执行（子任务状态完整可见）
        child = create_job("render", step.get("title") or f"链·{name}", gp)
        child = get_job(child["id"])
        with _lock:
            _chain_children[jid] = child["id"]
        # 子任务绕过了 _run_job 包装器：running 状态与 started_at 必须在这里补上，
        # 否则状态卡"排队中"、生成耗时也显示不出来
        _update(child["id"], status="running", stage="starting", started_at=time.time())
        attempts = 0
        while True:
            try:
                _run_render(child)
                break
            except Exception as exc:
                if _is_host_oom(str(exc)) and attempts < 1:
                    attempts += 1
                    _retry_render_after_oom(child["id"], exc, attempts)
                    continue
                # 子任务失败必须回写状态，否则其记录永远卡在 running
                _update(child["id"], status="failed", stage=str(exc)[:120],
                        error=str(exc)[:1500], ended_at=time.time())
                raise
        child = get_job(child["id"])
        if not child or child.get("status") != "done":
            if _cancelled(jid) or (child or {}).get("status") == "cancelled":
                # Cancellation is not a render failure. Keep the chain in the
                # cancelled state (and never show an empty "渲染失败：" line).
                _update(jid, status="cancelled", stage="cancelled by user", error="", ended_at=time.time())
                return
            err = (child or {}).get("error") or (child or {}).get("stage") or "子任务已中断"
            raise RuntimeError(f"第 {i + 1} 组（{name}）渲染失败：{str(err)[:300]}")
        prev_path = child.get("output_path") or ""
        # 组间缓冲：稳定模式在 render 完成时已停掉 serve，归还宿主权重堆；
        # 性能优先关闭回收时则保持热引擎 + 显存权重，只留 settle 时间给
        # 系统回收这一段的瞬时缓冲（减少重复加载，但内存占用持续存在）。
        settle = int(params.get("settle_seconds", 20))
        if i < total - 1 and not _cancelled(jid):
            recycle = bool(config.load_config().get("recycle_engine_after_render", True))
            _update(jid, stage=f"第 {i + 1}/{total} 组完成 · "
                    + (f"释放引擎内存并缓冲 {settle}s…" if recycle else f"热引擎保持，缓冲 {settle}s…"),
                    progress=(i + 1) / total)
            if recycle:
                if engine.is_running():
                    _stop_engine_and_wait(jid, timeout_s=60.0)
            else:
                import gc as _gc
                _gc.collect()
            for _ in range(settle):
                if _cancelled(jid):
                    return
                time.sleep(1.0)
    with _lock:
        _chain_children.pop(jid, None)
    _update(jid, status="done", stage=f"{total} 组全部完成", progress=1.0,
            ended_at=time.time())


# --------------------------------------------------------- upscale type

def _run_refmod(job: dict) -> None:
    """Bake Tela native RefMod latents with `tela refmod` (one GPU job at a time)."""
    import re as _re
    jid = job["id"]
    params = job["params"]
    cfg = config.load_config()
    sources = params.get("sources") or []
    if not sources:
        raise RuntimeError("RefMod 需要至少一个参考来源")
    raw_name = str(params.get("refmod_name") or params.get("name") or f"refmod_{jid}")
    slug = _re.sub(r"[^A-Za-z0-9_.-]+", "_", raw_name).strip("._-")[:80] or f"refmod_{jid}"
    out_dir = config.BUNDLED_MODELS / "refmods"
    out_dir.mkdir(parents=True, exist_ok=True)
    target = out_dir / f"{slug}.safetensors"
    _update(jid, stage="preparing RefMod")
    # A resident serve holds a large host weight shadow; release it before the CLI VAE load.
    if engine.is_running():
        _stop_engine_and_wait(jid, timeout_s=60.0)
    cmd = [str(config.ENGINE_EXE), "refmod"]
    for src in sources:
        if isinstance(src, dict):
            path = str(src.get("path") or "").strip()
            size_mod = src.get("size_mod")
        else:
            path = str(src).strip()
            size_mod = None
        if not path or not Path(path).is_file():
            raise RuntimeError(f"RefMod 来源文件不存在: {path}")
        spec = path.replace("\\", "/")
        if size_mod:
            spec += f":{size_mod}"
        cmd += ["--ref", spec]
    cmd += ["-o", str(target), "--device", str(cfg.get("gpu_device", 0))]
    for opt, key in (("--name", "name"), ("--concept", "concept"), ("--description", "description"),
                     ("--retention", "retention"), ("--dtype", "dtype"), ("--frames", "frames"),
                     ("--max-seconds", "max_seconds"), ("--size", "size"), ("--mask", "mask")):
        val = params.get(key)
        if val not in (None, ""):
            cmd += [opt, str(val)]
    log_path = config.LOGS_DIR / f"refmod_{jid}.log"
    env = config.engine_env(cfg)
    _update(jid, stage="baking RefMod (tela refmod)")
    with open(log_path, "w", encoding="utf-8", errors="replace") as logf:
        logf.write(" ".join(cmd) + "\n")
        logf.flush()
        proc = subprocess.Popen(
            cmd, cwd=str(config.WORKSPACE), env=env, stdout=logf, stderr=subprocess.STDOUT,
            text=True, encoding="utf-8", errors="replace",
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        while proc.poll() is None:
            if _cancelled(jid):
                proc.terminate()
                try:
                    proc.wait(timeout=10)
                except Exception:
                    proc.kill()
                return
            time.sleep(0.5)
    if proc.returncode != 0 or not target.is_file():
        tail = ""
        try:
            tail = log_path.read_text("utf-8", errors="replace")[-1200:]
        except OSError:
            pass
        raise RuntimeError(f"tela refmod failed (rc={proc.returncode}): {tail}")
    meta = {k: params.get(k) for k in ("name", "concept", "description", "retention", "dtype",
                                       "frames", "max_seconds", "size", "mask") if params.get(k) not in (None, "")}
    meta["sources"] = [s.get("path") if isinstance(s, dict) else s for s in sources]
    try:
        target.with_suffix(".json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), "utf-8")
    except OSError:
        pass
    _update(jid, status="done", stage="done", progress=1.0,
            output_path=target.as_posix(), ended_at=time.time())


def _latent_sidecar_path(path: str | Path) -> Path:
    p = Path(path)
    return p.with_name(p.name + ".json")


# Options that may be replayed with --request. Sampling schedule, seed/noise,
# prompt, references, masks and geometry are already frozen inside the request
# safetensors; passing those again would be ignored. These are the model and
# runtime switches that the request does *not* carry.
_REQUEST_REPLAY_FLAGS = {
    "--device", "--checkpoint", "--quant", "--text-encoder", "--lora",
    "--spark", "--spark-topk", "--spark-warmup", "--spark-min-rows",
    "--step-cache", "--step-cache-thresh", "--step-cache-alpha",
    "--reuse", "--reuse-blocks", "--reuse-anchor", "--reuse-schedule",
    "--ref-cache", "--swiglu-quant", "--spark-reblock-reuse", "--spectral",
}
_REQUEST_MODEL_FLAGS = {"--device", "--checkpoint", "--quant", "--text-encoder", "--lora"}
_REQUEST_RUNTIME_FLAGS = _REQUEST_REPLAY_FLAGS - _REQUEST_MODEL_FLAGS
_REQUEST_RUNTIME_KEYS = (
    "spark", "spark-topk", "spark-warmup", "spark-min-rows",
    "step-cache", "step-cache-thresh",
    "step-cache-alpha", "reuse", "reuse-blocks", "reuse-anchor",
    "reuse-schedule", "ref-cache", "swiglu-quant", "spark-reblock-reuse",
    "spectral",
)


def _request_replay_flags(args: list[str], allowed: set[str] | None = None) -> list[str]:
    """Keep only model/runtime flag pairs safe and meaningful with --request."""
    allowed = _REQUEST_REPLAY_FLAGS if allowed is None else allowed
    picked: list[str] = []
    i = 0
    while i + 1 < len(args):
        flag = str(args[i])
        if flag in allowed:
            picked += [flag, str(args[i + 1])]
            i += 2
        else:
            i += 1
    return picked


def _request_runtime_args(params: dict) -> list[str]:
    """Runtime acceleration flags that are applied while sampling a request."""
    body = tela_client.build_render_payload(params)
    runtime = {k: body[k] for k in _REQUEST_RUNTIME_KEYS if k in body}
    return _request_replay_flags(tela_client.build_render_cli_args(runtime))


def _request_path(project_id: str, jid: str) -> Path:
    """Where a new Request snapshot is written (project-scoped when possible)."""
    folder: Path | None = None
    if project_id:
        try:
            from . import projects as _projects
            if _projects.get(project_id):
                folder = _projects.asset_dir(project_id, "requests")
        except Exception:
            folder = None
    if folder is None:
        folder = config.OUTPUTS / "requests"
        folder.mkdir(parents=True, exist_ok=True)
    return folder / f"{jid}.safetensors"


def _mark_request_latent_family(path: Path) -> None:
    """Make a Tela `--request` latent decodable by `tela decode`.

    Tela 0.6.1's request-only writer emits only the `video` tensor plus the
    `tela` JSON metadata. It omits the `format`/`family` keys that
    engine::decode_latents requires, so the official decode CLI rejects it as
    "missing 'family' metadata". Add those two standard keys without touching
    tensor payloads. Note that this writer never emits audio latents: request
    replay is video-latent-only, matching the upstream `--request` behavior.
    """
    data = path.read_bytes()
    if len(data) < 8:
        raise RuntimeError("request replay output is too small to be a safetensors file")
    n = struct.unpack("<Q", data[:8])[0]
    if n <= 0 or 8 + n > len(data):
        raise RuntimeError("request replay output has an invalid safetensors header")
    try:
        header = json.loads(data[8:8 + n].decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise RuntimeError(f"request replay output has an unreadable header: {exc}") from exc
    if not isinstance(header, dict):
        raise RuntimeError("request replay output has an invalid safetensors header")
    metadata = header.get("__metadata__")
    if not isinstance(metadata, dict):
        metadata = {}
    metadata["format"] = "tela_av_latent_v1"
    metadata["family"] = "h3"
    header["__metadata__"] = metadata
    encoded = json.dumps(header, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    encoded += b" " * ((8 - len(encoded) % 8) % 8)
    tmp = path.with_name(path.name + ".meta.tmp")
    try:
        tmp.write_bytes(struct.pack("<Q", len(encoded)) + encoded + data[8 + n:])
        tmp.replace(path)
    finally:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass


def _latent_total_steps(params: dict) -> int:
    try:
        knots = str(params.get("knots") or "").strip()
        if knots:
            return max(0, len([x for x in knots.split(",") if x.strip()]) - 1)
        return max(0, int(params.get("steps") or 0))
    except (TypeError, ValueError):
        return 0


def _latent_compat_error(params: dict, mode: str) -> str:
    """User-facing validation for latent export / early-stop handoff.

    The full Tela option matrix is large; this first integration deliberately
    limits the early-stop half to single-pass H3 video renders with explicit
    audio generate/none. Full latent export (decode=off) is allowed to use the
    ordinary render features that our CLI payload conversion covers.
    """
    if not str(params.get("prompt") or "").strip():
        return "Latent 任务需要提示词"
    if params.get("shots"):
        return "Latent 导出暂不支持原生多镜头 shots"
    if params.get("fasth3_omni"):
        return "Latent 导出暂不支持 FastH3 Omni PDD 模型；请关闭 FastH3 后再交接"
    if params.get("plato_mode"):
        return "Latent 导出暂不支持 Plato Keys 小文本编码器；请关闭 Plato 后再交接"
    if params.get("seamless") or params.get("relay_source"):
        return "Latent 导出暂不支持 Ccc 无缝接力（39 帧音视频锁）"
    if params.get("remake") or params.get("remake_checkpoint"):
        return "Latent 导出暂不支持 Viggle Remake"
    if params.get("dub"):
        return "Latent 导出暂不支持仅配音 Dub"
    if params.get("latent_upscaler") or params.get("refvsr_adapter") or params.get("lu_canvas"):
        return "Latent 导出暂不支持潜空间放大 / TaoMate-RefVSR"
    if params.get("latent_save_request"):
        win = params.get("windowing") or {}
        if win.get("frames"):
            return "保存 Request 快照不支持长视频窗口化（Tela --save-request 限制）；可取消勾选继续导出 latent"
        if params.get("controlnet") or params.get("control"):
            return "保存 Request 快照暂不支持 ControlNet；可取消勾选继续导出 latent"
        if params.get("facefix"):
            return "保存 Request 快照暂不支持 FaceFix（裁切计划不写入 request）；可取消勾选继续导出 latent"
    if mode == "stop":
        if params.get("controlnet") or params.get("control"):
            return "早停交接暂不支持 ControlNet；可改用完整 latent 导出"
        if params.get("canvas") or params.get("mask") or params.get("facefix"):
            return "早停交接暂不支持局部重绘 / FaceFix"
        if params.get("extend"):
            return "早停交接暂不支持 Extend 续写"
        win = params.get("windowing") or {}
        if win.get("frames"):
            return "早停交接暂不支持长视频窗口化"
        if params.get("prefix_noise_aug") not in (None, "", 0, "0", 0.0):
            return "早停交接暂不支持 prefix-noise-aug"
        audio = params.get("audio")
        if audio in (None, ""):
            return "早停交接需要把音频模式明确设为 generate 或 none（自动 + 音频参考的未定模式暂不支持）"
        if str(audio).strip().lower() not in ("generate", "none"):
            return "早停交接仅支持 audio=generate 或 none（不支持 forced / 外部音轨）"
    return ""


def _latent_cli_model_args(profile: dict, drop_defaults: tuple[str, ...] = ()) -> list[str]:
    """Build the model/default argv for a one-shot `tela render` process."""
    cfg = config.load_config()
    d = cfg.get("defaults") or {}
    args = ["--device", str(cfg.get("gpu_device", 0))]
    ckpt = str(profile.get("checkpoint") or "").strip()
    if ckpt:
        args += ["--checkpoint", config.stage_ascii_path(ckpt)]
    quant = str(profile.get("quant") or "").strip()
    if quant:
        args += ["--quant", f"dit={quant}"]
    text_quant = str(profile.get("text_quant") or d.get("text_quant") or "").strip()
    if text_quant:
        args += ["--quant", f"text={text_quant}"]
    te = str(profile.get("text_encoder") or d.get("text_encoder") or "").strip()
    if te:
        args += ["--text-encoder", engine._resolve_text_encoder(str(te), cfg)]
    for lora in profile.get("loras") or []:
        path = str(lora.get("path") or "").strip()
        if not path:
            continue
        spec = f"{config.stage_ascii_path(path)}:{lora.get('strength', 1.0)}"
        mode = lora.get("mode")
        if mode:
            spec += f":{mode}"
        args += ["--lora", spec]
    compat_caches = ("step_cache", "spectral", "ref_tokens", "ref_cache")
    defaults = (
        ("sampler", "--sampler"), ("steps", "--steps"), ("shift", "--shift"),
        ("prompt_neg", "--prompt-neg"), ("spark", "--spark"),
        ("spark_topk", "--spark-topk"), ("spark_warmup", "--spark-warmup"),
        ("spark_min_rows", "--spark-min-rows"), ("step_cache", "--step-cache"),
        ("spectral", "--spectral"), ("ref_tokens", "--ref-tokens"),
        ("ref_cache", "--ref-cache"), ("crf", "--crf"), ("pix_fmt", "--pix-fmt"),
        ("cuda_graph", "--cuda-graph"), ("qkv_chunk", "--qkv-chunk"),
        ("strict_fastpath", "--strict-fastpath"), ("preload_codecs", "--preload-codecs"),
        ("spill_dir", "--spill-dir"),
        ("vae", "--vae"),
        ("video_vae_encode", "--video-vae"), ("video_vae_decode", "--video-vae-decode"),
        ("image_vae", "--image-vae"), ("audio_vae", "--audio-vae"),
    )
    for key, flag in defaults:
        if key in drop_defaults:
            continue
        if profile.get("remake") and key in compat_caches:
            continue
        val = d.get(key)
        if val is None or val == "":
            continue
        args += [flag, config.stage_ascii_path(str(val)) if key == "vae" else str(val)]
    return args


def _run_latent_cli(jid: str, cmd: list[str], log_path: Path, stage: str,
                    cleanup_paths: list[Path] | None = None,
                    finish_stage: str = "finishing latent output",
                    cleanup_dirs: list[Path] | None = None) -> bool:
    """Run a latent CLI child process; returns False when cancelled."""
    def cleanup_outputs() -> None:
        for p in cleanup_paths or []:
            try:
                if p.is_file():
                    p.unlink()
            except OSError:
                pass
        for d in cleanup_dirs or []:
            try:
                shutil.rmtree(d, ignore_errors=True)
            except OSError:
                pass

    _update(jid, progress=0.05, stage=stage, log_path=str(log_path))
    env = config.engine_env(config.load_config())
    last_check = 0.0
    with open(log_path, "w", encoding="utf-8", errors="replace") as logf:
        logf.write(" ".join(cmd) + "\n")
        logf.flush()
        proc = subprocess.Popen(
            cmd, cwd=str(config.WORKSPACE), env=env, stdout=logf, stderr=subprocess.STDOUT,
            text=True, encoding="utf-8", errors="replace",
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        while proc.poll() is None:
            if _cancelled(jid):
                proc.terminate()
                try:
                    proc.wait(timeout=10)
                except Exception:
                    proc.kill()
                cleanup_outputs()
                return False
            now = time.time()
            if now - last_check >= 2.0:
                last_check = now
                try:
                    tail = log_path.read_text("utf-8", errors="replace")[-4000:]
                except OSError:
                    tail = ""
                if "stages " in tail or "decode saved" in tail:
                    _update(jid, progress=0.9, stage=finish_stage)
            time.sleep(0.5)
    if proc.returncode != 0:
        cleanup_outputs()
        try:
            tail = log_path.read_text("utf-8", errors="replace")[-2200:]
        except OSError:
            tail = ""
        raise RuntimeError(f"tela {cmd[1]} failed (rc={proc.returncode}): {tail}")
    return True


def _read_latent_sidecar(path: str | Path) -> dict:
    side = _latent_sidecar_path(path)
    if not side.is_file():
        return {}
    try:
        doc = json.loads(side.read_text("utf-8"))
        return doc if isinstance(doc, dict) else {}
    except (OSError, ValueError):
        return {}


def list_latents(project_id: str) -> list[dict]:
    """List project latent files with the Ccc sidecar metadata when present."""
    from . import projects as _projects
    if not _projects.get(project_id):
        return []
    folder = _projects._folder(project_id) / "latents"
    if not folder.is_dir():
        return []
    out: list[dict] = []
    for p in folder.glob("*.safetensors"):
        try:
            st = p.stat()
        except OSError:
            continue
        meta = _read_latent_sidecar(p)
        params = meta.get("params") if isinstance(meta.get("params"), dict) else {}
        profile = meta.get("profile") if isinstance(meta.get("profile"), dict) else {}
        kind = str(meta.get("kind") or "unknown")
        stop = int(meta.get("stop_after_step") or 0)
        total = int(meta.get("total_steps") or _latent_total_steps(params))
        preview = str(meta.get("preview_path") or "")
        if preview and not Path(preview).is_file():
            preview = ""
        model = ""
        ck = profile.get("checkpoint") or params.get("checkpoint_path") or ""
        if ck:
            model = Path(str(ck)).name
        out.append({
            "name": p.name,
            "path": p.resolve().as_posix(),
            "bytes": st.st_size,
            "size_mb": round(st.st_size / (1024 * 1024), 2),
            "mtime": st.st_mtime,
            "kind": kind,
            "title": meta.get("title") or p.stem,
            "group_id": meta.get("group_id") or "",
            "group_name": meta.get("group_name") or "",
            "stop_after_step": stop,
            "total_steps": total,
            "preview_path": preview.replace("\\", "/") if preview else "",
            "seed_used": meta.get("seed_used"),
            "model": model,
            "decodable": kind != "stop",
            "resumable": kind == "stop" and stop > 0,
            "source_request": meta.get("source_request") or "",
            "latent_audio": meta.get("latent_audio"),
        })
    out.sort(key=lambda x: x.get("mtime") or 0, reverse=True)
    return out


def list_requests(project_id: str) -> list[dict]:
    """List Ccc Request snapshots (`--save-request`) for one project."""
    from . import projects as _projects
    if not _projects.get(project_id):
        return []
    folder = _projects._folder(project_id) / "requests"
    if not folder.is_dir():
        return []
    out: list[dict] = []
    for p in folder.glob("*.safetensors"):
        try:
            st = p.stat()
        except OSError:
            continue
        meta = _read_latent_sidecar(p)
        if str(meta.get("format") or "") != "ccc-request-v1" or str(meta.get("kind") or "") != "request":
            continue
        params = meta.get("params") if isinstance(meta.get("params"), dict) else {}
        profile = meta.get("profile") if isinstance(meta.get("profile"), dict) else {}
        total = int(meta.get("total_steps") or _latent_total_steps(params) or 0)
        ck = profile.get("checkpoint") or params.get("checkpoint_path") or ""
        replay_args = meta.get("replay_args")
        out.append({
            "name": p.name,
            "path": p.resolve().as_posix(),
            "bytes": st.st_size,
            "size_mb": round(st.st_size / (1024 * 1024), 3),
            "mtime": st.st_mtime,
            "created_at": meta.get("created_at"),
            "title": meta.get("title") or p.stem,
            "project_id": meta.get("project_id") or project_id,
            "group_id": meta.get("group_id") or "",
            "group_name": meta.get("group_name") or "",
            "source_job_id": meta.get("source_job_id") or "",
            "seed_used": meta.get("seed_used"),
            "total_steps": total,
            "sampler": params.get("sampler") or "",
            "cfg": params.get("cfg"),
            "shift": params.get("shift") or "",
            "size": params.get("size") or "",
            "frames": params.get("frames"),
            "prompt": params.get("prompt") or "",
            "model": Path(str(ck)).name if ck else "",
            "replayable": bool(
                isinstance(replay_args, list) and len(replay_args) >= 2
                and len(replay_args) % 2 == 0
                and all(str(x) for x in replay_args)
            ),
            "replay_flags": len(replay_args) // 2 if isinstance(replay_args, list) else 0,
        })
    out.sort(key=lambda x: x.get("mtime") or 0, reverse=True)
    return out


def _run_latent(job: dict) -> None:
    jid = job["id"]
    params = job["params"]
    mode = str(params.get("latent_mode") or "export").strip().lower()
    target = Path(job["target"])
    cfg = config.load_config()
    log_path = config.LOGS_DIR / f"latent_{jid}.log"

    if mode in ("export", "stop"):
        err = _latent_compat_error(params, mode)
        if err:
            raise RuntimeError(err)
        rparams = dict(params)
        for k in ("latent_mode", "latent_stop_step", "latent_preview", "latent_save_request", "preview",
                  "preview_force", "output_dir", "relay_source", "seamless", "generation_meta"):
            rparams.pop(k, None)
        requested_seed, actual_seed = _resolve_render_seed(rparams)
        _update(jid, seed_requested=requested_seed, seed_used=actual_seed)
        rparams["seed"] = actual_seed
        total = _latent_total_steps(rparams)
        stop_step = 0
        preview_target = str(job.get("preview_target") or "")
        if mode == "stop":
            try:
                stop_step = int(params.get("latent_stop_step") or 0)
            except (TypeError, ValueError):
                stop_step = 0
            if total < 2 or stop_step < 1 or stop_step >= total:
                raise RuntimeError(f"早停步数必须在 1..{max(0, total - 1)} 之间（当前 {stop_step}，总步数 {total}）")
        profile = _resolve_profile(params)
        save_request = bool(params.get("latent_save_request"))
        request_target: Path | None = None
        if save_request:
            request_target = _request_path(str(params.get("project_id") or ""), jid)
        if engine.is_running():
            _update(jid, stage="releasing engine memory for latent CLI")
            _stop_engine_and_wait(jid, timeout_s=90.0)
        body = tela_client.build_render_payload(rparams)
        model_args = _latent_cli_model_args(
            profile, drop_defaults=("step_cache", "spectral", "ref_tokens", "ref_cache")
            if mode == "stop" else ())
        request_replay_args = (
            _request_replay_flags(model_args) + _request_runtime_args(rparams)
            if save_request else []
        )
        cmd = [str(config.ENGINE_EXE), "render"] + model_args + tela_client.build_render_cli_args(body)
        if mode == "stop":
            cmd += ["--stop-after-step", str(stop_step)]
            if preview_target:
                cmd += ["--stop-preview", preview_target]
        if request_target is not None:
            cmd += ["--save-request", str(request_target)]
        cmd += ["-o", str(target)]
        cleanup = [target] + ([Path(preview_target)] if preview_target else [])
        if request_target is not None:
            cleanup += [request_target, _latent_sidecar_path(request_target)]
        if not _run_latent_cli(jid, cmd, log_path, f"rendering latent ({'stop-after-step ' + str(stop_step) if mode == 'stop' else 'decode=off'})", cleanup):
            return
        if not target.is_file() or target.stat().st_size <= 0:
            raise RuntimeError("tela render finished without a latent .safetensors output")
        preview_path = ""
        if preview_target:
            if not Path(preview_target).is_file() or Path(preview_target).stat().st_size <= 0:
                raise RuntimeError("tela render finished without the requested --stop-preview MP4")
            preview_path = Path(preview_target).resolve().as_posix()
        request_path = ""
        if request_target is not None:
            if not request_target.is_file() or request_target.stat().st_size <= 0:
                raise RuntimeError("tela render finished without the requested --save-request snapshot")
            request_path = request_target.resolve().as_posix()
            request_meta = {
                "format": "ccc-request-v1",
                "kind": "request",
                "created_at": time.time(),
                "title": job.get("title") or "",
                "project_id": params.get("project_id") or "",
                "group_id": params.get("group_id") or "",
                "group_name": params.get("group_name") or "",
                "source_job_id": jid,
                "seed_used": actual_seed,
                "total_steps": total,
                "profile": profile,
                "params": rparams,
                "replay_args": request_replay_args,
            }
            try:
                _latent_sidecar_path(request_target).write_text(
                    json.dumps(request_meta, ensure_ascii=False, indent=2), "utf-8")
            except OSError as exc:
                raise RuntimeError(f"request snapshot was written but metadata could not be saved: {exc}") from exc
        meta = {
            "format": "ccc-latent-v1",
            "kind": "full" if mode == "export" else "stop",
            "created_at": time.time(),
            "title": job.get("title") or "",
            "project_id": params.get("project_id") or "",
            "group_id": params.get("group_id") or "",
            "group_name": params.get("group_name") or "",
            "total_steps": total,
            "stop_after_step": stop_step,
            "preview_path": preview_path,
            "seed_used": actual_seed,
            "profile": profile,
            "params": rparams,
            "request_path": request_path,
        }
        try:
            _latent_sidecar_path(target).write_text(
                json.dumps(meta, ensure_ascii=False, indent=2), "utf-8")
        except OSError as exc:
            raise RuntimeError(f"latent output was written but metadata could not be saved: {exc}") from exc
        done_fields = dict(status="done", stage="done", progress=1.0,
                output_path=target.resolve().as_posix(), preview_path=preview_path,
                latent_kind=meta["kind"], stop_after_step=stop_step,
                total_steps=total, ended_at=time.time())
        if request_path:
            done_fields["request_path"] = request_path
        _update(jid, **done_fields)
        return

    if mode == "request":
        if params.get("latent_save_request"):
            raise RuntimeError("从 Request 重采样时不能再保存 Request 快照")
        request = Path(str(params.get("request_path") or ""))
        if not request.is_file() or request.suffix.lower() != ".safetensors":
            raise RuntimeError(f"request 文件不存在或不是 .safetensors: {request}")
        request_meta = _read_latent_sidecar(request)
        if (str(request_meta.get("format") or "") != "ccc-request-v1"
                or str(request_meta.get("kind") or "") != "request"):
            raise RuntimeError("缺少 Ccc Request 侧车元数据；请使用本工作台「同时保存 Request 快照」生成的 .safetensors")
        replay_args = request_meta.get("replay_args")
        if (not isinstance(replay_args, list) or len(replay_args) < 2
                or len(replay_args) % 2 != 0
                or not all(isinstance(x, str) and x for x in replay_args)):
            raise RuntimeError("Request 快照缺少可用的模型/运行参数（replay_args）")
        for i in range(0, len(replay_args), 2):
            if replay_args[i] not in _REQUEST_REPLAY_FLAGS:
                raise RuntimeError(f"Request 快照包含不支持的模型参数：{replay_args[i]}")
        if "--checkpoint" not in replay_args:
            raise RuntimeError("Request 快照未记录 checkpoint，无法重采样")
        saved = request_meta.get("params") if isinstance(request_meta.get("params"), dict) else {}
        profile = request_meta.get("profile") if isinstance(request_meta.get("profile"), dict) else {}
        if not str(profile.get("checkpoint") or "").strip():
            raise RuntimeError("Request 快照缺少可重放的模型 profile")
        total = int(request_meta.get("total_steps") or _latent_total_steps(saved) or 0)
        seed_used = request_meta.get("seed_used")
        if seed_used in (None, "") and saved.get("seed") is not None:
            seed_used = saved.get("seed")
        if profile.get("checkpoint") or seed_used not in (None, ""):
            _update(jid, seed_requested=seed_used or -1, seed_used=seed_used or None)
        if engine.is_running():
            _update(jid, stage="releasing engine memory for request replay")
            _stop_engine_and_wait(jid, timeout_s=90.0)
        # Re-resolve model paths (especially LoRAs) from the durable profile:
        # replay_args may point into outputs/staging, which Ccc's RAM-cleanup
        # action removes after an hour. Runtime acceleration flags still come
        # from the snapshot so the replay uses the same compute settings.
        model_args = _latent_cli_model_args(
            profile,
            drop_defaults=("sampler", "steps", "shift", "prompt_neg", "spark",
                           "spark_topk", "spark_warmup", "spark_min_rows",
                           "step_cache", "spectral", "ref_tokens", "ref_cache",
                           "crf", "pix_fmt"),
        )
        runtime_args = _request_replay_flags(replay_args, _REQUEST_RUNTIME_FLAGS)
        cmd = [str(config.ENGINE_EXE), "render"] + model_args + runtime_args
        if "--device" not in model_args:
            cmd += ["--device", str(cfg.get("gpu_device", 0))]
        cmd += ["--request", request.resolve().as_posix(), "--preview", "off", "-o", str(target)]
        if not _run_latent_cli(jid, cmd, log_path, "resampling request snapshot (sampling-only; encoding skipped)", [target]):
            return
        if not target.is_file() or target.stat().st_size <= 0:
            raise RuntimeError("tela render --request finished without a latent .safetensors output")
        _mark_request_latent_family(target)
        meta = {
            "format": "ccc-latent-v1",
            "kind": "full",
            "created_at": time.time(),
            "title": job.get("title") or "",
            "project_id": params.get("project_id") or request_meta.get("project_id") or "",
            "group_id": request_meta.get("group_id") or "",
            "group_name": request_meta.get("group_name") or "",
            "total_steps": total,
            "stop_after_step": 0,
            "preview_path": "",
            "seed_used": seed_used,
            "profile": profile,
            "params": saved,
            "latent_audio": False,
            "request_audio_mode": saved.get("audio") or "",
            "source_request": request.resolve().as_posix(),
            "source_request_title": request_meta.get("title") or "",
        }
        try:
            _latent_sidecar_path(target).write_text(
                json.dumps(meta, ensure_ascii=False, indent=2), "utf-8")
        except OSError as exc:
            raise RuntimeError(f"latent output was written but metadata could not be saved: {exc}") from exc
        _update(jid, status="done", stage="done", progress=1.0,
                output_path=target.resolve().as_posix(), latent_kind="full",
                source_request=request.resolve().as_posix(),
                total_steps=total, seed_used=seed_used, ended_at=time.time())
        return

    if mode == "decode":
        latent = Path(str(params.get("latent_path") or ""))
        if not latent.is_file() or latent.suffix.lower() != ".safetensors":
            raise RuntimeError(f"latent 文件不存在或不是 .safetensors: {latent}")
        meta = _read_latent_sidecar(latent)
        if str(meta.get("kind") or "") == "stop":
            raise RuntimeError("这是早停的半程 latent，请先「续跑后半程」，完成后再解码")
        if engine.is_running():
            _update(jid, stage="releasing engine memory for tela decode")
            _stop_engine_and_wait(jid, timeout_s=90.0)
        cmd = [str(config.ENGINE_EXE), "decode", latent.resolve().as_posix(), "-o", str(target),
               "--device", str(cfg.get("gpu_device", 0))]
        d = cfg.get("defaults") or {}
        if d.get("crf") not in (None, ""):
            cmd += ["--crf", str(d["crf"])]
        if d.get("pix_fmt"):
            cmd += ["--pix-fmt", str(d["pix_fmt"])]
        if d.get("video_codec"):
            cmd += ["--video-codec", str(d["video_codec"])]
        if d.get("video_preset"):
            cmd += ["--video-preset", str(d["video_preset"])]
        for key, flag in (("video_vae_encode", "--video-vae"),
                          ("video_vae_decode", "--video-vae-decode"),
                          ("image_vae", "--image-vae"),
                          ("audio_vae", "--audio-vae"),
                          ("spill_dir", "--spill-dir")):
            val = str(d.get(key) or "").strip()
            if val:
                cmd += [flag, val]
        if not _run_latent_cli(jid, cmd, log_path, "decoding latent (tela decode CLI)", [target]):
            return
        if not target.is_file() or target.stat().st_size <= 0:
            raise RuntimeError("tela decode finished without an MP4 output")
        _update(jid, status="done", stage="done", progress=1.0,
                output_path=target.resolve().as_posix(), source_latent=latent.resolve().as_posix(),
                ended_at=time.time())
        return

    if mode == "resume":
        latent = Path(str(params.get("latent_path") or ""))
        if not latent.is_file() or latent.suffix.lower() != ".safetensors":
            raise RuntimeError(f"latent 文件不存在或不是 .safetensors: {latent}")
        meta = _read_latent_sidecar(latent)
        if str(meta.get("kind") or "") != "stop":
            raise RuntimeError("只有早停（stop-after-step）保存的半程 latent 可以续跑")
        stop_step = int(meta.get("stop_after_step") or 0)
        saved = dict(meta.get("params") or {})
        err = _latent_compat_error(saved, "stop")
        if err:
            raise RuntimeError(f"早停 latent 元数据不兼容：{err}")
        total = _latent_total_steps(saved)
        if stop_step < 1 or stop_step >= total:
            raise RuntimeError(f"续跑步数无效（resume={stop_step}，总步数={total}）")
        profile = meta.get("profile") if isinstance(meta.get("profile"), dict) else {}
        if not profile.get("checkpoint"):
            profile = _resolve_profile(saved)
        rparams = dict(saved)
        rparams["canvas"] = latent.resolve().as_posix()
        if engine.is_running():
            _update(jid, stage="releasing engine memory for latent resume")
            _stop_engine_and_wait(jid, timeout_s=90.0)
        body = tela_client.build_render_payload(rparams)
        cmd = [str(config.ENGINE_EXE), "render"] + _latent_cli_model_args(
            profile, drop_defaults=("step_cache", "spectral", "ref_tokens", "ref_cache")) \
            + tela_client.build_render_cli_args(body) \
            + ["--resume-step", str(stop_step), "-o", str(target)]
        if not _run_latent_cli(jid, cmd, log_path, f"resuming latent at step {stop_step}", [target]):
            return
        if not target.is_file() or target.stat().st_size <= 0:
            raise RuntimeError("tela render finished without a resumed MP4 output")
        _update(jid, status="done", stage="done", progress=1.0,
                output_path=target.resolve().as_posix(), source_latent=latent.resolve().as_posix(),
                resume_step=stop_step, total_steps=total, ended_at=time.time())
        return

    raise RuntimeError(f"unknown latent mode: {mode}")


def _image_model_roots(cfg: dict) -> list[Path]:
    roots: list[Path] = []
    comfy = str(cfg.get("comfyui_models_dir") or "")
    if comfy:
        roots.append(Path(comfy))
    try:
        if not any(r.resolve() == config.BUNDLED_MODELS.resolve() for r in roots):
            roots.append(config.BUNDLED_MODELS)
    except OSError:
        roots.append(config.BUNDLED_MODELS)
    return roots


def _find_image_checkpoint(params: dict) -> Path:
    """Locate the requested H3-Image DiT (or the bundled/fallback image model)."""
    cfg = config.load_config()
    wanted = str(params.get("checkpoint_path") or "").strip()
    roots = _image_model_roots(cfg)
    if wanted:
        p = Path(wanted)
        if p.is_file():
            if p.suffix.lower() != ".safetensors" or "image" not in p.name.lower():
                raise RuntimeError(f"图片任务需要 H3-Image 的 .safetensors 模型: {p.name}")
            return p
        for root in roots:
            d = root / "diffusion_models"
            if d.is_dir():
                hits = sorted(d.rglob(p.name))
                if hits:
                    if hits[0].suffix.lower() != ".safetensors" or "image" not in hits[0].name.lower():
                        raise RuntimeError(f"图片任务需要 H3-Image 的 .safetensors 模型: {hits[0].name}")
                    return hits[0]
        raise RuntimeError(f"图片主模型不存在: {wanted}")
    for root in roots:
        d = root / "diffusion_models"
        if not d.is_dir():
            continue
        hits = sorted(p for p in d.rglob("*.safetensors")
                      if "image" in p.name.lower() and not p.name.startswith("."))
        if hits:
            return hits[0]
    raise RuntimeError("未找到 H3-Image 图片主模型（minimax_h3_image_*.safetensors）")


def _image_quant_for(path: Path) -> str:
    name = path.name.lower()
    if "int8" in name:
        return "int8"
    if "bf16" in name:
        return "bf16"
    raise RuntimeError(f"H3-Image 图片任务目前仅支持 INT8/BF16 checkpoint: {path.name}")


def _ensure_image_profile(params: dict, jid: str) -> None:
    """Switch serve to the H3-Image profile, reusing it for consecutive images."""
    ckpt = _find_image_checkpoint(params)
    wanted = str(ckpt)
    quant = _image_quant_for(ckpt)
    if (engine.is_running()
            and engine.current_checkpoint().replace("\\", "/").lower() == wanted.replace("\\", "/").lower()
            and not engine.launch_loras()
            and engine.launch_quant() == quant
            and engine.launch_sampler().lower() == "euler"
            and str(engine.launch_steps()) == "6"):
        return
    if engine.is_running():
        _update(jid, stage="switching to H3-Image profile (engine relaunch)")
        engine.stop()
    launch_cfg = config.load_config()
    defaults = launch_cfg.setdefault("defaults", {})
    for flag in ("step_cache", "spectral", "ref_tokens", "ref_cache"):
        defaults[flag] = ""
    overrides = {
        "checkpoint_path": wanted,
        "loras": [],
        "dit_quant": quant,
        "sampler": "euler",
        "steps": 6,
    }
    res = engine.start(cfg=launch_cfg, overrides=overrides)
    if not res.get("started"):
        raise RuntimeError(f"image engine failed to start: {res.get('error', '')[:400]}")


def _norm_path(value) -> str:
    return str(value or "").replace("\\", "/").rstrip("/").lower()


def _ideogram_sources(cfg: dict) -> list[tuple[str, str, Path]]:
    """Ideogram lookup order: configured ComfyUI first, project models second."""
    sources: list[tuple[str, str, Path]] = []
    comfy = str(cfg.get("comfyui_models_dir") or "").strip()
    if comfy:
        sources.append(("comfyui", "ComfyUI 模型目录", Path(comfy)))
    sources.append(("project", "项目 models", config.BUNDLED_MODELS))
    return sources


def _ideogram_plan(cfg: dict | None = None) -> dict:
    return models_scan.discover_ideogram(_ideogram_sources(cfg or config.load_config()))


def _ideogram_missing_message(plan: dict) -> str:
    missing = "\n".join(f"  - {line}" for line in (plan.get("missing") or []))
    checked = " → ".join(
        f"{s.get('label')}（{s.get('path')}）" for s in (plan.get("sources") or [])
    ) or "未配置可用的模型目录"
    return (
        "Ideogram 4.6 缺少模型：\n" + missing +
        "\n\n已按顺序检查：" + checked +
        "\n请把缺失文件放入 ComfyUI 模型目录或项目 models 的对应子目录（diffusion_models / "
        "text_encoders / vae）后重试。"
    )


def _ideogram_quant_for(path: Path, role: str) -> str:
    name = path.name.lower()
    if "int8" in name:
        return "int8"
    if "bf16" in name:
        return "bf16"
    raise RuntimeError(f"Ideogram {role} 仅支持 INT8/BF16 权重: {path.name}")


def _ensure_ideogram_profile(params: dict, jid: str) -> None:
    """Launch serve with the resolved Ideogram 4.6 DiT/TE/VAE stack.

    Component lookup is ComfyUI -> project models.  H3-only launch defaults are
    cleared on this throwaway config so they cannot be sent to the Ideogram
    family as unsupported options.
    """
    cfg = config.load_config()
    plan = _ideogram_plan(cfg)
    if not plan.get("ready"):
        raise RuntimeError(_ideogram_missing_message(plan))
    ckpt = Path(plan["checkpoint"]["path"])
    te = Path(plan["text_encoder"]["path"])
    vae = Path(plan["vae"]["path"])
    dit_quant = _ideogram_quant_for(ckpt, "DiT")
    text_quant = _ideogram_quant_for(te, "文本编码器")
    if (engine.is_running()
            and _norm_path(engine.current_checkpoint()) == _norm_path(ckpt)
            and _norm_path(engine.launch_text_encoder()) == _norm_path(te)
            and _norm_path(engine.launch_vae()) == _norm_path(vae)
            and not engine.launch_loras()
            and engine.launch_quant() == dit_quant
            and engine.launch_sampler().lower() == "euler"
            and str(engine.launch_steps()) == "12"):
        return
    if engine.is_running():
        _update(jid, stage="switching to Ideogram 4.6 profile (engine relaunch)")
        engine.stop()
    launch_cfg = config.load_config()
    defaults = launch_cfg.setdefault("defaults", {})
    # H3 launch settings that are not valid for the Ideogram family.  These are
    # cleared only on this in-memory launch config; the user's file is untouched.
    for key in ("audio_vae", "video_vae", "video_vae_encode", "video_vae_decode",
                "image_vae", "step_cache", "spectral", "ref_tokens", "ref_cache",
                "dwd_adapter", "plato_key", "spark", "spark_topk", "spark_warmup",
                "spark_min_rows", "spark_tau", "shift", "qkv_chunk", "prompt_neg"):
        defaults[key] = ""
    defaults["loras"] = []
    res = engine.start(cfg=launch_cfg, overrides={
        "checkpoint_path": ckpt.as_posix(),
        "checkpoint": "",
        "text_encoder": te.as_posix(),
        "vae": vae.as_posix(),
        "loras": [],
        "dit_quant": dit_quant,
        "text_quant": text_quant,
        "sampler": "euler",
        "steps": 12,
        "prompt_neg": "",
    })
    if not res.get("started"):
        raise RuntimeError(f"Ideogram engine failed to start: {res.get('error', '')[:600]}")


def validate_batch_guides_params(params: dict) -> str:
    """Return a user-facing reason when a render group cannot use Tela --guides."""
    guides = params.get("batch_guides") or []
    if not isinstance(guides, (list, tuple)) or not guides:
        return "批量 Guide 至少需要一个视频"
    for raw in guides:
        p = Path(str(raw))
        if not p.is_file():
            return f"Guide 视频不存在: {raw}"
        if p.suffix.lower() not in _BATCH_VIDEO_EXTS:
            return f"Guide 必须是视频文件: {p.name}"
    unsupported = (
        ("first_frame", "首帧"), ("last_frame", "尾帧"), ("extend", "Extend 续写"),
        ("shots", "多镜头"), ("windowing", "窗口化"), ("controlnet", "ControlNet"),
        ("control", "ControlNet 引导"), ("remake", "Viggle Remake"),
        ("remake_checkpoint", "Viggle Remake"), ("canvas", "画布 / 局部重绘"),
        ("mask", "遮罩 / 局部重绘"), ("facefix", "FaceFix"), ("ref_mask", "参考遮罩"),
        ("latent_upscaler", "潜空间放大"), ("refvsr_adapter", "TaoMate-RefVSR"),
        ("anyflow2", "AnyFlow 2.0"), ("pih3_dwd", "pi-H3 DWD"),
        ("fasth3_omni", "FastH3 Omni"), ("plato_mode", "Plato Keys"),
        ("dub", "Dub 配音"), ("seamless", "无缝接力"),
        ("relay_source", "无缝接力"), ("batch_save_request", "Request 保存"),
        ("save_request", "Request 保存"),
    )
    for key, label in unsupported:
        val = params.get(key)
        if val not in (None, "", False, [], {}):
            return f"批量 Guide 暂不支持「{label}」，请换用普通生成组或关闭该功能"
    refs = params.get("refs") or []
    for rf in refs:
        if not isinstance(rf, dict):
            return "批量 Guide 的 refs 格式无效"
        kind = str(rf.get("kind") or "").strip().lower()
        p = str(rf.get("path") or "")
        if kind == "video" or (not kind and Path(p).suffix.lower() in _BATCH_VIDEO_EXTS):
            return "批量 Guide 需要从列表选择视频；请移除组内普通视频参考（--guides 不能与视频 --ref 同用）"
    rt = str(params.get("ref_tokens") or "").strip().lower()
    if rt.startswith("pcrg") or rt.startswith("codec"):
        return "批量 Guide 暂不支持 ref-tokens pcrg / codec，请改为 full 或留空"
    return ""


def _parse_guides_outputs(log_path: Path, batch_dir: Path, expected: int) -> list[Path]:
    """Prefer Tela's 'clip ... out=' log lines; fall back to videos in the staging dir."""
    found: list[Path] = []
    try:
        text = log_path.read_text("utf-8", errors="replace")
    except OSError:
        text = ""
    rx = re.compile(r"\bclip i=(\d+)/(\d+) guide=.*? out=(.+?) hit=")
    for line in text.splitlines():
        m = rx.search(line)
        if m:
            found.append(Path(m.group(3)))
    if len(found) != expected:
        found = sorted(p for p in batch_dir.glob("*.mp4") if p.is_file())
    root = batch_dir.resolve()
    safe: list[Path] = []
    for p in found:
        try:
            rp = p.resolve()
        except OSError:
            continue
        if root not in rp.parents:
            continue
        if rp.is_file():
            safe.append(rp)
    return safe


def _move_unique_file(src: Path, dest_dir: Path) -> Path:
    dest = dest_dir / src.name
    n = 2
    while dest.exists():
        dest = dest_dir / f"{src.stem}_{n}{src.suffix}"
        n += 1
    shutil.move(str(src), str(dest))
    return dest


def _remove_guides_outputs(job: dict) -> tuple[bool, str]:
    """Delete only batch-video files and staging dirs Ccc created under project/output roots."""
    roots = []
    for root in (config.PROJECTS_DIR, config.SEGMENTS_DIR):
        try:
            roots.append(root.resolve())
        except OSError:
            pass
    outputs = job.get("outputs") or []
    if job.get("output_path"):
        outputs = list(outputs) + [job["output_path"]]
    for raw in outputs:
        if not raw:
            continue
        p = Path(str(raw))
        try:
            rp = p.resolve()
        except OSError:
            continue
        if not any(rp == root or root in rp.parents for root in roots):
            continue
        if p.is_file():
            try:
                p.unlink()
            except OSError as exc:
                return False, f"批量 Guide 输出删除失败: {p.name}: {exc}"
    raw = str(job.get("batch_dir") or "").strip()
    if raw:
        b = Path(raw)
        try:
            rb = b.resolve()
        except OSError:
            rb = None
        if rb is not None and b.name.startswith("_batch_") and any(
            rb == root or root in rb.parents for root in roots
        ):
            try:
                shutil.rmtree(b, ignore_errors=True)
            except OSError:
                pass
    return True, ""


def hessian_source_profile(source: str | Path) -> dict:
    """Return capture sizing/settings for an INT8/BF16 H3 checkpoint."""
    p = Path(str(source))
    low = p.name.lower()
    if p.suffix.lower() != ".safetensors":
        raise ValueError("Hessian 采集源必须是 .safetensors checkpoint")
    if any(tok in low for tok in ("int4", "nvfp4", "w4a8", "w4a4", "w4a16")):
        raise ValueError("Hessian 采集只支持源 INT8/BF16 checkpoint，不能使用 INT4/NVFP4/W4A8 模型")
    if "int8" in low:
        quant = "int8"
    elif "bf16" in low:
        quant = "bf16"
    else:
        raise ValueError("Hessian 采集源文件名需包含 int8 或 bf16，以便确认加载量化")
    image = "image" in low
    groups = ["video"] if image else ["video", "audio"]
    n_groups = len(groups)
    estimated_bytes = (
        _HESSIAN_BYTES_PER_GROUP * n_groups
        + 2 * _HESSIAN_ACT_SAMPLES_BYTES * n_groups
        + _HESSIAN_FILE_OVERHEAD
    )
    return {
        "kind": "image" if image else "video",
        "quant": quant,
        "groups": groups,
        "steps": 6 if image else 25,
        "frames": 1 if image else 5,
        "estimated_bytes": estimated_bytes,
        "size_gb": round(estimated_bytes / (1024 ** 3), 2),
    }


def _hessian_manifest_groups(path: str | Path) -> list[str]:
    root = Path(path)
    groups: list[str] = []
    if (root / "manifest.json").is_file():
        groups.append("root")
    for name in ("video", "audio"):
        if (root / name / "manifest.json").is_file():
            groups.append(name)
    return groups


def _remove_hessian_capture(job: dict) -> tuple[bool, str]:
    """Delete only Ccc-owned captures under models/hessians (never arbitrary paths)."""
    raw = str(job.get("hessian_path") or "").strip()
    if not raw:
        return True, ""
    try:
        root = (config.BUNDLED_MODELS / "hessians").resolve()
        target = Path(raw).resolve()
    except OSError as exc:
        return False, f"Hessian 目录无法解析: {exc}"
    if target == root or root not in target.parents:
        return False, "拒绝删除 models/hessians 之外的路径"
    if target.exists():
        try:
            shutil.rmtree(target)
        except OSError as exc:
            return False, f"Hessian 目录删除失败: {exc}"
    return True, ""


def list_hessian_captures() -> list[dict]:
    """List complete/partial Ccc Hessian capture directories for quantize UI/API."""
    root = config.BUNDLED_MODELS / "hessians"
    if not root.is_dir():
        return []
    out: list[dict] = []
    try:
        dirs = [d for d in root.iterdir() if d.is_dir()]
    except OSError:
        return []
    for d in dirs:
        groups = _hessian_manifest_groups(d)
        if not groups:
            continue
        meta: dict = {}
        side = d / "ccc-hessian.json"
        if side.is_file():
            try:
                meta = json.loads(side.read_text("utf-8"))
            except (OSError, ValueError):
                meta = {}
            if not isinstance(meta, dict):
                meta = {}
        expected = meta.get("groups") if isinstance(meta.get("groups"), list) else []
        complete = bool(groups) and all(str(g) in groups for g in expected)
        total = meta.get("bytes")
        if not isinstance(total, (int, float)) or total < 0:
            try:
                total = sum(p.stat().st_size for p in d.rglob("*") if p.is_file())
            except OSError:
                total = 0
        try:
            mtime = d.stat().st_mtime
        except OSError:
            mtime = 0.0
        out.append({
            "id": d.name,
            "path": d.resolve().as_posix(),
            "name": str(meta.get("title") or d.name),
            "source": str(meta.get("source") or ""),
            "source_name": str(meta.get("source_name") or ""),
            "model_kind": str(meta.get("model_kind") or ""),
            "quant": str(meta.get("quant") or ""),
            "prompt": str(meta.get("prompt") or ""),
            "prompts": meta.get("prompts") or ([meta.get("prompt")] if meta.get("prompt") else []),
            "clips": meta.get("clips"),
            "size": str(meta.get("size") or ""),
            "seed_used": meta.get("seed_used"),
            "frames": meta.get("frames"),
            "steps": meta.get("steps"),
            "groups": groups,
            "complete": complete,
            "bytes": int(total),
            "size_gb": round(float(total) / (1024 ** 3), 2),
            "created_at": meta.get("created_at") or mtime,
            "mtime": mtime,
        })
    out.sort(key=lambda x: float(x.get("created_at") or 0), reverse=True)
    return out


def _run_hessian(job: dict) -> None:
    """Capture official live DiT Hessians via `tela render --capture-hessians`."""
    jid = job["id"]
    params = job["params"]
    target = Path(job["target"])
    out_dir = target.parent
    src = Path(str(params.get("hessian_source") or ""))
    if not src.is_file():
        raise RuntimeError(f"Hessian 源 checkpoint 不存在: {src}")
    try:
        spec = hessian_source_profile(src)
    except ValueError as exc:
        raise RuntimeError(str(exc)) from exc
    raw_prompts = params.get("hessian_prompts")
    if isinstance(raw_prompts, (list, tuple)) and raw_prompts:
        prompts = [str(p or "").strip() for p in raw_prompts]
    else:
        prompts = [str(params.get("hessian_prompt") or "").strip()]
    prompts = [p for p in prompts if p]
    if not prompts:
        raise RuntimeError("Hessian 采集需要至少一条非空校准 prompt")
    if len(prompts) > 16:
        raise RuntimeError("Hessian 校准提示词最多 16 条")
    if any(p.startswith("@") for p in prompts):
        raise RuntimeError("Hessian 校准 prompt 不能以 @ 开头（Tela 会当作 prompt 文件）")
    prompt = prompts[0]
    try:
        steps = int(params.get("hessian_steps") or spec["steps"])
    except (TypeError, ValueError) as exc:
        raise RuntimeError("Hessian 采样步数需要是整数") from exc
    if steps < 1 or steps > spec["steps"]:
        raise RuntimeError(f"Hessian 采样步数需在 1..{spec['steps']} 之间")
    size = str(params.get("hessian_size") or ("1024x1024" if spec["kind"] == "image" else "768x768")).strip()
    if not re.match(r"^(?:\d+x\d+|\d+(?:\.\d+)?mp)$", size, re.I):
        raise RuntimeError(f"Hessian size 格式无效: {size}")
    if spec["kind"] == "image":
        frames = 1
    else:
        try:
            frames = int(params.get("hessian_frames") or spec["frames"])
        except (TypeError, ValueError) as exc:
            raise RuntimeError("Hessian 帧数需要是整数") from exc
        if frames < 1 or frames > 121:
            raise RuntimeError("Hessian 视频帧数需在 1..121 之间")
    requested_seed, actual_seed = _resolve_render_seed({"seed": params.get("hessian_seed", -1)})
    clip_seeds: list[int] = []
    for i in range(len(prompts)):
        seed = actual_seed + i
        if seed > 2_147_483_647:
            seed = (seed - 1) % 2_147_483_647 + 1
        clip_seeds.append(seed)
    _update(jid, seed_requested=requested_seed, seed_used=actual_seed,
            hessian_prompts=prompts, hessian_clips=len(prompts), hessian_steps=steps)

    need = int(spec["estimated_bytes"]) + 2 * 1024 ** 3
    probe = out_dir
    while not probe.exists():
        probe = probe.parent
    try:
        free = shutil.disk_usage(probe).free
    except OSError as exc:
        raise RuntimeError(f"无法检查 Hessian 输出磁盘空闲空间: {exc}") from exc
    if free < need:
        raise RuntimeError(
            f"Hessian 采集预计需要 {spec['size_gb']:.2f} GiB，另需约 2 GiB 余量；"
            f"当前磁盘仅剩 {free / (1024 ** 3):.2f} GiB"
        )
    if out_dir.exists() and any(out_dir.iterdir()):
        raise RuntimeError(f"Hessian 输出目录不是空目录: {out_dir}")

    if engine.is_running():
        _update(jid, stage="释放引擎显存以采集 Hessian")
        _stop_engine_and_wait(jid, timeout_s=90.0)
    out_dir.mkdir(parents=True, exist_ok=True)

    profile = {
        "checkpoint": str(src),
        "quant": spec["quant"],
        "loras": [],
        "text_encoder": "",
        "text_quant": "",
    }
    model_args = _latent_cli_model_args(
        profile,
        drop_defaults=("sampler", "steps", "shift", "prompt_neg", "spark", "spark_topk",
                       "spark_warmup", "spark_min_rows", "step_cache", "spectral",
                       "ref_tokens", "ref_cache", "cuda_graph"),
    )
    base_cmd = [str(config.ENGINE_EXE), "render"] + model_args + [
        "--lora", "none",
        "--sampler", "euler",
        "--steps", str(steps),
        "--cfg", "1.0",
        "--shift", "12/3",
        "--spark", "off",
        "--cuda-graph", "off",
        "--size", size,
        "--frames", str(frames),
        "--audio", "none" if spec["kind"] == "image" else "generate",
        "--decode", "off",
        "--capture-hessians", str(out_dir),
    ]
    clip_logs: list[Path] = []
    clip_targets: list[Path] = []
    _update(
        jid, progress=0.02,
        stage=f"采集 Hessian（{len(prompts)} 条提示词 · tela render --capture-hessians）",
        hessian_expected_bytes=int(spec["estimated_bytes"]),
        hessian_groups=spec["groups"],
        hessian_kind=spec["kind"],
        hessian_quant=spec["quant"],
        hessian_prompts=prompts,
        hessian_clips=len(prompts),
        hessian_steps=steps,
    )
    for idx, clip_prompt in enumerate(prompts):
        clip_target = target if idx == 0 else out_dir / f"capture_{idx + 1:02d}.safetensors"
        log_path = config.LOGS_DIR / f"hessian_{jid}_{idx + 1:02d}.log"
        clip_targets.append(clip_target)
        clip_logs.append(log_path)
        cmd = base_cmd + [
            "--seed", str(clip_seeds[idx]),
            "--prompt", clip_prompt,
            "-o", str(clip_target),
        ]
        capture_stage = (
            f"采集 Hessian（第 {idx + 1}/{len(prompts)} 条 · "
            f"H3-{spec['kind']} · {steps} 步 × 200 层，I/O 密集）"
        )
        _update(jid, stage=capture_stage, log_path=str(log_path), hessian_logs=[str(p) for p in clip_logs])
        ok = _run_latent_cli(
            jid, cmd, log_path, capture_stage, [clip_target],
            finish_stage="finalizing Hessian calibration", cleanup_dirs=[out_dir],
        )
        if not ok:
            return
        _update(
            jid, progress=min(0.9, 0.05 + 0.85 * (idx + 1) / len(prompts)),
            stage=f"已采集 {idx + 1}/{len(prompts)} 条，准备下一阶段",
        )
    combined_log = config.LOGS_DIR / f"hessian_{jid}.log"
    try:
        with open(combined_log, "w", encoding="utf-8", errors="replace") as out:
            for idx, lp in enumerate(clip_logs):
                out.write(f"===== HESSIAN CLIP {idx + 1}/{len(prompts)} prompt={prompts[idx]!r} =====\n")
                if lp.is_file():
                    out.write(lp.read_text("utf-8", errors="replace"))
                out.write("\n")
        _update(jid, log_path=str(combined_log), hessian_combined_log=str(combined_log))
    except OSError:
        if clip_logs:
            _update(jid, log_path=str(clip_logs[-1]))
    try:
        layers: dict[str, int] = {}
        blocks: dict[str, int] = {}
        manifests: dict[str, str] = {}
        for group in spec["groups"]:
            mp = out_dir / group / "manifest.json"
            if not mp.is_file():
                raise RuntimeError(f"Tela 完成但缺少 Hessian manifest: {group}/manifest.json")
            try:
                doc = json.loads(mp.read_text("utf-8"))
            except (OSError, ValueError) as exc:
                raise RuntimeError(f"Hessian manifest 无法读取: {group}: {exc}") from exc
            count = len(doc.get("layers") or []) if isinstance(doc, dict) else 0
            if count < 200:
                raise RuntimeError(f"Hessian manifest 层数不足: {group} 只有 {count}/200 层")
            clip_count = int(doc.get("clips") or 0) if isinstance(doc, dict) else 0
            if clip_count != len(prompts):
                raise RuntimeError(
                    f"Hessian manifest 累积 clip 数不符: {group} 为 {clip_count}，预期 {len(prompts)}"
                )
            n_blocks = len(list((out_dir / group).glob("block_*.bin")))
            if n_blocks < 50:
                raise RuntimeError(f"Hessian 分块文件不足: {group} 只有 {n_blocks}/50 块")
            layers[group] = count
            blocks[group] = n_blocks
            manifests[group] = mp.relative_to(out_dir).as_posix()
        scales = out_dir / "h3-act-scales.safetensors"
        if not scales.is_file() or scales.stat().st_size <= 0:
            raise RuntimeError("Tela 完成但缺少根 act-scales: h3-act-scales.safetensors")
        for clip_target in clip_targets:
            if not clip_target.is_file() or clip_target.stat().st_size <= 0:
                raise RuntimeError(f"Tela 完成但没有生成 Hessian 采集 latent 输出: {clip_target.name}")
        total_bytes = sum(p.stat().st_size for p in out_dir.rglob("*") if p.is_file())
        meta = {
            "format": "ccc-hessian-v1",
            "kind": "hessian",
            "created_at": time.time(),
            "job_id": jid,
            "title": job.get("title") or "",
            "source": src.resolve().as_posix(),
            "source_name": src.name,
            "model_kind": spec["kind"],
            "quant": spec["quant"],
            "prompt": prompt,
            "prompts": prompts,
            "clips": len(prompts),
            "size": size,
            "frames": frames,
            "sampler": "euler",
            "steps": steps,
            "cfg": 1.0,
            "shift": "12/3",
            "seed_requested": requested_seed,
            "seed_used": actual_seed,
            "seeds_used": clip_seeds,
            "groups": spec["groups"],
            "layers_per_group": layers,
            "blocks_per_group": blocks,
            "manifests": manifests,
            "capture_latent": target.name,
            "capture_latents": [p.name for p in clip_targets],
            "clip_logs": [p.name for p in clip_logs],
            "bytes": total_bytes,
            "size_gb": round(total_bytes / (1024 ** 3), 2),
        }
        sidecar = out_dir / "ccc-hessian.json"
        sidecar.write_text(json.dumps(meta, ensure_ascii=False, indent=2), "utf-8")
        _update(
            jid, status="done", stage="done", progress=1.0,
            output_path=target.resolve().as_posix(),
            hessian_path=out_dir.resolve().as_posix(),
            hessian_groups=spec["groups"],
            hessian_layers=layers,
            hessian_bytes=total_bytes,
            hessian_prompts=prompts,
            hessian_clips=len(prompts),
            hessian_steps=steps,
            hessian_sidecar=sidecar.resolve().as_posix(),
            ended_at=time.time(),
        )
    except Exception:
        shutil.rmtree(out_dir, ignore_errors=True)
        raise


def _run_guides(job: dict) -> None:
    """Run official `tela render --guides` once, then publish every output into project videos/."""
    jid = job["id"]
    params = job["params"]
    batch_dir = Path(job["target"])
    dest_dir = batch_dir.parent
    guides = [Path(str(p)) for p in (params.get("batch_guides") or [])]
    err = validate_batch_guides_params(params)
    if err:
        raise RuntimeError(err)
    if batch_dir.exists():
        shutil.rmtree(batch_dir, ignore_errors=True)
    batch_dir.mkdir(parents=True, exist_ok=True)
    list_path = batch_dir / "guides.txt"
    list_path.write_text(
        "\n".join(p.as_posix() for p in guides) + "\n",
        encoding="utf-8",
    )

    profile = _resolve_profile(params)
    rparams = dict(params)
    rparams.pop("batch_guides", None)
    rparams.pop("output_dir", None)
    rparams["preview"] = "off"
    body = tela_client.build_render_payload(rparams)
    model_args = _latent_cli_model_args(profile)
    cmd = [str(config.ENGINE_EXE), "render"] + model_args + [
        "--guides", str(list_path),
        "--name", "%date:yyyy-MM-dd%_%counter%_%guide%_s%seed%",
        "-o", batch_dir.as_posix() + "/",
    ] + tela_client.build_render_cli_args(body)

    if engine.is_running():
        _update(jid, stage="释放引擎显存以运行批量 Guide")
        _stop_engine_and_wait(jid, timeout_s=90.0)
    log_path = config.LOGS_DIR / f"guides_{jid}.log"
    _update(
        jid, progress=0.02,
        stage=f"批量 Guide（{len(guides)} 个视频，同一提示词/参数）",
        log_path=str(log_path),
        batch_count=len(guides),
    )
    ok = _run_latent_cli(
        jid, cmd, log_path, f"批量 Guide 1/{len(guides)}",
        finish_stage="writing batch guide outputs",
        cleanup_dirs=[batch_dir],
    )
    if not ok:
        return

    moved: list[Path] = []
    try:
        outputs = _parse_guides_outputs(log_path, batch_dir, len(guides))
        if len(outputs) != len(guides):
            raise RuntimeError(
                f"Tela 批量 Guide 完成但输出数量不符: {len(outputs)}/{len(guides)}"
            )
        dest_dir.mkdir(parents=True, exist_ok=True)
        for src in outputs:
            if not src.is_file() or src.stat().st_size <= 0:
                raise RuntimeError(f"Tela 批量 Guide 输出为空: {src}")
            moved.append(_move_unique_file(src, dest_dir))
        shutil.rmtree(batch_dir, ignore_errors=True)
        out_list = [p.resolve().as_posix() for p in moved]
        _update(
            jid, status="done", stage=f"done · {len(out_list)} 个视频",
            progress=1.0, output_path=out_list[0],
            outputs=out_list, ended_at=time.time(),
        )
    except Exception:
        for p in moved:
            try:
                p.unlink(missing_ok=True)
            except OSError:
                pass
        shutil.rmtree(batch_dir, ignore_errors=True)
        raise


def _run_quantize(job: dict) -> None:
    """Bake an INT4/W4A8 or NVFP4 checkpoint with the official `tela quantize` CLI."""
    jid = job["id"]
    params = job["params"]
    target = Path(job["target"])
    src = Path(str(params.get("quantize_source") or ""))
    if not src.is_file():
        raise RuntimeError(f"量化源 checkpoint 不存在: {src}")
    fmt = str(params.get("quantize_format") or "").lower()
    if fmt not in ("int4", "nvfp4"):
        raise RuntimeError(f"不支持的量化格式: {fmt}")
    cmd = [str(config.ENGINE_EXE), "quantize", "--in", str(src), "--format", fmt, "-o", str(target)]
    had = str(params.get("quantize_hadamard") or "").strip().lower()
    if had in ("none", "16"):
        cmd += ["--hadamard", had]
    av = params.get("quantize_av_lambda")
    if av not in (None, ""):
        cmd += ["--av-lambda", str(av)]
    keep = str(params.get("quantize_keep_int8_blocks") or "").strip()
    if keep:
        cmd += ["--keep-int8-blocks", keep]
    for key, flag in (("quantize_act_scales", "--act-scales"), ("quantize_hessians", "--hessians")):
        val = str(params.get(key) or "").strip()
        if val:
            cmd += [flag, val]
    lora = str(params.get("quantize_lora") or "").strip()
    if lora:
        cmd += ["--lora", lora]
    if engine.is_running():
        _update(jid, stage="释放引擎显存以运行 tela quantize")
        _stop_engine_and_wait(jid, timeout_s=90.0)
    target.parent.mkdir(parents=True, exist_ok=True)
    log_path = config.LOGS_DIR / f"quantize_{jid}.log"
    _update(jid, progress=0.02, stage="量化烘焙（tela quantize）", log_path=str(log_path))
    ok = _run_latent_cli(
        jid, cmd, log_path, "量化烘焙（tela quantize）", [target],
        finish_stage="writing quantized checkpoint",
    )
    if not ok:
        return
    if not target.is_file() or target.stat().st_size <= 0:
        raise RuntimeError("Tela quantize 完成但没有生成输出 checkpoint")
    _update(jid, status="done", stage="done", progress=1.0,
            output_path=target.as_posix(), ended_at=time.time())


def _run_image(job: dict) -> None:
    jid = job["id"]
    params = job["params"]
    ckpt_hint = str(params.get("checkpoint_path") or "").lower()
    is_ideogram = str(params.get("image_family") or "").startswith("ideogram") \
        or "ideogram" in ckpt_hint
    if is_ideogram:
        _ensure_ideogram_profile(params, jid)
    else:
        _ensure_image_profile(params, jid)
    _update(jid, stage="generating Ideogram 4.6 image" if is_ideogram else "generating H3 image")
    requested_seed, actual_seed = _resolve_render_seed(params)
    _update(jid, seed_requested=requested_seed, seed_used=actual_seed)
    base = {
        "prompt": params.get("prompt", ""),
        "seed": actual_seed,
        "steps": 12 if is_ideogram else 6,
        "sampler": "euler",
        "cfg": 1.0,
        "response_format": "b64_json",
        "output_format": "png",
    }
    size = str(params.get("size") or "").strip()
    if is_ideogram:
        # "auto": omit size so Tela uses 1024x1024 for T2I or ref[0]'s size for
        # edits (required for pixel-exact --snapback).  Explicit sizes pass through.
        if size and size.lower() != "auto":
            base["size"] = size
        snap = params.get("snapback", "on")
        if isinstance(snap, bool):
            snap = "on" if snap else "off"
        base["snapback"] = "off" if str(snap).lower() in ("off", "0", "false") else "on"
    else:
        base["size"] = size or "1024x1024"
    if params.get("prompt_neg") and not is_ideogram:
        base["prompt-neg"] = str(params["prompt_neg"])
    refs = []
    for r in (params.get("refs") or []):
        p = r.get("path") if isinstance(r, dict) else r
        if p:
            refs.append(str(p).replace("\\", "/"))
    if refs:
        base["refs"] = refs
    b64 = tela_client.generate_image(base)
    if not b64:
        raise RuntimeError("engine returned no image data")
    import base64 as _b64
    target = job["target"]
    with open(target, "wb") as f:
        f.write(_b64.b64decode(b64))
    _update(jid, status="done", stage="done", progress=1.0,
            output_path=target.replace("\\", "/"), ended_at=time.time())


def _run_upscale(job: dict) -> None:
    jid = job["id"]
    params = job["params"]
    cfg = config.load_config()
    # park serve weights so the CLI process has VRAM headroom (single-GPU)
    if engine.is_running():
        _update(jid, stage="parking engine VRAM")
        tela_client.free_vram()
        time.sleep(2.0)
    _update(jid, stage="upscaling (tela CLI)")
    extra = list(params.get("extra_args") or [])
    env = config.engine_env(cfg)
    ffmpeg_ops.run_upscale(
        str(config.ENGINE_EXE), params["src"], job["target"],
        params.get("upscaler", "relayvsr"), cfg.get("comfyui_models_dir", ""),
        extra=extra, env=env,
        log_cb=lambda m: _update(jid, stage=m[:120]),
    )
    _update(jid, status="done", stage="done", progress=1.0,
            output_path=job["target"].replace("\\", "/"), ended_at=time.time())


# ----------------------------------------------------------- merge type

def _run_merge(job: dict) -> None:
    jid = job["id"]
    params = job["params"]
    cfg = config.load_config()
    edit = {**cfg.get("edit", {}), **(params.get("edit") or {})}
    clips = [ffmpeg_ops.MergeClip(**c) for c in params["clips"]]

    def cb(p: float, stage: str) -> None:
        if not _cancelled(jid):
            _update(jid, progress=max(0.02, min(0.99, p)), stage=stage[:120])

    ffmpeg_ops.merge_multitrack(
        clips, job["target"],
        base_cfg=cfg,
        overlays=params.get("overlays") or [],
        audio_tracks=params.get("audio_tracks") or [],
        protect_frames=int(edit.get("color_protect_frames", 12)),
        strength=float(edit.get("color_match_strength", 0.6)),
        base_index=int(edit.get("color_match_base", 0)),
        audio_mode=edit.get("audio_mode", "transition"),
        color_match_mode=str(edit.get("color_match_mode", "base")),
        encoder=str(edit.get("merge_encoder", "x264")),
        base_visible=bool(params.get("base_visible", True)),
        base_audio=bool(params.get("base_audio", True)),
        progress_cb=cb,
    )
    if _cancelled(jid):
        return
    _update(jid, status="done", stage="done", progress=1.0,
            output_path=job["target"].replace("\\", "/"), ended_at=time.time())
