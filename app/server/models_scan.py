"""Scan the ComfyUI models directory so the WebUI can reuse existing weights."""
from __future__ import annotations

import os
import re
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
    "latent_upscale_models": ("潜空间超分模型", (".safetensors",), True),
    "controlnet": ("ControlNet", (".safetensors",), True),
    "model_patches": ("模型补丁 / ControlNet", (".safetensors",), True),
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


def _plato_encoder_mode(name: str) -> str:
    """Return 2b/4b/8b for a small Qwen3-VL instruction encoder directory."""
    low = name.lower()
    if "qwen3" not in low and "qwen-3" not in low:
        return ""
    if "vl" not in low:
        return ""
    for mode in ("2b", "4b", "8b"):
        if re.search(rf"(^|[^a-z0-9]){mode}([^a-z0-9]|$)", low):
            return mode
    return ""


def _scan_plato_encoders(text_root: Path) -> list[dict]:
    """Find HF-style Qwen3-VL encoder directories usable with --plato-key."""
    out: list[dict] = []
    if not text_root.is_dir():
        return out
    for d in sorted(text_root.iterdir(), key=lambda x: x.name.lower()):
        if not d.is_dir():
            continue
        mode = _plato_encoder_mode(d.name)
        if not mode:
            continue
        if not (d / "config.json").is_file():
            continue
        single = d / "model.safetensors"
        index = d / "model.safetensors.index.json"
        if not single.is_file() and not index.is_file():
            continue
        size = sum(p.stat().st_size for p in d.glob("*.safetensors") if p.is_file())
        if size <= 0:
            continue
        out.append({
            "name": d.name,
            "path": str(d).replace("\\", "/"),
            "rel": d.name,
            "mode": mode,
            "size_mb": round(size / (1024 * 1024), 1),
            "sharded": not single.is_file(),
            "quant": "bf16",
        })
    return out


def _scan_plato_quantized_encoders(text_root: Path) -> list[dict]:
    """Find standalone quantized Qwen3-VL encoder files usable with --plato-key."""
    out: list[dict] = []
    if not text_root.is_dir():
        return out
    for p in sorted(text_root.glob("*.safetensors"), key=lambda x: x.name.lower()):
        if not p.is_file():
            continue
        low = p.name.lower()
        if "qwen3" not in low or "vl" not in low:
            continue
        mode = _plato_encoder_mode(p.stem)
        if not mode:
            continue
        if "nvfp4" in low:
            quant = "nvfp4"
        elif "int4" in low or "w4a8" in low:
            quant = "w4a8"
        else:
            continue
        try:
            size = p.stat().st_size
        except OSError:
            continue
        if size <= 0:
            continue
        out.append({
            "name": p.name,
            "path": str(p).replace("\\", "/"),
            "rel": p.name,
            "mode": mode,
            "size_mb": round(size / (1024 * 1024), 1),
            "sharded": False,
            "quant": quant,
        })
    return out


def _scan_plato_keys(root: Path) -> list[dict]:
    return _scan_dir(root / "plato_keys", (".safetensors",), True)


_IDEOGRAM_FILES = {
    "checkpoint": (
        ("diffusion_models", "unet"),
        (
            "ideogram_4.6_int8_convrot.safetensors",
            # Community mirrors of the same INT8-ConvRot stack.  Tela only
            # accepts INT8/BF16 for this family; files with these names are
            # the native ComfyUI-style checkpoints, not GGUF/W4A8/W6A8.
            "ideogram-4.6-dev-INT8-ConvRot.safetensors",
            "ideogram46_dev_int8_convrot.safetensors",
            "ideogram_4.6_dev_int8_convrot.safetensors",
            "ideogram_4.6_bf16.safetensors",
            "ideogram-4.6-dev-BF16.safetensors",
            "ideogram_4.6_dev_bf16.safetensors",
        ),
        "DiT：ideogram_4.6_int8_convrot.safetensors（约 9.0GB）",
    ),
    "text_encoder": (
        ("text_encoders", "clip"),
        ("qwen3vl_8b_int8_convrot.safetensors", "qwen3vl_8b_bf16.safetensors"),
        "文本编码器：qwen3vl_8b_int8_convrot.safetensors（约 8.8GB）",
    ),
    "vae": (
        ("vae",),
        ("flux2-vae.safetensors",),
        "VAE：flux2-vae.safetensors（约 321MB）",
    ),
}


