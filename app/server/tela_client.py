"""HTTP client for the tela serve OpenAI-compatible API.

Field naming follows the official ComfyUI thin nodes (tela_nodes.py) which use
the hyphenated style verified against the engine: "first-frame", "prompt-neg",
"window-frames", "pins", "keyframe-until", ...
"""
from __future__ import annotations

import json
from typing import Iterator

import httpx

from . import engine


class TelaError(Exception):
    pass


def _client(timeout: float = 30.0) -> httpx.Client:
    # loopback: bypass any system proxy (mirrors official nodes)
    return httpx.Client(base_url=engine.base_url(), timeout=timeout, trust_env=False)


# ---------------------------------------------------------------- images

def generate_image(payload: dict) -> str | None:
    """POST /v1/images/generations (sync) -> b64_json payload or None."""
    with _client(timeout=600.0) as c:
        r = c.post("/v1/images/generations", json=payload)
    if r.status_code != 200:
        raise TelaError(f"image generation failed {r.status_code}: {r.text[:500]}")
    data = r.json().get("data") or []
    if not data:
        return None
    return data[0].get("b64_json")


def edit_image(payload: dict) -> str | None:
    """POST /v1/images/edits (reference-conditioned edit) -> b64_json or None."""
    with _client(timeout=600.0) as c:
        r = c.post("/v1/images/edits", json=payload)
    if r.status_code != 200:
        raise TelaError(f"image edit failed {r.status_code}: {r.text[:400]}")
    data = r.json().get("data") or []
    if not data:
        return None
    return data[0].get("b64_json")


# ---------------------------------------------------------------- videos

def submit_video(payload: dict) -> str:
    """POST /v1/videos -> 202 {"id": ...}"""
    with _client() as c:
        r = c.post("/v1/videos", json=payload)
    if r.status_code not in (200, 202):
        raise TelaError(f"submit failed {r.status_code}: {r.text[:600]}")
    return r.json()["id"]


def poll_job(job_id: str) -> dict:
    with _client() as c:
        r = c.get(f"/v1/videos/{job_id}")
    if r.status_code != 200:
        raise TelaError(f"poll failed {r.status_code}: {r.text[:400]}")
    return r.json()


def download_content(job_id: str, dest_path: str) -> None:
    """Stream the finished MP4 to dest_path."""
    with _client(timeout=600.0) as c:
        with c.stream("GET", f"/v1/videos/{job_id}/content") as r:
            if r.status_code != 200:
                raise TelaError(f"content fetch failed {r.status_code}")
            with open(dest_path, "wb") as f:
                for chunk in r.iter_bytes(1 << 20):
                    f.write(chunk)


def delete_job(job_id: str) -> None:
    try:
        with _client() as c:
            c.delete(f"/v1/videos/{job_id}")
    except Exception:
        pass


def fetch_preview_png(job_id: str) -> bytes | None:
    try:
        with _client(timeout=5.0) as c:
            r = c.get(f"/v1/videos/{job_id}/preview")
        if r.status_code == 200:
            return r.content
    except Exception:
        pass
    return None


def events_stream(job_id: str) -> Iterator[str]:
    """Yield raw SSE lines for a running engine job."""
    with _client(timeout=5.0) as c:
        with c.stream("GET", f"/v1/videos/{job_id}/events") as r:
            for line in r.iter_lines():
                yield line


def list_models() -> dict:
    with _client() as c:
        r = c.get("/v1/models")
    return r.json() if r.status_code == 200 else {}


def list_refmods() -> dict:
    with _client() as c:
        r = c.get("/v1/refmods")
    return r.json() if r.status_code == 200 else {}


def free_vram() -> bool:
    try:
        with _client(timeout=120.0) as c:
            r = c.post("/free", json={})
        return r.status_code == 200
    except Exception:
        return False


# ---------------------------------------------------------------- payload

