"""ffmpeg-based editing operations: trim, transitions, color match, merge.

All functions are blocking and run subprocesses; the job queue calls them from
its worker thread. Project Studio trims by frame index (never rounded seek
seconds) so relay overlap frame counts stay exact.
"""
from __future__ import annotations

import json
import math
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from . import config


class FfmpegError(Exception):
    pass


def _run(cmd: list[str], timeout: float = 3600) -> str:
    cfg = config.load_config()
    ff, _ = config.ffmpeg_paths(cfg)
    cmd = [str(ff)] + cmd
    p = subprocess.run(cmd, capture_output=True, text=True, errors="replace", timeout=timeout,
                       creationflags=0x08000000)
    if p.returncode != 0:
        raise FfmpegError(f"ffmpeg failed ({p.returncode}): {p.stderr[-1200:]}")
    return p.stdout


def _probe_run(cmd: list[str]) -> dict:
    cfg = config.load_config()
    _, fp = config.ffmpeg_paths(cfg)
    p = subprocess.run([str(fp), "-v", "quiet", "-print_format", "json", "-show_format",
                        "-show_streams"] + cmd, capture_output=True, text=True, errors="replace",
                       creationflags=0x08000000)
    if p.returncode != 0:
        raise FfmpegError(f"ffprobe failed: {p.stderr[-400:]}")
    return json.loads(p.stdout or "{}")


def probe(path: str) -> dict:
    """Return {duration, width, height, fps, has_audio, audio_rate}."""
    data = _probe_run([path])
    v = next((s for s in data.get("streams", []) if s.get("codec_type") == "video"), None)
    a = next((s for s in data.get("streams", []) if s.get("codec_type") == "audio"), None)
    out: dict = {"duration": 0.0, "width": 0, "height": 0, "fps": 24.0,
                 "has_audio": bool(a), "audio_rate": 0}
    if v:
        out["duration"] = float(data.get("format", {}).get("duration") or v.get("duration") or 0)
        out["width"] = int(v.get("width") or 0)
        out["height"] = int(v.get("height") or 0)
        fr = v.get("avg_frame_rate") or v.get("r_frame_rate") or "24/1"
        try:
            num, den = fr.split("/")
            out["fps"] = float(num) / float(den) if float(den) else 24.0
        except Exception:
            pass
    if a:
        out["audio_rate"] = int(a.get("sample_rate") or 0)
    return out


def video_frame_count(path: str) -> int:
    """Count decoded video frames. Packet count is frame count for MP4/CFR
    material and avoids a full decode; used for exact tail-anchor slicing."""
    cfg = config.load_config()
    _, fp = config.ffmpeg_paths(cfg)
    p = subprocess.run(
        [str(fp), "-v", "error", "-select_streams", "v:0", "-count_packets",
         "-show_entries", "stream=nb_read_packets,nb_frames", "-of", "json", path],
        capture_output=True, text=True, errors="replace",
        creationflags=0x08000000, timeout=120,
    )
    if p.returncode != 0:
        raise FfmpegError(f"ffprobe frame count failed: {p.stderr[-400:]}")
    try:
        s = (json.loads(p.stdout or "{}").get("streams") or [{}])[0]
        n = int(s.get("nb_read_packets") or s.get("nb_frames") or 0)
    except (TypeError, ValueError):
        n = 0
    if n <= 0:
        raise FfmpegError(f"无法统计视频帧数: {path}")
    return n


def _normalized_frame_count(path: str, info: dict, fps: float,
                            W: int, H: int) -> int:
    """Frames after fps/scale normalization. Native 24fps skips the extra
    null decode; other frame rates are counted through the exact same filter
    chain used for normalization so tail trimming cannot be off by one."""
    if abs(float(info.get("fps") or 0) - fps) < 0.01:
        return video_frame_count(path)
    cfg = config.load_config()
    ff, _ = config.ffmpeg_paths(cfg)
    vf = (f"scale={W}:{H}:force_original_aspect_ratio=disable,"
          f"fps={fps:g},format=yuv420p")
    p = subprocess.run(
        [str(ff), "-hide_banner", "-v", "error", "-nostats", "-progress", "pipe:1",
         "-i", path, "-map", "0:v:0", "-an", "-vf", vf, "-f", "null", "-"],
        capture_output=True, text=True, errors="replace",
        creationflags=0x08000000, timeout=3600,
    )
    if p.returncode != 0:
        raise FfmpegError(f"ffmpeg normalized frame count failed: {p.stderr[-600:]}")
    vals = re.findall(r"^frame=\s*(\d+)\s*$", p.stdout, re.M)
    if not vals:
        raise FfmpegError(f"无法统计归一化视频帧数: {path}")
    return int(vals[-1])


