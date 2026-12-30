"""tela serve process lifecycle manager.

Single-instance constraint: tela keeps weights resident in VRAM, so only one
serve process may run at a time. All GPU jobs go through this instance.
"""
from __future__ import annotations

import json
import subprocess
import threading
import time
import re
from pathlib import Path

import httpx

from . import config, netports

_state_lock = threading.Lock()
_start_lock = threading.Lock()   # serializes whole start()/stop() sequences
_proc: subprocess.Popen | None = None
_port: int = 0
_current_ckpt: str = ""          # checkpoint the running serve was launched with
_launch_loras: list = []          # loras the running serve was launched with
_launch_sig: str = ""            # profile signature (ckpt + loras)
_launch_quant: str = ""          # dit quantization the running serve was launched with
_launch_sampler: str = ""        # sampler used for this launch (image profile guard)
_launch_steps: str = ""          # steps used for this launch (image profile guard)
_launch_dwd: str = ""            # pi-H3 DWD adapter served as a launch default
_launch_text_encoder: str = ""   # text encoder served as a launch default
_launch_plato: str = ""          # Plato Key projection served as a launch default
_launch_vae: str = ""            # explicit family VAE served as a launch default
_log_file = config.LOGS_DIR / "engine.log"


def current_checkpoint() -> str:
    return _current_ckpt


def launch_loras() -> list:
    return list(_launch_loras)


def launch_sig() -> str:
    return _launch_sig


def launch_quant() -> str:
    return _launch_quant


def launch_sampler() -> str:
    return _launch_sampler


def launch_steps() -> str:
    return _launch_steps


def launch_dwd() -> str:
    return _launch_dwd


def launch_text_encoder() -> str:
    return _launch_text_encoder


def launch_plato() -> str:
    return _launch_plato


def launch_vae() -> str:
    return _launch_vae


def base_url() -> str:
    return f"http://127.0.0.1:{_port}"


def is_running() -> bool:
    with _state_lock:
        return _proc is not None and _proc.poll() is None


def get_port() -> int:
    return _port


def _append_log(line: str) -> None:
    try:
        with open(_log_file, "a", encoding="utf-8", errors="replace") as f:
            f.write(line.rstrip() + "\n")
    except OSError:
        pass


def _first_available_checkpoint() -> str:
    """First usable bundled main model (same order as the project dropdown)."""
    root = config.BUNDLED_MODELS / "diffusion_models"
    try:
        files = [p for p in root.iterdir()
                 if p.is_file() and p.suffix.lower() == ".safetensors" and not p.name.startswith(".")]
    except OSError:
        return ""
    if not files:
        return ""
    files.sort(key=lambda p: p.name.lower())
    return str(files[0])


def _usable_checkpoint(ckpt: str) -> str:
    if ckpt and Path(ckpt).is_file():
        return ckpt
    fallback = _first_available_checkpoint()
    if fallback:
        if ckpt:
            _append_log(f"[engine] checkpoint missing: {ckpt}; fallback to first available: {fallback}")
        return fallback
    return ckpt


def resolve_checkpoint_for_profile(wanted: str = "") -> str:
    """Resolve the project's checkpoint to a real file for profile comparisons.
    Empty → config default. Missing file → first available bundled model.
    """
    if wanted and Path(wanted).is_file():
        return wanted
    if not wanted:
        return _resolve_checkpoint(config.load_config())
    return _usable_checkpoint(wanted)


def _resolve_checkpoint(cfg: dict) -> str:
    d = cfg["defaults"]
    ckpt = d.get("checkpoint_path") or ""
    if not ckpt and d.get("checkpoint"):
        for cand in (config.BUNDLED_MODELS / "diffusion_models",
                     Path(cfg["comfyui_models_dir"]) / "diffusion_models"):
            if cand.is_dir():
                hits = list(cand.rglob(d["checkpoint"]))
                if hits:
                    ckpt = str(hits[0])
                    break
        ckpt = ckpt or d["checkpoint"]
    return _usable_checkpoint(ckpt)