def _find_ideogram_file(root: Path, subdirs: tuple[str, ...], names: tuple[str, ...]) -> Path | None:
    for name in names:
        for sub in subdirs:
            folder = root / sub
            if not folder.is_dir():
                continue
            direct = folder / name
            try:
                if direct.is_file():
                    return direct
                hits = sorted(folder.rglob(name))
            except OSError:
                hits = []
            if hits:
                return hits[0]
    return None


def discover_ideogram(sources: list[tuple[str, str, Path]]) -> dict:
    """Find Ideogram 4.6 components in the caller's priority order.

    Each source is ``(code, label, root)``. ComfyUI sources are passed before
    the project ``models`` directory so a configured ComfyUI library wins; the
    project copy is the fallback. Missing components are reported explicitly.
    """
    ordered: list[tuple[str, str, Path]] = []
    seen_roots: set[str] = set()
    for code, label, raw in sources:
        root = Path(raw)
        try:
            key = str(root.resolve()).lower()
        except OSError:
            key = str(root).lower()
        if not root.is_dir() or key in seen_roots:
            continue
        seen_roots.add(key)
        ordered.append((code, label, root))
    out: dict = {
        "ready": False,
        "checkpoint": None,
        "text_encoder": None,
        "vae": None,
        "sources": [{"code": code, "label": label, "path": str(root).replace("\\", "/")}
                    for code, label, root in ordered],
        "missing": [],
    }
    for key, (subdirs, names, missing_label) in _IDEOGRAM_FILES.items():
        found = None
        for code, label, root in ordered:
            path = _find_ideogram_file(root, subdirs, names)
            if path is not None:
                rel = path.relative_to(root).as_posix()
                found = {
                    "name": path.name,
                    "path": str(path).replace("\\", "/"),
                    "rel": rel,
                    "source": code,
                    "source_label": label,
                }
                break
        out[key] = found
        if found is None:
            out["missing"].append(missing_label)
    out["ready"] = all(out[k] for k in _IDEOGRAM_FILES)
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
        "fasth3_models": [],
        "dials": [],
        "plato_encoders": [],
        "plato_keys": [],
        "plato_profiles": [],
        "ideogram": {"ready": False, "checkpoint": None, "text_encoder": None,
                     "vae": None, "sources": [], "missing": []},
        "upscalers": [],
        "bundled": {"root": bundled_dir or "", "exists": False,
                    "diffusion_models": [], "text_encoders": [], "vae": [], "loras": [],
                    "model_patches": [], "latent_upscale_models": []},
    }
    # bundled models/ (ships with the distribution, checked first by the engine)
    broot = Path(bundled_dir) if bundled_dir else None
    if broot and broot.is_dir():
        result["bundled"]["exists"] = True
        result["bundled"]["diffusion_models"] = _scan_dir(broot / "diffusion_models", (".safetensors",), False)
        result["bundled"]["text_encoders"] = _scan_dir(broot / "text_encoders", (".safetensors",), False)
        result["bundled"]["vae"] = _scan_dir(broot / "vae", (".safetensors",), False)
        result["bundled"]["loras"] = _scan_dir(broot / "loras", (".safetensors",), True)
        result["bundled"]["model_patches"] = _scan_dir(broot / "model_patches", (".safetensors",), True)
        result["bundled"]["latent_upscale_models"] = _scan_dir(broot / "latent_upscale_models", (".safetensors",), True)
    for sub, (label, patterns, recurse) in _MODEL_MAP.items():
        files = _scan_dir(root / sub, patterns, recurse)
        if files:
            result["categories"][sub] = {"label": label, "files": files}

    # Ideogram 4.6: the configured ComfyUI library is the primary source, then
    # an auto-discovered ComfyUI root, then the project models/ fallback.
    ideogram_sources: list[tuple[str, str, Path]] = []
    if root.is_dir():
        if broot and root.resolve() == broot.resolve():
            ideogram_sources.append(("project", "项目 models", root))
        else:
            ideogram_sources.append(("comfyui", "ComfyUI 模型目录", root))
    if extra_dir:
        ideogram_sources.append(("comfyui_auto", "自动发现 ComfyUI", Path(extra_dir)))
    if broot and broot.is_dir():
        ideogram_sources.append(("project", "项目 models", broot))
    result["ideogram"] = discover_ideogram(ideogram_sources)

    def _hinted(cat: str) -> list[dict]:
        return [f for f in result["categories"].get(cat, {}).get("files", [])
                if any(h in f["name"].lower() for h in _H3_HINTS)]

    result["h3_diffusion"] = _hinted("diffusion_models") + _hinted("unet")
    result["h3_text_encoders"] = _hinted("text_encoders") + _hinted("clip")
    result["h3_vae"] = _hinted("vae")
    result["h3_loras"] = _hinted("loras")
    # H3 steering dials (models/dials and the legacy loras/dials fallback).
    # Tela resolves bare names in dials/ then loras/dials/; keep them out of
    # the generic LoRA picker so a 15KB dial cannot be mistaken for an adapter.
    dials: list[dict] = []
    seen_dials: set[str] = set()
    dial_lora_names: set[str] = set()
    for base in (broot, root):
        if base is None:
            continue
        for f in _scan_dir(base / "dials", (".safetensors",), False):
            if f.get("name") in seen_dials:
                continue
            seen_dials.add(f.get("name"))
            dials.append(f)
        for f in _scan_dir(base / "loras" / "dials", (".safetensors",), False):
            dial_lora_names.add(f.get("name"))
            if f.get("name") in seen_dials:
                continue
            seen_dials.add(f.get("name"))
            dials.append(f)
    dials.sort(key=lambda f: f.get("name", "").lower())
    result["dials"] = dials
    # Plato Keys: dedicated small Qwen3-VL encoder directories and projection
    # files. They are intentionally separate from the generic H3 32B encoder
    # picker because a small encoder only makes sense together with its key.
    plato_encoders: list[dict] = []
    seen_encoders: set[str] = set()
    for base in (broot, root):
        if base is None:
            continue
        for enc in _scan_plato_encoders(base / "text_encoders"):
            if enc["path"] in seen_encoders:
                continue
            seen_encoders.add(enc["path"])
            plato_encoders.append(enc)
        for enc in _scan_plato_quantized_encoders(base / "text_encoders"):
            if enc["path"] in seen_encoders:
                continue
            seen_encoders.add(enc["path"])
            plato_encoders.append(enc)
    plato_keys: list[dict] = []
    seen_keys: set[str] = set()
    for base in (broot, root):
        if base is None:
            continue
        for key in _scan_plato_keys(base):
            if key["path"] in seen_keys:
                continue
            seen_keys.add(key["path"])
            plato_keys.append(key)
    order = {"2b": 0, "4b": 1, "8b": 2}
    plato_encoders.sort(key=lambda e: (
        order.get(e.get("mode", ""), 9),
        0 if (e.get("quant") or "bf16") == "bf16" else 1,
        e.get("name", "").lower(),
    ))
    plato_keys.sort(key=lambda k: k.get("name", "").lower())
    result["plato_encoders"] = plato_encoders
    result["plato_keys"] = plato_keys
    profiles = []
    for enc in plato_encoders:
        mode = enc.get("mode") or ""
        quant = enc.get("quant") or "bf16"
        key = next((k for k in plato_keys
                    if f"qwen3vl_{mode}_to_h3_32b" in k.get("name", "").lower()), None)
        profiles.append({
            "id": mode if quant == "bf16" else f"{mode}_{quant}",
            "mode": mode,
            "quant": quant,
            "encoder": enc,
            "key": key,
        })
    result["plato_profiles"] = profiles
    # full LoRA list (no name filtering) — UI picks from this; non-ASCII flagged
    result["all_loras"] = result["categories"].get("loras", {}).get("files", [])
    result["upscalers"] = [f for f in result["categories"].get("upscale_models", {}).get("files", [])]

    # H3 ControlNet candidates. Tela resolves bare names in model_patches/,
    # so show both the bundled writable root and the ComfyUI fallback, limited
    # to H3/MiniMax files (other ControlNet families are not loadable by H3).
    cn_candidates: list[dict] = []
    seen_cn: set[str] = set()
    for grp in (result["bundled"].get("model_patches", []),
                result["categories"].get("model_patches", {}).get("files", []),
                result["categories"].get("controlnet", {}).get("files", [])):
        for f in grp:
            n = f.get("name", "").lower()
            # Tela's H3 ControlNet path requires a pruned (adaln_basis) INT8/BF16
            # checkpoint; hide un-pruned variants that would only fail at render.
            if ("h3" not in n and "minimax" not in n) or "pruned" not in n or f.get("name") in seen_cn:
                continue
            seen_cn.add(f.get("name"))
            cn_candidates.append(f)
    result["controlnet_models"] = cn_candidates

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
    # Viggle Remake uses its own full checkpoints (not the 3.5GB ComfyUI LoRAs).
    # Compute after the extra-dir merge so a ComfyUI-only copy is still offered.
    remakes: list[dict] = []
    seen_remake: set[str] = set()
    for grp in (result["bundled"].get("diffusion_models", []),
                result["categories"].get("diffusion_models", {}).get("files", []),
                result["categories"].get("unet", {}).get("files", [])):
        for f in grp:
            n = f.get("name", "").lower()
            if ("viggle" not in n and "remake" not in n) or f.get("name") in seen_remake:
                continue
            seen_remake.add(f.get("name"))
            remakes.append(f)
    result["remake_models"] = remakes
    # Full latent-upscaler list (bundled + ComfyUI fallback), deduped by name.
    lu_models: list[dict] = []
    seen_lu: set[str] = set()
    for grp in (result["bundled"].get("latent_upscale_models", []),
                result["categories"].get("latent_upscale_models", {}).get("files", [])):
        for f in grp:
            if f.get("name") in seen_lu:
                continue
            seen_lu.add(f.get("name"))
            lu_models.append(f)
    result["latent_upscale_models"] = lu_models
    # TaoMate-RefVSR: the spatial-residual upsampler lives in
    # latent_upscale_models/, while the rank-128 Ref2VA adapter is a LoRA
    # (normally models/loras/TaoMate-RefVSR/adapter.safetensors). Expose both
    # so the Studio can offer a one-click TaoMate configuration and pass the
    # adapter as a per-job LoRA override (project LoRAs are disabled for that
    # job, matching the official `--lora none --lora adapter.safetensors:1.0`).
    taomate_ups: list[dict] = []
    for f in lu_models:
        n = f.get("name", "").lower()
        p = str(f.get("path", "")).lower()
        if "upsampler" in n or "taomate" in n or "refvsr" in n or "taomate" in p or "refvsr" in p:
            taomate_ups.append(f)
    result["taomate_upsamplers"] = taomate_ups
    adapters: list[dict] = []
    seen_adapters: set[str] = set()
    for grp in (result["bundled"].get("loras", []),
                result["categories"].get("loras", {}).get("files", [])):
        for f in grp:
            n = f.get("name", "").lower()
            p = str(f.get("path", "")).lower()
            rel = str(f.get("rel", "")).lower()
            if "adapter" not in n:
                continue
            if not ("taomate" in p or "taomate" in rel or "taomate" in n or
                    "refvsr" in p or "refvsr" in rel or "refvsr" in n):
                continue
            if f.get("name") in seen_adapters:
                continue
            seen_adapters.add(f.get("name"))
            adapters.append(f)
    result["taomate_adapters"] = adapters
    # AnyFlow 2.0 4-step basis adapters (Apache-2.0, H3-Ref2VA/T2VA 33B).
    # The adapter itself is a LoRA loaded with :fold; expose the installed files
    # and the recommended bundled bases so Studio can switch profiles per job.
    anyflow_adapters: list[dict] = []
    seen_anyflow: set[str] = set()
    for grp in (result["bundled"].get("loras", []),
                result["categories"].get("loras", {}).get("files", [])):
        for f in grp:
            n = f.get("name", "")
            ln = n.lower()
            if not (ln.startswith("anyflow2_h3_") and ln.endswith(".safetensors")):
                continue
            if n in seen_anyflow:
                continue
            seen_anyflow.add(n)
            anyflow_adapters.append(f)
    result["anyflow2_adapters"] = anyflow_adapters
    # pi-H3 1.5 DWD adapters (Stanford, MiniMax H3 Community License). The DWD
    # adapter is a serve-level overlay on FL2VA; expose the installed 2/4-step
    # files for the dedicated Studio card and keep them out of generic LoRAs.
    pih3_dwd_adapters: list[dict] = []
    seen_pih3: set[str] = set()
    for grp in (result["bundled"].get("loras", []),
                result["categories"].get("loras", {}).get("files", [])):
        for f in grp:
            n = f.get("name", "")
            ln = n.lower()
            if not (ln.startswith("pi_h3_") and "dwd_adapter" in ln
                    and ln.endswith(".safetensors")):
                continue
            if n in seen_pih3:
                continue
            seen_pih3.add(n)
            pih3_dwd_adapters.append(f)
    result["pih3_dwd_adapters"] = pih3_dwd_adapters
    # CodecOPSD ref-only LoRA (MiniMax H3 Community License). It must be loaded
    # as `--lora ...:ref` and is used only through the dedicated ref-tokens
    # codec profile; keep it out of generic fold/branch LoRA pickers.
    codecopsd_loras: list[dict] = []
    seen_codecopsd: set[str] = set()
    for grp in (result["bundled"].get("loras", []),
                result["categories"].get("loras", {}).get("files", [])):
        for f in grp:
            n = f.get("name", "")
            ln = n.lower()
            if not (ln.startswith("codecopsd_") and ln.endswith(".safetensors")):
                continue
            if n in seen_codecopsd:
                continue
            seen_codecopsd.add(n)
            codecopsd_loras.append(f)
    result["codecopsd_loras"] = codecopsd_loras
    # AnyFlow and pi-H3 DWD adapters are intentionally used only through their
    # dedicated profiles (forced sampler/steps/CFG plus base override). Hide
    # them from generic LoRA pickers so manual selection cannot bypass those
    # settings and produce a misleading schedule.
    special_adapter_names = (
        {f.get("name") for f in anyflow_adapters}
        | {f.get("name") for f in pih3_dwd_adapters}
        | {f.get("name") for f in codecopsd_loras}
        | dial_lora_names
    )
    if special_adapter_names:
        for key in ("h3_loras", "all_loras"):
            result[key] = [
                f for f in result.get(key, [])
                if f.get("name") not in special_adapter_names]
        result["bundled"]["loras"] = [
            f for f in result["bundled"].get("loras", [])
            if f.get("name") not in special_adapter_names]
        cat_loras = result.get("categories", {}).get("loras")
        if cat_loras:
            cat_loras["files"] = [
                f for f in cat_loras.get("files", [])
                if f.get("name") not in special_adapter_names]
    all_h3_models = list(result["bundled"].get("diffusion_models", [])) + list(result["h3_diffusion"])
    # FastH3 Omni uses PDD multi-head defaults (8-step euler, CFG 1) and must
    # be selected through the dedicated card. Hide it from the generic H3
    # checkpoint picker so a normal steps/knots profile cannot silently
    # override the checkpoint's PDD schedule.
    fasth3_models = []
    seen_fast: set[str] = set()
    for f in all_h3_models:
        if "fasth3" not in str(f.get("name", "")).lower():
            continue
        if f.get("name") in seen_fast:
            continue
        seen_fast.add(f.get("name"))
        fasth3_models.append(f)
    result["fasth3_models"] = fasth3_models
    if fasth3_models:
        fast_names = {f.get("name") for f in fasth3_models}
        result["h3_diffusion"] = [
            f for f in result.get("h3_diffusion", []) if f.get("name") not in fast_names]
        result["bundled"]["diffusion_models"] = [
            f for f in result["bundled"].get("diffusion_models", [])
            if f.get("name") not in fast_names]
        cat_diff = result.get("categories", {}).get("diffusion_models")
        if cat_diff:
            cat_diff["files"] = [
                f for f in cat_diff.get("files", []) if f.get("name") not in fast_names]

    def _pick_anyflow_base(exact: str, *needles: str) -> dict | None:
        for f in all_h3_models:
            if f.get("name") == exact:
                return f
        for f in all_h3_models:
            ln = f.get("name", "").lower()
            if "hybrid" in ln:
                continue
            if all(k in ln for k in needles):
                return f
        return None

    result["anyflow2_bases"] = {
        "ref2va": _pick_anyflow_base("minimax_h3_ref2va_pruned_int8_convrot.safetensors",
                                     "ref2va", "int8"),
        "t2va": _pick_anyflow_base("minimax_h3_fl2va_pruned_int8_convrot.safetensors",
                                   "fl2va", "int8"),
    }
    fl2va_base = _pick_anyflow_base(
        "minimax_h3_fl2va_pruned_int8_convrot.safetensors", "fl2va", "int8")
    result["pih3_dwd_bases"] = {
        "2step": fl2va_base,
        "4step": fl2va_base,
    }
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
