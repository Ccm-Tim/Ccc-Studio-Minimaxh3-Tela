"""Scan the ComfyUI models directory so the WebUI can reuse existing weights."""
from __future__ import annotations

import os
from pathlib import Path

# subdir -> (ui_label, file patterns, recurse)
_MODEL_MAP = {
    "diffusion_models": ("主模型 (DiT)", (".safetensors", ".gguf"), True),
    "unet": ("主模型 (unet)", (".safetensors", ".gguf"), True),
    "checkpoints": ("Checkpoints", (".safetensors",), True),
    "text_encoders": ("文本编码器", (".safetensors",), True),
    "clip": ("CLIP / 编码器", (".safetensors",), True),
    "vae": ("VAE", (".safetensors",), True),
    "loras": ("LoRA", (".safetensors",), True),
    "upscale_models": ("超分模型", (".safetensors",), True),
    "controlnet": ("ControlNet", (".safetensors",), True),
}

_H3_HINTS = ("h3", "minimax")


def _scan_dir(root: Path, patterns: tuple[str, ...], recurse: bool) -> list[dict]:
    out: list[dict] = []
    if not root.is_dir():
        return out
    it = root.rglob("*") if recurse else root.iterdir()
    for p in it:
        try:
            if p.is_file() and p.suffix.lower() in patterns and not p.name.startswith("."):
                size_mb = p.stat().st_size / (1024 * 1024)
                path_str = str(p).replace("\\", "/")
                try:
                    path_str.encode("ascii")
                    ascii_ok = True
                except UnicodeEncodeError:
                    ascii_ok = False
                out.append({
                    "name": p.name,
                    "path": path_str,
                    "rel": str(p.relative_to(root)).replace("\\", "/"),
                    "size_mb": round(size_mb, 1),
                    "ascii": ascii_ok,
                })
        except OSError:
            continue
    out.sort(key=lambda d: d["rel"].lower())
    return out


def scan_models(models_dir: str, bundled_dir: str | None = None,
                extra_dir: str | None = None) -> dict:
    root = Path(models_dir)
    result: dict = {
        "root": str(root),
        "exists": root.is_dir(),
        "categories": {},
        "h3_diffusion": [],
        "h3_loras": [],
        "h3_text_encoders": [],
        "h3_vae": [],
        "upscalers": [],
        "bundled": {"root": bundled_dir or "", "exists": False,
                    "diffusion_models": [], "text_encoders": [], "vae": [], "loras": []},
    }
    # bundled models/ (ships with the distribution, checked first by the engine)
    broot = Path(bundled_dir) if bundled_dir else None
    if broot and broot.is_dir():
        result["bundled"]["exists"] = True
        result["bundled"]["diffusion_models"] = _scan_dir(broot / "diffusion_models", (".safetensors",), False)
        result["bundled"]["text_encoders"] = _scan_dir(broot / "text_encoders", (".safetensors",), False)
        result["bundled"]["vae"] = _scan_dir(broot / "vae", (".safetensors",), False)
        result["bundled"]["loras"] = _scan_dir(broot / "loras", (".safetensors",), True)
    if not root.is_dir():
        return result
    for sub, (label, patterns, recurse) in _MODEL_MAP.items():
        files = _scan_dir(root / sub, patterns, recurse)
        if files:
            result["categories"][sub] = {"label": label, "files": files}

    def _hinted(cat: str) -> list[dict]:
        return [f for f in result["categories"].get(cat, {}).get("files", [])
                if any(h in f["name"].lower() for h in _H3_HINTS)]

    result["h3_diffusion"] = _hinted("diffusion_models") + _hinted("unet")
    result["h3_text_encoders"] = _hinted("text_encoders") + _hinted("clip")
    result["h3_vae"] = _hinted("vae")
    result["h3_loras"] = _hinted("loras")
    # full LoRA list (no name filtering) — UI picks from this; non-ASCII flagged
    result["all_loras"] = result["categories"].get("loras", {}).get("files", [])
    result["upscalers"] = [f for f in result["categories"].get("upscale_models", {}).get("files", [])]

    # relayvsr/seedvr2 often live under diffusion_models/unet instead of upscale_models
    for f in result["h3_diffusion"]:
        n = f["name"].lower()
        if ("relayvsr" in n or "seedvr2" in n) and f not in result["upscalers"]:
            result["upscalers"].append(f)

    # merge an extra source dir (e.g. the auto-detected ComfyUI dir) so its
    # models stay selectable even when the configured fallback points at the
    # bundled library. Dedupe by filename; earlier sources win.
    if extra_dir and Path(extra_dir).is_dir() and \
            str(Path(extra_dir)) not in {str(root), str(broot or "")}:
        exroot = Path(extra_dir)
        for sub, (label, patterns, recurse) in _MODEL_MAP.items():
            seen = {f["name"] for f in result["categories"].get(sub, {}).get("files", [])}
            existing_h3 = {f["name"] for f in result["h3_diffusion"] + result["h3_text_encoders"]
                           + result["h3_loras"] + result["h3_vae"]}
            if sub in ("diffusion_models", "unet"):
                seen |= {f["name"] for f in result["h3_diffusion"]}
            if sub in ("text_encoders", "clip"):
                seen |= {f["name"] for f in result["h3_text_encoders"]}
            if sub == "loras":
                seen |= {f["name"] for f in result["h3_loras"]}
            if sub == "vae":
                seen |= {f["name"] for f in result["h3_vae"]}
            for f in _scan_dir(exroot / sub, patterns, recurse):
                if f["name"] in seen or f["name"] in existing_h3:
                    continue
                seen.add(f["name"])
                result["categories"].setdefault(sub, {"label": label, "files": []})["files"].append(f)
                if sub in ("diffusion_models", "unet") and any(h in f["name"].lower() for h in _H3_HINTS):
                    result["h3_diffusion"].append(f)
                elif sub in ("text_encoders", "clip") and any(h in f["name"].lower() for h in _H3_HINTS):
                    result["h3_text_encoders"].append(f)
                elif sub == "loras":
                    result["h3_loras"].append(f)
                elif sub == "vae":
                    result["h3_vae"].append(f)
        result["extra_dir"] = str(exroot)
    return result


def disk_free_bytes(path: str) -> int:
    try:
        return os.statvfs(path).f_bavail * os.statvfs(path).f_frsize  # type: ignore[attr-defined]
    except Exception:
        try:
            import shutil
            return shutil.disk_usage(path).free
        except Exception:
            return -1