def _resolve_text_encoder(te: str, cfg: dict) -> str:
    """解析 text_encoder 配置：裸文件名 → 依次搜索内置/ComfyUI text_encoders 目录。

    此前 serve 从未收到 --text-encoder，tela 按默认家族名自搜索——用户在设置页
    选的社区编码器（如 heretic int8）从来就没生效过。"""
    p = Path(te)
    if p.is_file() or p.is_dir():
        return str(p)
    name = Path(te).name
    roots = [config.BUNDLED_MODELS / "text_encoders"]
    comfy = cfg.get("comfyui_models_dir")
    if comfy and Path(comfy).is_dir():
        roots.append(Path(comfy) / "text_encoders")
        roots.append(Path(comfy) / "clip")
    for root in roots:
        cand = root / name
        if cand.is_file():
            return str(cand)
    return te   # 交给 tela 自搜索（找不到时由引擎报错）


def _build_serve_args(cfg: dict, port: int) -> list[str]:
    global _current_ckpt, _launch_quant, _launch_sampler, _launch_steps, _launch_dwd
    global _launch_text_encoder, _launch_plato, _launch_vae
    d = cfg["defaults"]
    _launch_sampler = str(d.get("sampler") or "")
    _launch_steps = str(d.get("steps") or "")
    args = [
        str(config.ENGINE_EXE), "serve",
        "--port", str(port),
        "--device", str(cfg.get("gpu_device", 0)),
        "--allow-local-paths",
        "--work-dir", str(config.ENGINE_WORK_DIR),
        "--job-ttl-s", "7200",
        "--max-queue", "16",
        "--log-format", "text",
    ]
    idle = int(cfg.get("idle_unload_seconds", 0) or 0)
    if idle > 0:
        args += ["--idle-unload-seconds", str(idle)]

    ckpt = _resolve_checkpoint(cfg)
    if ckpt:
        args += ["--checkpoint", config.stage_ascii_path(ckpt)]
    _current_ckpt = ckpt.replace("\\", "/")

    quant_args = []
    if d.get("dit_quant"):
        quant_args += ["--quant", f"dit={d['dit_quant']}"]
    if d.get("text_quant"):
        quant_args += ["--quant", f"text={d['text_quant']}"]
    args += quant_args
    _launch_quant = str(d.get("dit_quant") or "")
    # 文本编码器：设置页选择的编码器文件必须显式传给 serve——
    # 不传的话 tela 按默认家族名自搜索，社区命名（heretic 等）会搜不到
    te = d.get("text_encoder")
    if te:
        args += ["--text-encoder", _resolve_text_encoder(str(te), cfg)]
    _launch_text_encoder = str(te or "").replace("\\", "/")
    plato = str(d.get("plato_key") or "").strip()
    if plato:
        args += ["--plato-key", config.stage_ascii_path(plato)]
    _launch_plato = plato.replace("\\", "/")
    _launch_vae = str(d.get("vae") or "").replace("\\", "/")
    # Optional explicit VAE overrides. Empty values keep Tela's family auto
    # resolution (currently FP16 encode / INT8 decode / FP16 image / FP32 audio).
    for key, flag in (("video_vae_encode", "--video-vae"),
                      ("video_vae_decode", "--video-vae-decode"),
                      ("image_vae", "--image-vae"),
                      ("audio_vae", "--audio-vae")):
        val = str(d.get(key) or "").strip()
        if val:
            args += [flag, val]

    loras_out = []
    for lora in d.get("loras", []):
        spec = f"{config.stage_ascii_path(lora['path'])}:{lora.get('strength', 1.0)}"
        mode = lora.get("mode")
        if mode:
            spec += f":{mode}"
        args += ["--lora", spec]
        loras_out.append({"path": lora['path'].replace("\\", "/"),
                          "strength": lora.get('strength', 1.0), "mode": mode or ""})
    dwd = str(d.get("dwd_adapter") or "").strip()
    if dwd:
        args += ["--dwd-adapter", config.stage_ascii_path(dwd)]
    _launch_dwd = dwd.replace("\\", "/")
    global _launch_sig
    _launch_loras = loras_out
    _launch_sig = _current_ckpt + "|" + "|".join(
        l.get("path", "") + ":" + str(l.get("strength", 1.0)) for l in loras_out) + \
        "|dwd:" + _launch_dwd + "|te:" + _launch_text_encoder + "|plato:" + _launch_plato

    if d.get("sampler"):
        args += ["--sampler", d["sampler"]]
    if d.get("steps"):
        args += ["--steps", str(d["steps"])]
    if d.get("shift"):
        args += ["--shift", d["shift"]]
    if d.get("prompt_neg"):
        args += ["--prompt-neg", d["prompt_neg"]]
    if d.get("spark"):
        args += ["--spark", d["spark"]]
    if d.get("spark_topk"):
        args += ["--spark-topk", str(d["spark_topk"])]
    if d.get("spark_warmup") not in (None, ""):
        args += ["--spark-warmup", str(d["spark_warmup"])]
    if d.get("spark_min_rows") not in (None, ""):
        args += ["--spark-min-rows", str(d["spark_min_rows"])]
    for key, flag in (("cuda_graph", "--cuda-graph"),
                      ("qkv_chunk", "--qkv-chunk"),
                      ("strict_fastpath", "--strict-fastpath"),
                      ("preload_codecs", "--preload-codecs"),
                      ("spill_dir", "--spill-dir"), ("vae", "--vae")):
        val = d.get(key)
        if val not in (None, ""):
            args += [flag, config.stage_ascii_path(str(val)) if key == "vae" else str(val)]
    if d.get("step_cache"):
        args += ["--step-cache", d["step_cache"]]
    if d.get("spectral"):
        args += ["--spectral", d["spectral"]]
    if d.get("ref_tokens"):
        args += ["--ref-tokens", str(d["ref_tokens"])]
    if d.get("ref_cache"):
        args += ["--ref-cache", d["ref_cache"]]
    if d.get("crf") is not None and d.get("crf") != "":
        args += ["--crf", str(d["crf"])]
    if d.get("pix_fmt"):
        args += ["--pix-fmt", d["pix_fmt"]]
    if d.get("video_codec"):
        args += ["--video-codec", str(d["video_codec"])]
    if d.get("video_preset"):
        args += ["--video-preset", str(d["video_preset"])]
    return args


