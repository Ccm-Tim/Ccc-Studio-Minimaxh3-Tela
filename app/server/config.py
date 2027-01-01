"""Workspace paths and persistent configuration for Tela H3 Studio."""
from __future__ import annotations

import json
import os
import threading
from pathlib import Path

WORKSPACE = Path(__file__).resolve().parents[2]

ENGINE_DIR = WORKSPACE / "engine"
ENGINE_EXE = ENGINE_DIR / "bin" / "tela.exe"
TOOLS_DIR = WORKSPACE / "tools"
BUNDLED_MODELS = WORKSPACE / "models"   # primary model root (hardlinked bundle)
BUNDLED_MODELS.mkdir(exist_ok=True)
OUTPUTS = WORKSPACE / "outputs"
SEGMENTS_DIR = OUTPUTS / "segments"
MERGED_DIR = OUTPUTS / "merged"
UPSCALED_DIR = OUTPUTS / "upscaled"
IMAGES_DIR = OUTPUTS / "images"
UPLOADS_DIR = OUTPUTS / "uploads"
LIBRARY_DIR = OUTPUTS / "library"
LOGS_DIR = OUTPUTS / "logs"
ENGINE_WORK_DIR = OUTPUTS / "engine_work"
PROJECTS_DIR = WORKSPACE / "projects"
WEB_DIR = WORKSPACE / "app" / "web"
CONFIG_PATH = WORKSPACE / "config.json"

for _d in (ENGINE_DIR, TOOLS_DIR, SEGMENTS_DIR, MERGED_DIR, UPSCALED_DIR, IMAGES_DIR,
           UPLOADS_DIR, LIBRARY_DIR, LOGS_DIR, ENGINE_WORK_DIR, PROJECTS_DIR, WEB_DIR):
    _d.mkdir(parents=True, exist_ok=True)

DEFAULT_CONFIG = {
    # --- paths -----------------------------------------------------------
    # empty -> auto-detect on first run (see _autodetect_models_dir);
    # this keeps config distribution-friendly (no machine-specific paths baked in)
    "comfyui_models_dir": "",
    "engine_dir": str(ENGINE_DIR),
    "ffmpeg_dir": str(TOOLS_DIR / "ffmpeg"),
    # --- engine ----------------------------------------------------------
    "engine_autostart": False,   # lazy-start on first render job (frees VRAM for CLI upscale/merge)
    "engine_port": 0,          # 0 = auto-pick (avoids Windows reserved ranges)
    "backend_port": 0,         # 0 = auto-pick
    "idle_unload_seconds": 900,  # release VRAM after idle; 0 disables
    "auto_free_between_jobs": True,  # park VRAM after each queued job (stability over speed)
    # Stop tela serve after each finished video render. /free only parks VRAM;
    # stopping the process is what actually releases its ~17-19GB host shadow.
    "recycle_engine_after_render": True,
    "gpu_device": 0,
    "ram_budget": "16G",       # TELA_RAM_BUDGET: host-RAM cap for tela (decode/upscaler buffers)
    "vram_budget": "",         # TELA_VRAM_BUDGET: e.g. "12gb" cap; empty = auto
    # Human-readable output filenames: <prefix><YYYY-MM-DD>-<daily sequence>
    "output_naming": {
        "enabled": True,
        "video_prefix": "H3CSVideo",
        "image_prefix": "H3CSImage",
    },
    # --- render defaults (applied to tela serve launch args) --------------
    "defaults": {
        "checkpoint": "",
        # relative name inside <comfyui_models>/text_encoders, vae, ...
        "text_encoder": "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
        "video_vae": "minimax_h3_video_vae_int8_convrot.safetensors",
        # Legacy "video_vae" remains for config compatibility. New explicit
        # controls: encoder (--video-vae), decoder (--video-vae-decode), image.
        "video_vae_encode": "",
        "video_vae_decode": "",
        "image_vae": "",
        "audio_vae": "minimax_h3_audio_vae_fp32.safetensors",
        "vae": "",
        "dit_quant": "w4a8",
        "text_quant": "nvfp4",
        "loras": [],           # [{"path": "...", "strength": 1.0, "mode": "branch"}]
        "sampler": "lcm",
        "steps": 4,
        "cfg": 1.0,
        "shift": "12/3",
        "size": "832x1216",
        "frames": 73,
        "audio": "generate",
        "prompt_neg": "",
        "spark": "on",
        "spark_topk": "",
        "spark_warmup": "",
        "spark_min_rows": "",
        "cuda_graph": "auto",
        "qkv_chunk": "auto",
        "strict_fastpath": "off",
        "preload_codecs": "on",
        "spill_dir": "",
        "step_cache": "",
        "spectral": "",
        "ref_tokens": "",
        "ref_cache": "",
        "crf": "",
        "pix_fmt": "",
        "video_codec": "",
        "video_preset": "",
        "seed": -1,
    },
    # --- editing defaults --------------------------------------------------
    "edit": {
        "transition": "fade",        # fade|fadeblack|dissolve|wipeleft|slideleft|smoothleft|radial|none
        "transition_seconds": 0.5,
        "color_match": True,
        "color_match_strength": 0.6,
        "color_protect_frames": 12,
        "merge_encoder": "x264",     # x264 | auto | nvenc (single-pass hard-cut merge)
        "fps": 24,
    },
}