def _gray_prefix(path: str, frames: int, w: int = 96, h: int = 96,
                 target_size: tuple[int, int] | None = None) -> np.ndarray:
    cfg = config.load_config()
    ff, _ = config.ffmpeg_paths(cfg)
    # Tela/serve rescales a locked extend anchor to the target size with
    # "increase + centre crop", not by stretching. Match that here so an
    # upright anchor fed to a square/landscape probe is not falsely rejected.
    if target_size:
        tw, th = target_size
        vf = (f"scale={tw}:{th}:flags=bicubic:force_original_aspect_ratio=increase,"
              f"crop={tw}:{th},scale={w}:{h}:flags=area:force_original_aspect_ratio=increase,"
              f"crop={w}:{h},format=gray")
    else:
        vf = (f"scale={w}:{h}:flags=area:force_original_aspect_ratio=increase,"
              f"crop={w}:{h},format=gray")
    p = subprocess.run(
        [str(ff), "-v", "quiet", "-i", path, "-map", "0:v:0",
         "-frames:v", str(frames), "-vf", vf,
         "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "gray", "-"],
        capture_output=True, timeout=180,
        creationflags=0x08000000,
    )
    if p.returncode != 0 or not p.stdout:
        return np.empty((0, h, w), dtype=np.uint8)
    n = len(p.stdout) // (w * h)
    return np.frombuffer(p.stdout[:n * w * h], np.uint8).reshape(n, h, w)


def compare_frame_prefix(output_path: str, anchor_path: str,
                         frames: int = 39) -> dict:
    """Compare output[0:N] with anchor[0:N] structurally.

    A relay must reproduce the anchor frames; otherwise the overlap
    does not exist and must not be advertised/auto-trimmed as seamless."""
    oi = probe(output_path)
    a = _gray_prefix(output_path, frames)
    b = _gray_prefix(anchor_path, frames,
                     target_size=(int(oi.get("width") or 0), int(oi.get("height") or 0)))
    n = min(len(a), len(b))
    if n < frames:
        return {"ok": False, "frames": n, "mean_corr": 0.0, "min_corr": 0.0,
                "mean_abs_diff": 255.0}
    corrs = []
    diffs = []
    for i in range(frames):
        x = a[i].astype(np.float32)
        y = b[i].astype(np.float32)
        xm, ym = x.mean(), y.mean()
        dx, dy = x - xm, y - ym
        den = float(np.sqrt((dx * dx).sum() * (dy * dy).sum()))
        corrs.append(float((dx * dy).sum() / den) if den > 1e-8 else
                     (1.0 if float(np.abs(x - y).mean()) < 1.0 else 0.0))
        diffs.append(float(np.abs(x - y).mean()))
    mean_corr = float(sum(corrs) / len(corrs))
    min_corr = float(min(corrs))
    return {"ok": mean_corr >= 0.95 and min_corr >= 0.90,
            "frames": frames, "mean_corr": round(mean_corr, 5),
            "min_corr": round(min_corr, 5),
            "mean_abs_diff": round(float(sum(diffs) / len(diffs)), 3)}


def _audio_prefix_f32(path: str, seconds: float, rate: int = 32000,
                      channels: int = 2) -> np.ndarray:
    """Decode the first `seconds` of audio as interleaved float32 PCM."""
    cfg = config.load_config()
    ff, _ = config.ffmpeg_paths(cfg)
    p = subprocess.run(
        [str(ff), "-v", "error", "-i", path, "-vn", "-ac", str(channels),
         "-ar", str(rate), "-t", f"{seconds:.6f}", "-f", "f32le",
         "-acodec", "pcm_f32le", "-"],
        capture_output=True, timeout=180, creationflags=0x08000000,
    )
    if p.returncode != 0 or not p.stdout:
        return np.empty((0, channels), dtype=np.float32)
    n = len(p.stdout) // (4 * channels)
    return np.frombuffer(p.stdout[:n * 4 * channels], dtype=np.float32).reshape(n, channels)


def compare_audio_prefix(output_path: str, anchor_path: str,
                         frames: int = 39, fps: float = 24.0,
                         rate: int = 32000) -> dict:
    """Verify Tela really locked the anchor's audio, not just its picture.

    A sample-level match is not expected after model/VAE/AAC roundtrips, so
    compare the waveform correlation and normalised error instead.
    """
    seconds = float(frames) / float(fps or 24.0)
    a = _audio_prefix_f32(output_path, seconds, rate)
    b = _audio_prefix_f32(anchor_path, seconds, rate)
    n = min(len(a), len(b))
    if n < int(seconds * rate * 0.9):
        return {"ok": False, "frames": frames, "samples": 0,
                "corr": 0.0, "mean_abs_diff": 1.0}
    x = a[:n].astype(np.float64)
    y = b[:n].astype(np.float64)
    xm, ym = x - x.mean(), y - y.mean()
    den = float(np.sqrt((xm * xm).sum() * (ym * ym).sum()))
    corr = float((xm * ym).sum() / den) if den > 1e-12 else 0.0
    mae = float(np.abs(x - y).mean())
    rms_ref = float(np.sqrt((y * y).mean())) + 1e-12
    mae_ok = mae <= max(0.03, rms_ref * 0.35)
    # A single full-span Pearson coefficient is dominated by a few loud bursts.
    # Tela's audio bridge can preserve the anchor's timing/envelope very well
    # while slightly changing loud phonemes, giving e.g. global corr 0.69 but
    # 0.25s-window correlations mostly 0.89-0.99 (envelope ~0.99). Treat that
    # as a successful lock only when timing/envelope and every window agree.
    # Unrelated audio has ~0 correlation both globally and per window.
    channels = x.shape[1] if x.ndim == 2 else 1
    win = max(1, int(round(rate * 0.25)))
    win_count = n // win
    win_corrs: list[float] = []
    for wi in range(win_count):
        xw = x[wi * win:(wi + 1) * win].reshape(-1)
        yw = y[wi * win:(wi + 1) * win].reshape(-1)
        xwm, ywm = xw - xw.mean(), yw - yw.mean()
        wden = float(np.sqrt((xwm * xwm).sum() * (ywm * ywm).sum()))
        if wden > 1e-12:
            win_corrs.append(float((xwm * ywm).sum() / wden))
    mean_win_corr = float(np.mean(win_corrs)) if win_corrs else 0.0
    min_win_corr = float(min(win_corrs)) if win_corrs else 0.0
    # Envelope comparison (20 ms RMS bins) is insensitive to small phase/sample
    # differences but rejects unrelated audio that only happens to share level.
    env_win = max(1, int(round(rate * 0.02))) * channels
    flat_x, flat_y = x.reshape(-1), y.reshape(-1)
    env_n = min(len(flat_x), len(flat_y)) // env_win
    env_corr = 0.0
    if env_n >= 4:
        ex = np.sqrt((flat_x[:env_n * env_win].reshape(env_n, env_win) ** 2).mean(axis=1))
        ey = np.sqrt((flat_y[:env_n * env_win].reshape(env_n, env_win) ** 2).mean(axis=1))
        exm, eym = ex - ex.mean(), ey - ey.mean()
        eden = float(np.sqrt((exm * exm).sum() * (eym * eym).sum()))
        env_corr = float((exm * eym).sum() / eden) if eden > 1e-12 else 0.0
    windowed_match = (
        corr >= 0.60
        and mean_win_corr >= 0.80
        and min_win_corr >= 0.45
        and env_corr >= 0.95
    )
    # Keep the original strict global correlation path; the windowed path only
    # rescues borderline loud-burst cases where all local evidence is strong.
    ok = mae_ok and (corr >= 0.75 or windowed_match)
    return {"ok": ok, "frames": frames, "samples": int(n),
            "corr": round(corr, 5), "mean_abs_diff": round(mae, 6),
            "rms_anchor": round(rms_ref, 6),
            "mae_ok": bool(mae_ok),
            "window_corr_mean": round(mean_win_corr, 5),
            "window_corr_min": round(min_win_corr, 5),
            "envelope_corr": round(env_corr, 5),
            "matched_by": "global" if corr >= 0.75 else ("windowed" if windowed_match else "")}


def make_tail_anchor(src: str, dst: str, frames: int = 39) -> dict:
    """Cut the last `frames` video frames (and matching audio) into an anchor.

    Tela's `extend=<path>:39` locks the *first* 39 frames of <path> at the
    beginning of the output. Feeding the full previous video therefore
    anchored its opening, not its tail. This helper writes a tiny clip whose
    first (and only) `frames` are the source tail, using frame indices rather
    than rounded seek seconds. When the source has audio we include the
    matching tail audio so Tela can lock picture AND sound (39-frame span).
    """
    frames = max(1, int(frames))
    info = probe(src)
    n = video_frame_count(src)
    if n < frames:
        raise FfmpegError(f"接力视频太短：只有 {n} 帧，至少需要 {frames} 帧")
    start = n - frames
    target = Path(dst)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(target.stem + ".tmp" + target.suffix)
    fps = float(info.get("fps") or 24.0)
    has_audio = bool(info.get("has_audio"))
    vf = (f"trim=start_frame={start}:end_frame={n},"
          "setpts=PTS-STARTPTS,setsar=1,format=yuv420p")
    if has_audio:
        a0 = start / fps
        a1 = n / fps
        af = (f"[0:a:0]aresample=32000,aformat=sample_fmts=s16:channel_layouts=stereo,"
              f"asetpts=PTS-STARTPTS,apad=whole_dur={a1 + 0.05:.9f},"
              f"atrim=start={a0:.9f}:end={a1:.9f},asetpts=PTS-STARTPTS[a]")
        fc = f"[0:v:0]{vf}[v];{af}"
        _run(["-y", "-v", "error", "-i", src, "-filter_complex", fc,
              "-map", "[v]", "-map", "[a]",
              "-c:v", "libx264", "-preset", "fast", "-crf", "16",
              "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k",
              "-ar", "32000", "-ac", "2", "-movflags", "+faststart", str(tmp)])
    else:
        _run(["-y", "-v", "error", "-i", src, "-map", "0:v:0", "-an",
              "-vf", vf, "-c:v", "libx264", "-preset", "fast", "-crf", "16",
              "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(tmp)])
    got = video_frame_count(str(tmp))
    if got != frames:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise FfmpegError(f"锚片帧数异常：期望 {frames}，实际 {got}")
    tmp.replace(target)
    got_info = probe(str(target))
    return {"path": str(target), "frames": frames, "source_frames": n,
            "source_start_frame": start, "has_audio": bool(got_info.get("has_audio")),
            "audio_locked": bool(got_info.get("has_audio"))}


# ------------------------------------------------------------------ trim

def trim(src: str, dst: str, start: float = 0.0, end: float | None = None) -> str:
    """Re-encode a trimmed copy [start, end) seconds."""
    args: list[str] = ["-y", "-ss", f"{max(0.0, start):.3f}"]
    if end is not None and end > start:
        args += ["-to", f"{end - start:.3f}"]
    args += ["-i", src, "-c:v", "libx264", "-preset", "fast", "-crf", "16",
             "-c:a", "aac", "-b:a", "192k", dst]
    _run(args)
    return dst


def prepare_video_ref(src: str, dst: str, start: float | None = None,
                      end: float | None = None, fps: float | None = None,
                      include_audio: bool = True) -> str:
    """Trim / re-time a video reference for tela (guide videos must be 24fps).

    include_audio=False removes every audio stream with -an so the rendered
    reference is picture-only (not just a UI-side flag).
    """
    args: list[str] = ["-y"]
    if start and start > 0:
        args += ["-ss", f"{start:.3f}"]
    args += ["-i", src]
    if end and end > (start or 0):
        args += ["-to", f"{end - (start or 0):.3f}"]
    args += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "16"]
    if include_audio:
        args += ["-c:a", "aac", "-ar", "32000"]
    else:
        args += ["-an"]
    if fps:
        args += ["-vf", f"fps={fps}"]
    args += [dst]
    _run(args)
    return dst


def prepare_audio_ref(src: str, dst: str, start: float | None = None,
                      end: float | None = None) -> str:
    """Trim an audio reference; output 32kHz stereo (H3 native)."""
    args: list[str] = ["-y"]
    if start and start > 0:
        args += ["-ss", f"{start:.3f}"]
    args += ["-i", src]
    if end and end > (start or 0):
        args += ["-to", f"{end - (start or 0):.3f}"]
    args += ["-c:a", "pcm_s16le", "-ar", "32000", "-ac", "2", dst]
    _run(args)
    return dst


# ------------------------------------------------------- color matching

@dataclass
class ColorStats:
    y_mean: float
    y_std: float
    u_mean: float
    u_std: float
    v_mean: float
    v_std: float


def _decode_frames_yuv(path: str, frame_expr: str,
                       start: float | None = None,
                       end: float | None = None) -> tuple[np.ndarray, np.ndarray, np.ndarray] | None:
    """Decode frames matching `frame_expr` as planar YUV444 numpy.

    start/end (seconds) optionally limit the input with an accurate input seek
    before -i (transcoding seek is frame-accurate by default).
    """
    cfg = config.load_config()
    ff, _ = config.ffmpeg_paths(cfg)
    cmd = [str(ff), "-v", "quiet"]
    if start is not None and start > 0:
        cmd += ["-ss", f"{start:.3f}"]
    cmd += ["-i", path]
    if end is not None and end > (start or 0):
        cmd += ["-to", f"{end - (start or 0):.3f}"]
    cmd += ["-vf", f"select='{frame_expr}',format=yuv444p",
            "-f", "rawvideo", "-pix_fmt", "yuv444p", "-"]
    p = subprocess.run(cmd, capture_output=True, timeout=300)
    buf = p.stdout
    if len(buf) < 1:
        return None
    # frame size unknown until we divide; yuv444p = w*h*3 — infer from probe
    info = probe(path)
    w, h = info["width"], info["height"]
    if not w or not h:
        return None
    frame_bytes = w * h * 3
    n = len(buf) // frame_bytes
    if n == 0:
        return None
    # rawvideo yuv444p is PLANAR: per frame all Y samples, then all U, then
    # all V. Reshaping as (n,h,w,3) used to interleave bytes from the Y plane
    # and treat them as U/V — the old "colour matching" was therefore driven
    # by three slices of luma, which could introduce a strong false tint.
    arr = np.frombuffer(buf[: n * frame_bytes], dtype=np.uint8).reshape(n, 3, h, w)
    y = arr[:, 0].astype(np.float32)
    u = arr[:, 1].astype(np.float32) - 128.0
    v = arr[:, 2].astype(np.float32) - 128.0
    return y, u, v


def color_stats(path: str, sample_frames: int = 48,
                start: float | None = None, end: float | None = None) -> ColorStats | None:
    """Representative clip statistics: uniform sampling across the whole
    duration (head-only sampling breaks on clips that open dark/fade-in).
    start/end optionally limit sampling to a time window — used by seam color
    matching to take the reference from the previous clip's tail region."""
    info = probe(path)
    dur = info["duration"]
    if end is not None:
        dur = min(dur, end)
    span = dur - (start or 0)
    n_total = max(1, int(span * (info["fps"] or 24)))
    step = max(1, n_total // sample_frames)
    expr = f"not(mod(n,{step}))"
    dec = _decode_frames_yuv(path, expr, start=start, end=end)
    if dec is None:
        return None
    y, u, v = dec
    return ColorStats(float(y.mean()), float(y.std()) + 1e-6,
                      float(u.mean()), float(u.std()) + 1e-6,
                      float(v.mean()), float(v.std()) + 1e-6)


def color_match_filter(stats_src: ColorStats, stats_ref: ColorStats, strength: float) -> str:
    """Build a lutyuv filter mapping clip stats onto reference stats.

    out = (in - mean_s) * (std_r/std_s) + mean_r, blended with original by
    `strength` (0..1). Y in [0,255]; U/V handled as offsets from 128.
    Gain is deliberately clamped: a dark/bright clip with a very different
    histogram must not flatten contrast by 2-5x or amplify chroma noise.
    """
    s = max(0.0, min(1.0, strength))
    def gain(a: float) -> float:
        return max(0.78, min(1.30, float(a)))
    a_y = gain(stats_ref.y_std / stats_src.y_std)
    b_y = stats_ref.y_mean - a_y * stats_src.y_mean
    a_u = gain(stats_ref.u_std / stats_src.u_std)
    b_u = stats_ref.u_mean - a_u * stats_src.u_mean
    a_v = gain(stats_ref.v_std / stats_src.v_std)
    b_v = stats_ref.v_mean - a_v * stats_src.v_mean
    # blend with identity (a=1,b=0) by strength
    def expr(a: float, b: float) -> tuple[float, float]:
        aa = 1.0 + (a - 1.0) * s
        bb = b * s
        return aa, bb
    ay, by = expr(a_y, b_y)
    au, bu = expr(a_u, b_u)
    av, bv = expr(a_v, b_v)
    # clamp Y to legal range, keep U/V centered
    return (f"lutyuv=y='clip({ay:.4f}*val+{by:.2f},0,255)':"
            f"u='clip({au:.4f}*(val-128)+128+{bu:.2f},0,255)':"
            f"v='clip({av:.4f}*(val-128)+128+{bv:.2f},0,255)'")


# ---------------------------------------------------------------- merge

_TRANSITIONS = {"fade", "fadeblack", "fadewhite", "dissolve", "wipeleft", "wiperight",
                "slideleft", "slideright", "smoothleft", "smoothright", "radial", "none"}
SEAM_MATCH_FRAMES = 39   # local colour reference: previous retained tail vs next retained head


@dataclass
class MergeClip:
    path: str
    trim_start: float = 0.0
    trim_end: float | None = None      # seconds; None = keep till end
    color_match: bool = True           # match to the first clip (base)
    transition_in: str = "none"        # transition BETWEEN this clip and previous
    transition_seconds: float = 0.5
    seamless: bool = False             # metadata only: clip was generated by relay
    overlap_frames: int = 39           # frame count used by overlap_trim
    overlap_trim: str = "none"         # none | head | tail


def merge_clips(clips: list[MergeClip], dst: str, base_cfg: dict | None = None,
                protect_frames: int = 12, strength: float = 0.6,
                target_size: tuple[int, int] | None = None,
                progress_cb=None, base_index: int = 0,
                audio_mode: str = "transition",
                color_match_mode: str = "base") -> str:
    """Concatenate clips with optional trims, transitions and color matching.

    base_index: which clip the color match references (default 0).
    color_match_mode: 'base' — legacy full-clip stats against clip 0 (can
                tint a clip when the reference has changing lighting/scene);
                'seam' — match only the cut neighbourhood: the last 39
                retained frames of the previous normalized clip vs the first
                39 retained frames of this clip (after trim_start and any
                overlap_trim=head). The gentle correction is then applied
                uniformly to the clip, preserving its own lighting changes.
                Seam mode chains sequentially, so the reference includes prior
                corrections.
    overlap_trim: per-clip 'none' (default, keep all frames), 'head' (drop the
                first overlap_frames from picture+audio) or 'tail' (drop the
                last overlap_frames). All cuts use frame indices, never
                rounded seek seconds. A clip's seamless flag alone does NOT
                trigger any cut.
    protect_frames is kept for API compatibility only.
    audio_mode: 'transition' (crossfaded mix), 'first' (base clip audio only),
                'mute' (strip audio).
    """
    if not clips:
        raise FfmpegError("no clips to merge")
    base_cfg = base_cfg or config.load_config()
    fps = float(base_cfg.get("edit", {}).get("fps", 24))
    seam = color_match_mode == "seam"

    # 1. probe all inputs
    infos = [probe(c.path) for c in clips]
    if target_size is None:
        target_size = (infos[0]["width"], infos[0]["height"])
    W, H = target_size
    W -= W % 2
    H -= H % 2

    # 1b. resolve every clip to exact normalized frame ranges. The old code
    # trusted -ss 0.917 for 22/24s; that skips frame 22 (0.916667s), i.e. one
    # extra frame. Everything below is frame-index driven instead.
    ranges: list[tuple[int, int]] = []
    for c, info in zip(clips, infos):
        total = _normalized_frame_count(c.path, info, fps, W, H)
        start_f = max(0, int(round(max(0.0, float(c.trim_start or 0.0)) * fps)))
        end_f = (min(total, int(round(float(c.trim_end) * fps)))
                 if c.trim_end and c.trim_end > (c.trim_start or 0) else total)
        trim_mode = str(getattr(c, "overlap_trim", "none") or "none").lower()
        ov_frames = max(1, int(getattr(c, "overlap_frames", 39) or 39))
        if trim_mode == "head":
            start_f += ov_frames
        elif trim_mode == "tail":
            end_f -= ov_frames
        elif trim_mode != "none":
            raise FfmpegError(f"未知的重叠裁切方式: {trim_mode}")
        start_f, end_f = max(0, start_f), min(total, end_f)
        if end_f - start_f < 1:
            raise FfmpegError(
                f"裁切后没有画面: {Path(c.path).name} (总帧 {total}, 保留 "
                f"{max(0, end_f - start_f)} 帧，重叠裁切={trim_mode})")
        ranges.append((start_f, end_f))
    kept_frames = [e - s for s, e in ranges]
    durs: list[float] = [n / fps for n in kept_frames]

    # 2. normalize each clip to (W,H,24fps,yuv420p,32k stereo), optional trim,
    #    optional color match to base clip. Chained per-clip temp files.
    tmp_dir = Path(dst).parent / "_merge_tmp"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    bi = max(0, min(int(base_index), len(clips) - 1))
    base_stats = (color_stats(clips[bi].path)
                  if (not seam and any(c.color_match for c in clips)) else None)

    norm_files: list[str] = []
    for i, (c, info) in enumerate(zip(clips, infos)):
        if progress_cb:
            progress_cb(0.05 + 0.55 * i / len(clips), f"normalize clip {i + 1}/{len(clips)}")
        sf, ef = ranges[i]
        filt: list[str] = [
            f"scale={W}:{H}:force_original_aspect_ratio=disable",
            f"fps={fps:g}",
        ]
        if i > 0 and c.color_match:
            ref_stats = None
            st = None
            if seam and norm_files:
                # Match the actual cut neighbourhood only: the previous clip's
                # retained tail39 frames vs this clip's retained opening39.
                # Crucially source stats exclude the duplicated relay anchor
                # (overlap_trim=head), otherwise they are identical to the
                # reference and the match is a no-op just before new frames.
                n = min(SEAM_MATCH_FRAMES, kept_frames[i - 1], kept_frames[i])
                if n > 0:
                    prev_n = kept_frames[i - 1]
                    ref_stats = color_stats(
                        norm_files[-1],
                        start=max(0.0, (prev_n - n) / fps),
                        end=prev_n / fps,
                    )
                    src_f = ranges[i][0]
                    end_f = min(ranges[i][1], src_f + n)
                    st = color_stats(c.path, start=src_f / fps, end=end_f / fps)
            else:
                # Legacy API mode kept for older callers. The UI uses seam.
                ref_stats = base_stats
                st = color_stats(c.path)
            if st is not None and ref_stats is not None:
                filt.append(color_match_filter(st, ref_stats, strength))
        filt += [
            "format=yuv420p", "setsar=1",
            f"trim=start_frame={sf}:end_frame={ef}", "setpts=PTS-STARTPTS",
        ]
        tmp = str(tmp_dir / f"clip_{i:03d}.mp4")
        args: list[str] = ["-y", "-i", c.path]
        vf = ",".join(filt)
        if info["has_audio"]:
            a0, a1 = sf / fps, ef / fps
            af = (f"aresample=32000,aformat=sample_fmts=s16:channel_layouts=stereo,"
                  "asetpts=PTS-STARTPTS,"
                  f"apad=whole_dur={a1 + 0.05:.9f},"
                  f"atrim=start={a0:.9f}:end={a1:.9f},asetpts=PTS-STARTPTS")
            args += ["-vf", vf, "-af", af, "-c:v", "libx264", "-preset", "fast",
                     "-crf", "16", "-c:a", "aac", "-b:a", "192k", "-ar", "32000", tmp]
        else:
            args += ["-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=32000",
                     "-map", "0:v:0", "-map", "1:a:0", "-vf", vf,
                     "-t", f"{durs[i]:.9f}",
                     "-c:v", "libx264", "-preset", "fast", "-crf", "16",
                     "-c:a", "aac", "-b:a", "192k", "-ar", "32000", tmp]
        _run(args)
        got = video_frame_count(tmp)
        if got != kept_frames[i]:
            raise FfmpegError(
                f"归一化帧数异常: {Path(c.path).name} 期望 {kept_frames[i]}，"
                f"实际 {got}（重叠裁切={c.overlap_trim}）")
        norm_files.append(tmp)

    # 3. pairwise chain with xfade/acrossfade. Hard cuts use the concat filter
    # (not concat demuxer): every intermediate starts at PTS 0 and no 1-frame
    # timestamp hole can be inherited from the inputs.
    if progress_cb:
        progress_cb(0.65, "applying transitions")
    cur_v = norm_files[0]
    cur_dur = durs[0]
    for i in range(1, len(norm_files)):
        trans = clips[i].transition_in or "none"
        td = float(clips[i].transition_seconds or 0)
        if trans not in _TRANSITIONS:
            trans = "none"
        if trans == "none" or td <= 0:
            out = str(tmp_dir / f"chain_{i:03d}.mp4")
            _run(["-y", "-i", cur_v, "-i", norm_files[i],
                  "-filter_complex",
                  "[0:v:0][0:a:0][1:v:0][1:a:0]concat=n=2:v=1:a=1[v][a]",
                  "-map", "[v]", "-map", "[a]",
                  "-c:v", "libx264", "-preset", "fast", "-crf", "16",
                  "-c:a", "aac", "-ar", "32000", out])
            cur_v, cur_dur = out, cur_dur + durs[i]
        else:
            td = min(td, cur_dur - 0.1, durs[i] - 0.1)
            out = str(tmp_dir / f"chain_{i:03d}.mp4")
            offset = cur_dur - td
            _run(["-y", "-i", cur_v, "-i", norm_files[i],
                  "-filter_complex",
                  f"[0:v][1:v]xfade=transition={trans}:duration={td:.3f}:offset={offset:.3f}[v];"
                  f"[0:a][1:a]acrossfade=d={td:.3f}[a]",
                  "-map", "[v]", "-map", "[a]",
                  "-c:v", "libx264", "-preset", "fast", "-crf", "16",
                  "-c:a", "aac", "-ar", "32000", out])
            cur_v, cur_dur = out, offset + durs[i]
        # clean intermediate
        try:
            Path(norm_files[i]).unlink(missing_ok=True)
        except OSError:
            pass

    # 4. audio mode post-pass
    if audio_mode == "first":
        base_src = clips[bi].path
        bs = clips[bi].trim_start or 0.0
        a_args: list[str] = ["-y"]
        if bs > 0:
            a_args += ["-ss", f"{bs:.3f}"]
        a_args += ["-i", base_src]
        be = clips[bi].trim_end
        if be and be > bs:
            a_args += ["-to", f"{be - bs:.3f}"]
        a_args += ["-vn", "-c:a", "pcm_s16le", "-ar", "32000", "-ac", "2",
                   str(tmp_dir / "base_audio.wav")]
        _run(a_args)
        silent = str(tmp_dir / "_silent.mp4")
        _run(["-y", "-i", cur_v, "-an", "-c:v", "copy", silent])
        mixed = str(tmp_dir / "_withaudio.mp4")
        _run(["-y", "-i", silent, "-i", str(tmp_dir / "base_audio.wav"),
              "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac",
              "-shortest", mixed])
        cur_v = mixed
    elif audio_mode == "mute":
        silent = str(tmp_dir / "_silent.mp4")
        _run(["-y", "-i", cur_v, "-an", "-c:v", "copy", silent])
        cur_v = silent

    # 5. move final into place
    Path(dst).parent.mkdir(parents=True, exist_ok=True)
    final = Path(dst)
    if str(final) != cur_v:
        cur = Path(cur_v)
        cur.replace(final)
    try:
        for leftover in tmp_dir.glob("chain_*.mp4"):
            leftover.unlink(missing_ok=True)
        for leftover in tmp_dir.glob("clip_*.mp4"):
            leftover.unlink(missing_ok=True)
        for leftover in tmp_dir.glob("list_*.txt"):
            leftover.unlink(missing_ok=True)
        tmp_dir.rmdir()
    except OSError:
        pass
    if progress_cb:
        progress_cb(1.0, "done")
    return str(final)


# ---------------------------------------------------------------- upscale

_UPSCALER_PRESET = {
    "relayvsr": ("relayvsr", "x2"),
    "relayvsr-x2": ("relayvsr", "x2"),
    "relayvsr-x4": ("relayvsr", "x4"),
    "seedvr2": ("seedvr2", "3b"),
    "seedvr2-3b": ("seedvr2", "3b"),
    "seedvr2-7b": ("seedvr2", "7b"),
}


def _upscaler_roots(models_dir: str) -> list[Path]:
    from . import config as _cfg
    roots: list[Path] = []
    for p in (_cfg.BUNDLED_MODELS, models_dir):
        if not p:
            continue
        try:
            rp = Path(p).resolve()
        except OSError:
            continue
        if rp.is_dir() and rp not in roots:
            roots.append(rp)
    return roots


def _pick_upscaler_model(family: str, variant: str, roots: list[Path]):
    if family == "relayvsr":
        if variant == "x4":
            prefs = [
                "relayvsr_x4_int8_convrot.safetensors",
                "relayvsr_x4_lightx2v_int8_convrot.safetensors",
                "relayvsr_x4_lightx2v_bf16.safetensors",
                "relayvsr_x4_lightx2v_fp16.safetensors",
            ]
        else:
            prefs = [
                "relayvsr_x2_lightx2v_int8_convrot.safetensors",
                "relayvsr_x2_lightx2v_bf16.safetensors",
                "relayvsr_x2_lightx2v_fp16.safetensors",
                "relayvsr_x2_int8_convrot.safetensors",
            ]
    else:
        quants = [
            "sharp_int8_convrot", "int8_convrot",
            "sharp_fp8_e4m3fn", "fp8_e4m3fn",
            "sharp_nvfp4", "nvfp4",
            "sharp_fp16", "fp16",
        ]
        prefs = [f"seedvr2_{variant}_{q}.safetensors" for q in quants]
        prefs += [f"seedvr2_ema_{variant}_{q}.safetensors" for q in quants]
    files: list[Path] = []
    for root in roots:
        for sub in ("upscale_models", "diffusion_models", "unet"):
            d = root / sub
            if d.is_dir():
                files += sorted(d.rglob("*.safetensors"))
    by_name: dict[str, Path] = {}
    for f in files:
        by_name.setdefault(f.name.lower(), f)
    for name in prefs:
        f = by_name.get(name.lower())
        if f is not None:
            return f
    for f in files:
        n = f.name.lower()
        if family in n and variant in n and "vae" not in n and "flash" not in n:
            return f
    return None


def _pick_upscaler_vae(family: str, variant: str, roots: list[Path]):
    if family == "relayvsr":
        prefs = [
            f"relayvsr_flash_vae_{variant}_fp32.safetensors",
            f"relayvsr_flash_vae_{variant}_bf16.safetensors",
            f"relayvsr_flash_vae_{variant}_fp16.safetensors",
        ]
    else:
        prefs = [
            "seedvr2_ema_vae_fp16.safetensors",
            "seedvr2_ema_vae_bf16.safetensors",
            "seedvr2_ema_vae_fp32.safetensors",
        ]
    for root in roots:
        d = root / "vae"
        if not d.is_dir():
            continue
        for name in prefs:
            f = d / name
            if f.is_file():
                return f
        for f in sorted(d.glob("*.safetensors")):
            n = f.name.lower()
            if family in n and "vae" in n and (family != "relayvsr" or variant in n):
                return f
    return None


def find_upscale_assets(name: str, models_dir: str):
    """Resolve an upscaler preset to (model_path, vae_path); either may be None."""
    preset = _UPSCALER_PRESET.get(str(name or "").lower())
    if not preset:
        return None, None
    family, variant = preset
    roots = _upscaler_roots(models_dir)
    return _pick_upscaler_model(family, variant, roots), _pick_upscaler_vae(family, variant, roots)


def resolve_upscaler(name_or_path: str, models_dir: str) -> str:
    """Map a preset name (optionally with :modifiers) to an explicit local
    checkpoint. Search order: bundled models -> ComfyUI models -> tela
    auto-resolve. Modifiers are preserved and appended to the chosen path."""
    if not name_or_path or name_or_path.lower().endswith(".safetensors") or ".safetensors:" in name_or_path.lower():
        return name_or_path
    base, sep, mods = name_or_path.partition(":")
    preset = _UPSCALER_PRESET.get(base.lower())
    if not preset:
        return name_or_path  # let tela auto-resolve / reject unknown names
    family, variant = preset
    roots = _upscaler_roots(models_dir)
    model = _pick_upscaler_model(family, variant, roots)
    if model is None:
        return name_or_path  # let tela auto-resolve (may auto-download)
    return str(model) + (sep + mods if sep else "")


def run_upscale(engine_exe: str, src: str, dst: str, upscaler: str,
                models_dir: str, extra: list[str] | None = None,
                env=None, log_cb=None) -> str:
    """Run `tela render -i src --upscaler ... -o dst` as a subprocess."""
    resolved = resolve_upscaler(upscaler, models_dir)
    spec = resolved
    cmd = [engine_exe, "render", "-i", src, "--upscaler", spec, "-o", dst]
    if extra:
        cmd += extra
    p = subprocess.run(cmd, capture_output=True, text=True, errors="replace",
                       timeout=7200, env=env)
    if log_cb:
        (log_cb or print)(f"[upscale] {src} -> {dst} rc={p.returncode}")
    if p.returncode != 0:
        tail = (p.stderr or p.stdout or "")[-1500:]
        raise FfmpegError(f"tela upscale failed ({p.returncode}): {tail}")
    return dst