def _kill_orphan_serves() -> list[int]:
    """开跑前自检：清掉不是当前后端启动的 tela serve 残留实例。

    后端重启/异常退出会把 serve 留成孤儿，双实例共存会各占 ~15GB 内存堆，
    解码必然 OOM（2026-12-23 事故）。只杀命令行含 serve 的实例——CLI 的
    tela render/upscale 不受影响。"""
    import subprocess as _sp
    killed: list[int] = []
    tracked = _proc.pid if (_proc is not None and _proc.poll() is None) else None
    try:
        # 注意：PS 单引号内 `t 不展开，故用 ' :: ' 字面量做分隔符
        out = _sp.run(
            ["powershell", "-NoProfile", "-Command",
             "Get-CimInstance Win32_Process -Filter \"Name='tela.exe'\" | "
             "ForEach-Object { '{0} :: {1}' -f $_.ProcessId, $_.CommandLine }"],
            capture_output=True, text=True, timeout=30,
            creationflags=0x08000000).stdout
        for line in out.splitlines():
            if " :: " not in line:
                continue
            pid_s, _, cmdline = line.partition(" :: ")
            try:
                pid = int(pid_s.strip())
            except ValueError:
                continue
            if tracked is not None and pid == tracked:
                continue
            if cmdline and " serve" not in cmdline:
                continue
            k = _sp.run(["taskkill", "/PID", str(pid), "/F"],
                        capture_output=True, text=True, timeout=10,
                        creationflags=0x08000000)
            if k.returncode == 0:
                killed.append(pid)
    except Exception as exc:
        print(f"[engine] orphan serve scan failed: {exc}")
    if killed:
        print(f"[engine] 已清理 {len(killed)} 个孤儿引擎实例: {killed}（避免双实例双占内存导致解码 OOM）")
        time.sleep(1.5)
    return killed


