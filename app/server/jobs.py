"""Serial job queue with disk persistence.

tela keeps weights resident in VRAM -> exactly one GPU job at a time. The
queue is FIFO; render/upscale/merge all run through the same worker thread.
Every job persists a sidecar JSON (full params) into outputs/library for the
gallery and one-click parameter replay.
"""
from __future__ import annotations

import json
import queue as pyqueue
import secrets
import shutil
import threading
import time
import uuid
from pathlib import Path

from . import config, engine, ffmpeg_ops, output_names, tela_client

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
    out_dir = {"render": config.SEGMENTS_DIR, "upscale": config.UPSCALED_DIR,
               "merge": config.MERGED_DIR, "image": config.IMAGES_DIR,
               "chain": config.MERGED_DIR}[jtype]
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
                elif jtype == "render":
                    out_dir = _projects.asset_dir(p_id, "videos")
                elif jtype == "upscale":
                    out_dir = _projects.asset_dir(p_id, "upscaled")
        except Exception:
            pass
    # custom output directory (explicit override, e.g. user-typed export path)
    custom = params.get("output_dir")
    if custom:
        Path(custom).mkdir(parents=True, exist_ok=True)
        out_dir = Path(custom)
    ext = ".png" if jtype == "image" else ".mp4"
    named_target = output_names.allocate(jtype, out_dir)
    target = named_target if named_target is not None else out_dir / f"{jid}{ext}"
    job = {
        "id": jid, "type": jtype, "title": title,
        "status": "queued", "stage": "", "progress": 0.0,
        "params": params, "engine_job_id": "", "output_path": "",
        "error": "", "created_at": time.time(),
        "started_at": 0.0, "ended_at": 0.0,
        "target": str(target),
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
    if also_file and out:
        p = _P(out)
        if p.exists():
            try:
                p.unlink()
            except OSError as exc:
                return {"ok": False, "error": f"文件删除失败: {exc}"}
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
        _run_image(job)
    elif jtype == "upscale":
        _run_upscale(job)
    elif jtype == "merge":
        _run_merge(job)
    elif jtype == "chain":
        _run_chain(job)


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


def _ensure_profile(params: dict, jid: str) -> None:
    """Make sure the running serve matches the project's saved model combo
    (checkpoint + accel/other loras with strengths). Falls back to config
    defaults when the project has no saved combo."""
    from . import projects as _projects
    wanted_ckpt = params.get("checkpoint_path") or ""
    wanted_loras = None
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
    # A saved model may have been renamed/removed. Resolve before comparing the
    # launch signature, otherwise every job would relaunch the engine with the
    # same stale path even after engine.start() falls back to the first model.
    wanted_ckpt = engine.resolve_checkpoint_for_profile(wanted_ckpt or "")
    wanted_sig = f"{(wanted_ckpt or '').replace(chr(92), '/')}|{'|'.join(str(l['path']) + ':' + str(l.get('strength')) for l in (wanted_loras or []))}"
    if engine.is_running() and engine.launch_sig() == wanted_sig:
        return
    if engine.is_running():
        _update(jid, stage="switching to project model profile (engine relaunch)")
        engine.stop()
    res = engine.start(overrides={"checkpoint_path": wanted_ckpt,
                                  "loras": wanted_loras or []})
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


def _run_render(job: dict) -> None:
    jid = job["id"]
    params = job["params"]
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
    payload = tela_client.build_render_payload({**params, "seed": actual_seed})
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

def _run_image(job: dict) -> None:
    jid = job["id"]
    params = job["params"]
    _ensure_engine()
    _ensure_checkpoint(params.get("checkpoint_path"), jid)
    _update(jid, stage="generating image")
    base = {
        "prompt": params.get("prompt", ""),
        "size": params.get("size", "1024x1024"),
        "seed": int(params["seed"]) if int(params.get("seed", -1)) > 0 else "random",
        "response_format": "b64_json",
    }
    refs = [r["path"] for r in (params.get("refs") or []) if r.get("path")]
    b64 = ""
    if refs:
        # reference-conditioned edit channel; fall back to plain T2I if the
        # engine rejects the request shape
        _update(jid, stage="generating image (reference edit)")
        try:
            b64 = tela_client.edit_image({**base, "image": refs[0], "refs": refs})
        except tela_client.TelaError as exc:
            _update(jid, stage=f"edit channel rejected ({str(exc)[:80]}); falling back to T2I")
    if not b64:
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

    ffmpeg_ops.merge_clips(
        clips, job["target"],
        base_cfg=cfg,
        protect_frames=int(edit.get("color_protect_frames", 12)),
        strength=float(edit.get("color_match_strength", 0.6)),
        base_index=int(edit.get("color_match_base", 0)),
        audio_mode=edit.get("audio_mode", "transition"),
        color_match_mode=str(edit.get("color_match_mode", "base")),
        progress_cb=cb,
    )
    if _cancelled(jid):
        return
    _update(jid, status="done", stage="done", progress=1.0,
            output_path=job["target"].replace("\\", "/"), ended_at=time.time())