def build_render_payload(params: dict) -> dict:
    """Translate WebUI segment params into a tela /v1/videos request body.

    params keys (all optional except prompt):
      prompt, prompt_neg, size, frames, seconds, seed, steps, cfg, shift,
      sampler, audio ("generate"|"forced"|"none"|path),
      first_frame, last_frame, keyframe_until,
      refs: [{path, pin (int|None), size_mod, scope_windows, prompt_only, weight}],
      loras: [{path, strength, mode}]  (ignored over HTTP; serve-level),
      shots: [shot dicts], windowing: {frames, overlap, blend, rope},
      preview: "auto"|"on"|"off", remake (path), control (path), controlnet (path),
      facefix, canvas, mask, denoise
    """
    def hf(p: str) -> str:
        return p.replace("\\", "/") if isinstance(p, str) else p

    body: dict = {}
    if params.get("prompt"):
        body["prompt"] = params["prompt"]
    if params.get("prompt_neg"):
        body["prompt-neg"] = params["prompt_neg"]
    if params.get("size"):
        body["size"] = params["size"]
    if params.get("seconds"):
        body["seconds"] = float(params["seconds"])
    elif params.get("frames"):
        body["frames"] = int(params["frames"])
    if params.get("seed") is not None:
        s = params["seed"]
        body["seed"] = int(s) if int(s) > 0 else "random"
    has_knots = bool(params.get("knots"))
    for k_http, k_in in (("steps", "steps"), ("cfg", "cfg"), ("shift", "shift"),
                         ("sampler", "sampler"), ("audio", "audio")):
        # Tela parses JSON keys in sorted order; its steps handler clears a
        # previously supplied knots schedule. knots already determine the step
        # count, so never send both (otherwise the selected preset is silently
        # replaced by the serve default shift schedule).
        if k_in == "steps" and has_knots:
            continue
        if params.get(k_in) not in (None, ""):
            body[k_http] = params[k_in]

    if params.get("first_frame"):
        body["first-frame"] = hf(params["first_frame"])
    if params.get("last_frame"):
        body["last-frame"] = hf(params["last_frame"])
    if params.get("keyframe_until"):
        body["keyframe-until"] = float(params["keyframe_until"])
    # Locked continuation anchor: spec "<path>[:<frames>][:at=<idx>][:no-audio][:soft]".
    # IMPORTANT: tela locks the FIRST <frames> frames of <path> at the start of
    # the output by default. Project Studio therefore builds a dedicated anchor
    # clip containing the previous video's last 39 frames before calling this.
    if params.get("extend"):
        ext = params["extend"]
        body["extend"] = [hf(x) for x in ext] if isinstance(ext, (list, tuple)) else hf(ext)

    refs = params.get("refs") or []
    if refs:
        ref_specs: list[str] = []
        pins: list[str] = []
        has_pins = False
        image_exts = (".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".tif", ".tiff", ".avif")
        for rf in refs:
            spec = hf(rf["path"])
            if rf.get("weight") is not None:
                spec += f":{rf['weight']}"
            elif rf.get("size_mod"):
                spec += f":{rf['size_mod']}"
            if rf.get("scope_windows"):
                spec += f":w{rf['scope_windows']}"
            if rf.get("prompt_only"):
                spec += ":prompt"
            ref_specs.append(spec)
            # Tela's --pins list maps only the raw --ref IMAGE entries (in
            # order); video/audio refs must not contribute placeholder entries
            # or the image pins shift and land on the wrong reference. Prefer
            # the explicit `kind` added by the Studio, fall back to extension
            # for older callers.
            kind = str(rf.get("kind") or "").strip().lower()
            is_image = kind == "image" or (
                not kind and str(rf.get("path") or "").lower().endswith(image_exts)
            )
            if is_image:
                pin = rf.get("pin")
                pins.append("none" if pin in (None, "", "none") else str(int(pin)))
                if pin not in (None, "", "none"):
                    has_pins = True
        body["refs"] = ref_specs
        if has_pins:
            body["pins"] = ",".join(pins)

    win = params.get("windowing") or {}
    if win.get("frames"):
        body["window-frames"] = int(win["frames"])
        if win.get("overlap"):
            body["window-overlap"] = int(win["overlap"])
        if win.get("blend"):
            body["window-blend"] = win["blend"]
        if win.get("rope"):
            body["window-rope"] = win["rope"]

    # advanced per-request fields (verified in official ComfyUI thin node)
    if params.get("spark"):
        body["spark"] = params["spark"]
    if params.get("spark_topk"):
        body["spark-topk"] = params["spark_topk"]
    if params.get("spark_warmup") not in (None, ""):
        body["spark-warmup"] = params["spark_warmup"]
    if params.get("spark_min_rows") not in (None, ""):
        body["spark-min-rows"] = params["spark_min_rows"]
    if params.get("step_cache"):
        body["step-cache"] = params["step_cache"]
    if params.get("ref_tokens") not in (None, ""):
        body["ref-tokens"] = params["ref_tokens"]
    if params.get("ref_vlm_drop") not in (None, ""):
        body["ref-vlm-drop"] = params["ref_vlm_drop"]
    if params.get("guide_megapixels") not in (None, ""):
        body["guide-megapixels"] = params["guide_megapixels"]
    if params.get("sheet_megapixels") not in (None, ""):
        body["sheet-megapixels"] = params["sheet_megapixels"]
    if params.get("ref_mask"):
        body["ref-mask"] = hf(params["ref_mask"])
    if params.get("ref_cache"):
        body["ref-cache"] = params["ref_cache"]
    if params.get("knots"):
        body["knots"] = params["knots"]
    if params.get("refmod"):
        body["refmod"] = params["refmod"]

    # Tela 0.6.x advanced render options. The HTTP endpoint maps the same keys
    # as the CLI flags, so the WebUI can expose them per generation group
    # without relaunching the persistent serve process.
    if params.get("prefix_noise_aug") not in (None, ""):
        body["prefix-noise-aug"] = params["prefix_noise_aug"]
    if params.get("guidance") not in (None, ""):
        body["guidance"] = params["guidance"]
    if params.get("slg") not in (None, ""):
        body["slg"] = params["slg"]
    if params.get("dial") not in (None, ""):
        body["dial"] = params["dial"]
    if params.get("dials"):
        body["dials"] = [str(x) for x in params["dials"] if str(x).strip()]
    if params.get("diff_diffusion") not in (None, ""):
        body["diff-diffusion"] = params["diff_diffusion"]
    if params.get("dub"):
        body["dub"] = hf(params["dub"])
    if params.get("latent_upscaler"):
        body["latent-upscaler"] = params["latent_upscaler"]
    for k_http, k_in in (
        ("step-cache", "step_cache"), ("step-cache-thresh", "step_cache_thresh"),
        ("step-cache-alpha", "step_cache_alpha"), ("reuse", "reuse"),
        ("reuse-blocks", "reuse_blocks"), ("reuse-anchor", "reuse_anchor"),
        ("reuse-schedule", "reuse_schedule"), ("ref-cache", "ref_cache"),
        ("swiglu-quant", "swiglu_quant"), ("spark-reblock-reuse", "spark_reblock_reuse"),
        ("spectral", "spectral"),
    ):
        if params.get(k_in) not in (None, ""):
            body[k_http] = params[k_in]

    if params.get("shots"):
        body["shots"] = params["shots"]
    if params.get("preview"):
        body["preview"] = params["preview"]
    for k in ("remake", "control", "controlnet", "facefix", "canvas", "mask", "denoise"):
        if params.get(k) not in (None, ""):
            body[k] = hf(params[k]) if isinstance(params[k], str) else params[k]
    if params.get("video_codec"):
        body["video-codec"] = params["video_codec"]
    if params.get("video_preset"):
        body["video-preset"] = params["video_preset"]
    return body


def build_render_cli_args(body: dict) -> list[str]:
    """Translate a ``build_render_payload`` body into ``tela render`` flags.

    The HTTP API deliberately denies a few latent-only switches (notably
    ``--decode=off`` and ``--stop-after-step``), so those jobs must run the
    official CLI. Most request keys are already the hyphenated CLI flag name;
    repeated media inputs (``refs``/``extend``) and the ``shots`` JSON need
    special handling. Values are passed as argv entries, never through a shell.
    """
    args: list[str] = []

    def scalar(value) -> str:
        if isinstance(value, bool):
            return "on" if value else "off"
        return str(value)

    for key, value in body.items():
        if value is None or key in ("preview", "output_dir"):
            continue
        flag = "--" + str(key)
        if key in ("refs", "extend"):
            # The HTTP body calls these "refs"/"extend", but the CLI flag for
            # reference media is singular (--ref). Latent jobs run the CLI, so
            # a literal --refs was rejected as an unknown option.
            if key == "refs":
                flag = "--ref"
            items = value if isinstance(value, (list, tuple)) else [value]
            for item in items:
                if item not in (None, ""):
                    args += [flag, scalar(item)]
        elif key == "dials":
            items = value if isinstance(value, (list, tuple)) else [value]
            for item in items:
                if item not in (None, ""):
                    args += ["--dial", scalar(item)]
        elif key == "shots":
            args += [flag, json.dumps(value, ensure_ascii=False)]
        elif key in ("facefix",) and value not in ("", False, "0", "off", "none", "false"):
            args.append(flag)
        elif value != "":
            args += [flag, scalar(value)]
    return args


def build_shot_json(seg: dict) -> dict:
    """Build one storyboard shot for tela --shots (underscore style per docs).

    Verified per-shot fields: prompt, prompt_neg, frames/seconds, seed, cfg,
    ref (str|list; audios go here too), refmod, first_frame ("chain"/"prev"/
    path/"none"), last_frame, chain (bool; defaults true after shot 1 when
    first_frame is unset). Mid-frame pins are NOT part of the documented shot
    schema -- use independent-render mode with HTTP `pins` for AddGuide-style
    frame anchoring.
    """
    shot: dict = {"prompt": seg.get("prompt", "")}
    if seg.get("prompt_neg"):
        shot["prompt_neg"] = seg["prompt_neg"]
    if seg.get("seconds"):
        shot["seconds"] = float(seg["seconds"])
    elif seg.get("frames"):
        shot["frames"] = int(seg["frames"])
    if seg.get("seed") is not None and int(seg["seed"]) > 0:
        shot["seed"] = int(seg["seed"])
    if seg.get("cfg"):
        shot["cfg"] = float(seg["cfg"])

    ff = seg.get("first_frame")
    if ff == "__chain__":
        shot["first_frame"] = "chain"
    elif ff and ff != "__none__":
        shot["first_frame"] = ff.replace("\\", "/")
    lf = seg.get("last_frame")
    if lf and lf != "__none__":
        shot["last_frame"] = lf.replace("\\", "/")

    specs: list[str] = []
    for rf in (seg.get("refs") or []):
        specs.append(rf["path"].replace("\\", "/"))
    for a in (seg.get("audio_refs") or []):
        specs.append(a.replace("\\", "/"))
    if specs:
        shot["ref"] = specs
    if seg.get("refmod"):
        shot["refmod"] = seg["refmod"]
    if seg.get("chain") is False:
        shot["chain"] = False
    return shot