def start(cfg: dict | None = None, wait: bool = True, timeout_s: float = 900,
          overrides: dict | None = None) -> dict:
    """Start tela serve. `overrides` merges into defaults for this launch only
    (per-job checkpoint switching). Returns {started, port, pid, args, error}."""
    global _proc, _port
    cfg = config.merge_overrides(cfg or config.load_config(), overrides)
    with _start_lock:
        with _state_lock:
            if _proc is not None and _proc.poll() is None:
                return {"started": False, "port": _port, "pid": _proc.pid,
                        "args": [], "error": "engine already running"}

        # 开跑前自检：清掉孤儿 serve 残留（保证本次单实例满内存跑）
        orphans = _kill_orphan_serves()

        port = netports.pick_port(
            int(cfg.get("engine_port", 0) or 0),
            [9417, 9418, 9419, 9420, 17900, 17901, 17902],
        )
        args = _build_serve_args(cfg, port)
        env = config.engine_env(cfg)

        with _state_lock:
            logf = open(_log_file, "a", encoding="utf-8", errors="replace")
            logf.write(f"\n===== {time.strftime('%Y-%m-%d %H:%M:%S')} launching: {' '.join(args)}\n")
            logf.flush()
            # CREATE_NO_WINDOW keeps tela.exe from flashing a console when the
            # backend runs windowless (pythonw launcher)
            _proc = subprocess.Popen(
                args, env=env, cwd=str(config.ENGINE_EXE.parent),
                stdout=logf, stderr=subprocess.STDOUT,
                creationflags=subprocess.CREATE_NEW_PROCESS_GROUP | 0x08000000,
            )
            _port = port

        if not wait:
            return {"started": True, "port": port, "pid": _proc.pid, "args": args,
                    "orphans_killed": orphans, "error": ""}

        ok, err = _wait_health(timeout_s)
        if ok:
            # serve ready 只代表监听就绪——权重还在从 NVMe 流式加载，
            # 立即派任务会撞加载尖峰（可用内存瞬时归零 → read_clip/解码 OOM）。
            # 等流式加载量连续 4 次采样（每次 5s）无增长才算真正就绪。
            _wait_weights_stream_settled()
        return {"started": ok, "port": port, "pid": _proc.pid if _proc else 0,
                "args": args, "error": err}


def _wait_weights_stream_settled(timeout_s: float = 420.0) -> None:
    """等 serve 的权重 NVMe 流式加载稳定（连续 4 次采样无增长）。"""
    deadline = time.time() + timeout_s
    last = -1.0
    stable = 0
    while time.time() < deadline:
        try:
            tail = _log_tail(4000)
            m = re.findall(r'([\d.]+) GiB streamed', tail)
            if not m:
                return   # 读不到流式数据（如权重全常驻）就不等
            cur = float(m[-1])
            if abs(cur - last) < 0.05:
                stable += 1
                if stable >= 4:
                    return
            else:
                stable = 0
            last = cur
        except Exception:
            return
        time.sleep(5)