_lock = threading.Lock()


def _deep_merge(base: dict, override: dict) -> dict:
    out = dict(base)
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def _autodetect_models_dir() -> str:
    """Find a ComfyUI models directory on a fresh machine (distribution path)."""
    import os
    candidates = [
        os.environ.get("COMFYUI_MODELS", ""),
        str(BUNDLED_MODELS),
        os.path.expanduser("~") + "/ComfyUI/models",
        "D:/ComfyUI/models", "C:/ComfyUI/models",
    ]
    for c in candidates:
        if c and (Path(c) / "diffusion_models").is_dir():
            return c.replace("\\", "/")
    return ""


def load_config() -> dict:
    with _lock:
        cfg = dict(DEFAULT_CONFIG)
        if CONFIG_PATH.exists():
            try:
                cfg = _deep_merge(DEFAULT_CONFIG, json.loads(CONFIG_PATH.read_text("utf-8")))
            except Exception as exc:  # corrupted config -> keep defaults, back it up
                try:
                    CONFIG_PATH.rename(CONFIG_PATH.with_suffix(".json.corrupt"))
                except OSError:
                    pass
                print(f"[config] failed to load config.json ({exc}); defaults restored")
        if not cfg.get("comfyui_models_dir"):
            found = _autodetect_models_dir()
            if found:
                cfg["comfyui_models_dir"] = found
                # persist so the user sees (and can change) the resolved path
                try:
                    CONFIG_PATH.write_text(json.dumps(cfg, indent=2, ensure_ascii=False), "utf-8")
                except OSError:
                    pass
        return cfg


def save_config(cfg: dict) -> None:
    with _lock:
        CONFIG_PATH.write_text(json.dumps(cfg, indent=2, ensure_ascii=False), "utf-8")


def update_config(patch: dict) -> dict:
    cfg = load_config()
    cfg = _deep_merge(cfg, patch)
    save_config(cfg)
    return cfg


def merge_overrides(cfg: dict, overrides: dict | None) -> dict:
    """Non-persistent per-job override of defaults (e.g. checkpoint switch).
    空串/None 的覆盖不生效（保留 config 默认值）——空串曾被当成"覆盖成空"
    让 _resolve_checkpoint 回退到 legacy checkpoint 键里的陈旧模型名。"""
    if not overrides:
        return cfg
    out = dict(cfg)
    out["defaults"] = {**cfg.get("defaults", {}),
                       **{k: v for k, v in overrides.items() if v not in ("", None)}}
    return out