def _wait_health(timeout_s: float) -> tuple[bool, str]:
    """Wait for /health 200 AND /readyz 200.

    tela serve binds HTTP before loading weights asynchronously, so health
    alone does not mean usable. Weight-load crashes surface on /readyz or as
    process exit.
    """
    deadline = time.time() + timeout_s
    last_err = "timeout"
    healthy = False
    while time.time() < deadline:
        if _proc is not None and _proc.poll() is not None:
            tail = _log_tail(2000)
            # 把 tela 自己的诊断行（"tela: <原因>"）提到最前——模型不兼容/缺键时
            # 真正的原因在这行里，日志尾巴开头只有无害的 model 加载行
            diag = [ln.strip() for ln in tail.splitlines()
                    if ln.strip().startswith("tela: ") or "out of memory" in ln]
            head = (diag[-1] + " ⏎ " if diag else "")
            return False, f"engine exited early (code {_proc.returncode}). {head}Log tail:\n{tail}"
        try:
            r = httpx.get(base_url() + "/health", timeout=2.0)
            if r.status_code == 200:
                if not healthy:
                    healthy = True
                    last_err = "health ok, waiting for /readyz (weights loading)"
                try:
                    r2 = httpx.get(base_url() + "/readyz", timeout=3.0)
                    if r2.status_code == 200:
                        return True, ""
                    last_err = f"readyz {r2.status_code} {r2.text[:200]}"
                except Exception as exc:
                    last_err = f"readyz: {exc}"
        except Exception as exc:
            last_err = str(exc)
        time.sleep(1.5)
    return False, f"engine not ready within {timeout_s}s: {last_err}"


def _log_tail(n: int) -> str:
    try:
        data = _log_file.read_text("utf-8", errors="replace")[-n:]
        return data
    except OSError:
        return ""


def stop(kill: bool = False) -> dict:
    global _proc, _port, _current_ckpt, _launch_loras, _launch_sig, _launch_dwd
    global _launch_text_encoder, _launch_plato, _launch_vae
    with _state_lock:
        proc = _proc
    if proc is None or proc.poll() is not None:
        return {"stopped": False, "error": "not running"}
    try:
        _current_ckpt = ""
        _launch_loras = []
        _launch_sig = ""
        _launch_dwd = ""
        _launch_text_encoder = ""
        _launch_plato = ""
        _launch_vae = ""
        proc.terminate()  # graceful CTRL_BREAK / TerminateProcess path
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=10)
        return {"stopped": True, "error": ""}
    except Exception as exc:
        if kill:
            try:
                proc.kill()
            except Exception:
                pass
        return {"stopped": False, "error": str(exc)}


def status() -> dict:
    cfg = config.load_config()
    st: dict = {
        "running": is_running(),
        "port": _port,
        "base_url": base_url() if _port else "",
        "pid": _proc.pid if _proc else 0,
        "ready": False,
        "vram": None,
        "log_tail": _log_tail(1500),
    }
    if st["running"]:
        try:
            r = httpx.get(st["base_url"] + "/health", timeout=3.0)
            st["health"] = r.json() if r.status_code == 200 else {"code": r.status_code}
            st["ready"] = r.status_code == 200
        except Exception as exc:
            st["health"] = {"error": str(exc)}
        try:
            m = httpx.get(st["base_url"] + "/metrics", timeout=3.0)
            if m.status_code == 200:
                st["metrics"] = m.text[:4000]
        except Exception:
            pass
    st["gpu_from_doctor_cache"] = _doctor_cache
    st["ffmpeg_ok"] = config.ffmpeg_paths(cfg)[1].exists()
    st["models_dir_exists"] = Path(cfg.get("comfyui_models_dir", "")).is_dir()
    return _state_with_doctor(st)


_doctor_cache: dict = {}


def refresh_doctor(cfg: dict | None = None) -> dict:
    """Run tela doctor --json (10-20s) and cache the result."""
    global _doctor_cache
    cfg = cfg or config.load_config()
    try:
        p = subprocess.run(
            [str(config.ENGINE_EXE), "doctor", "--json", "--device", str(cfg.get("gpu_device", 0))],
            capture_output=True, text=True, timeout=120, env=config.engine_env(cfg),
        )
        out = p.stdout.strip()
        doc = json.loads(out) if out.startswith("{") else {}
        _doctor_cache = doc
        return doc
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


def _state_with_doctor(st: dict) -> dict:
    gpu = (_doctor_cache or {}).get("gpu")
    if gpu:
        st["gpu"] = gpu
    return st


def free_vram() -> dict:
    if not is_running():
        return {"ok": False, "error": "engine not running"}
    try:
        r = httpx.post(base_url() + "/free", json={}, timeout=120.0)
        return {"ok": r.status_code == 200, "status": r.status_code, "body": r.text[:500]}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}