def ffmpeg_paths(cfg: dict | None = None) -> tuple[Path, Path]:
    """Resolve (ffmpeg, ffprobe) executables; fall back to system PATH lookups."""
    cfg = cfg or load_config()
    fdir = Path(cfg.get("ffmpeg_dir", ""))
    ff = fdir / "ffmpeg.exe"
    fp = fdir / "ffprobe.exe"
    if ff.exists() and fp.exists():
        return ff, fp
    return Path("ffmpeg"), Path("ffprobe")


def engine_env(cfg: dict | None = None) -> dict:
    """Environment for tela processes.

    TELA_MODELS points at the bundled models/ (primary, writable); the user's
    ComfyUI directory is registered as read-only fallback via COMFYUI_MODELS,
    so weights resolve from the bundle first and reuse ComfyUI for the rest.
    """
    cfg = cfg or load_config()
    env = dict(os.environ)
    env["TELA_MODELS"] = str(BUNDLED_MODELS)
    comfy = cfg.get("comfyui_models_dir", "")
    if comfy and Path(comfy).is_dir():
        env["COMFYUI_MODELS"] = comfy
    # ram_budget 为空/None 时回退到安全默认 16G——tela auto 在 32G 机器会给
    # ~24GB+ 堆上限，叠加权重堆后长片段解码必然 OOM（2026-12-23 全天实测）
    env["TELA_RAM_BUDGET"] = str(
        cfg.get("ram_budget") or DEFAULT_CONFIG.get("ram_budget") or "16G")
    if cfg.get("vram_budget"):
        env["TELA_VRAM_BUDGET"] = str(cfg["vram_budget"])
    spill_dir = str((cfg.get("defaults") or {}).get("spill_dir") or "").strip()
    if spill_dir:
        env["TELA_SPILL_DIR"] = spill_dir
    ff, fp = ffmpeg_paths(cfg)
    path_add = os.pathsep.join({str(ff.parent), str(ENGINE_EXE.parent)})
    env["PATH"] = path_add + os.pathsep + env.get("PATH", "")
    env.setdefault("NO_COLOR", "1")
    return env


_ASCII_KEEP = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-")


def ascii_safe_name(name: str, prefix: str = "f") -> str:
    """Tela on Windows requires ASCII paths: sanitize any uploaded filename."""
    stem = "".join(c if c in _ASCII_KEEP else "_" for c in Path(name).stem)[:64]
    suffix = "".join(c if c in _ASCII_KEEP else "" for c in Path(name).suffix)[:16]
    return f"{prefix}_{stem}{suffix}" if stem else f"{prefix}_{suffix}"


def check_ascii(path: str) -> bool:
    try:
        str(path).encode("ascii")
        return True
    except UnicodeEncodeError:
        return False


_STAGING_DIR = OUTPUTS / "staging"
_STAGING_DIR.mkdir(parents=True, exist_ok=True)
_stage_cache: dict[str, str] = {}


def stage_ascii_path(path: str) -> str:
    """Return a path tela can read (tela on Windows needs ASCII paths).

    ASCII paths pass through unchanged. Non-ASCII files are hard-linked
    (same volume, zero extra space) into outputs/staging under an ASCII name;
    falls back to a copy if linking is not possible. Results are cached.
    """
    import hashlib
    import shutil

    path = str(path).replace("\\", "/")
    if check_ascii(path) or not Path(path).exists():
        return path
    if path in _stage_cache and Path(_stage_cache[path]).exists():
        return _stage_cache[path]
    src = Path(path)
    digest = hashlib.md5(path.encode("utf-8")).hexdigest()[:10]
    # build an ASCII name: keep ASCII chars of the stem, prefix hash for uniqueness
    stem = "".join(c if c in _ASCII_KEEP else "_" for c in src.stem)[:80] or "file"
    dest = _STAGING_DIR / f"{digest}_{stem}{src.suffix.lower()}"
    if not dest.exists():
        try:
            os.link(src, dest)
        except OSError:
            shutil.copy2(src, dest)
    _stage_cache[path] = str(dest).replace("\\", "/")
    return _stage_cache[path]
