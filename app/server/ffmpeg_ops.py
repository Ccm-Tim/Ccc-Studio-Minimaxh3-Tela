"""ffmpeg-based editing operations: trim, transitions, color match, merge.

All functions are blocking and run subprocesses; the job queue calls them from
its worker thread. Project Studio trims by frame index (never rounded seek
seconds) so relay overlap frame counts stay exact.
"""
from __future__ import annotations

import json
import math
import re
import shutil
import subprocess
import tempfile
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
    try:
        out["duration"] = float(data.get("format", {}).get("duration") or 0.0)
    except (TypeError, ValueError):
        out["duration"] = 0.0
    if v:
        if out["duration"] <= 0:
            try:
                out["duration"] = float(v.get("duration") or 0)
            except (TypeError, ValueError):
                out["duration"] = 0.0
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
                       end: float | None = None,
                       scale_to: tuple[int, int] | None = None
                       ) -> tuple[np.ndarray, np.ndarray, np.ndarray] | None:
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
    vf = f"select='{frame_expr}'"
    if scale_to:
        vf += f",scale={int(scale_to[0])}:{int(scale_to[1])}:flags=area"
    vf += ",format=yuv444p"
    cmd += ["-vf", vf,
            "-f", "rawvideo", "-pix_fmt", "yuv444p", "-"]
    p = subprocess.run(cmd, capture_output=True, timeout=300)
    buf = p.stdout
    if len(buf) < 1:
        return None
    # frame size unknown until we divide; yuv444p = w*h*3 — infer from probe
    if scale_to:
        w, h = int(scale_to[0]), int(scale_to[1])
    else:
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
                start: float | None = None, end: float | None = None,
                scale_to: tuple[int, int] | None = None) -> ColorStats | None:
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
    dec = _decode_frames_yuv(path, expr, start=start, end=end, scale_to=scale_to)
    if dec is None:
        return None
    y, u, v = dec
    return ColorStats(float(y.mean()), float(y.std()) + 1e-6,
                      float(u.mean()), float(u.std()) + 1e-6,
                      float(v.mean()), float(v.std()) + 1e-6)


def _color_match_coeffs(stats_src: ColorStats, stats_ref: ColorStats,
                        strength: float) -> tuple[tuple[float, float], ...]:
    """Return the per-channel (gain, bias) used by the color-match LUT."""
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
    return (ay, by), (au, bu), (av, bv)


def color_match_filter(stats_src: ColorStats, stats_ref: ColorStats, strength: float) -> str:
    """Build a lutyuv filter mapping clip stats onto reference stats.

    out = (in - mean_s) * (std_r/std_s) + mean_r, blended with original by
    `strength` (0..1). Y in [0,255]; U/V handled as offsets from 128.
    Gain is deliberately clamped: a dark/bright clip with a very different
    histogram must not flatten contrast by 2-5x or amplify chroma noise.
    """
    (ay, by), (au, bu), (av, bv) = _color_match_coeffs(stats_src, stats_ref, strength)
    # clamp Y to legal range, keep U/V centered
    return (f"lutyuv=y='clip({ay:.4f}*val+{by:.2f},0,255)':"
            f"u='clip({au:.4f}*(val-128)+128+{bu:.2f},0,255)':"
            f"v='clip({av:.4f}*(val-128)+128+{bv:.2f},0,255)'")


def _stats_after_lut(stats: ColorStats,
                     coeffs: tuple[tuple[float, float], ...]) -> ColorStats:
    """Approximate clip statistics after the same affine lutyuv correction.

    This lets the single-pass merger build the seam-mode LUT chain without
    writing/re-encoding a normalized temporary clip for every input. The
    legacy path measures the encoded previous clip; here the affine transform
    is composed analytically, including the lutyuv clamp for the mean.
    """
    def channel(mean: float, std: float, a: float, b: float,
                center: float, lo: float, hi: float) -> tuple[float, float]:
        m = max(lo, min(hi, a * (mean - center) + center + b))
        return m, max(1e-6, abs(a) * std)

    y = channel(stats.y_mean, stats.y_std, coeffs[0][0], coeffs[0][1], 0.0, 0.0, 255.0)
    u = channel(stats.u_mean, stats.u_std, coeffs[1][0], coeffs[1][1], 0.0, -128.0, 127.0)
    v = channel(stats.v_mean, stats.v_std, coeffs[2][0], coeffs[2][1], 0.0, -128.0, 127.0)
    return ColorStats(y[0], y[1], u[0], u[1], v[0], v[1])


# ---------------------------------------------------------------- merge

_TRANSITIONS = {"fade", "fadeblack", "fadewhite", "dissolve", "wipeleft", "wiperight",
                "slideleft", "slideright", "smoothleft", "smoothright", "radial", "none"}
SEAM_MATCH_FRAMES = 39   # local colour reference: previous retained tail vs next retained head
COLOR_MATCH_ANALYSIS_SIZE = (160, 90)  # fast-path stats are downsample-only; final merge stays full-res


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


def _merge_clips_legacy(clips: list[MergeClip], dst: str, base_cfg: dict | None = None,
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


def _merge_frame_ranges(clips: list[MergeClip], cfg: dict,
                        target_size: tuple[int, int] | None):
    """Probe inputs and resolve exact normalized frame ranges for a merge."""
    fps = float(cfg.get("edit", {}).get("fps", 24))
    infos = [probe(c.path) for c in clips]
    if target_size is None:
        target_size = (infos[0]["width"], infos[0]["height"])
    W, H = target_size
    W -= W % 2
    H -= H % 2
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
    return fps, infos, (W, H), ranges, kept_frames, [n / fps for n in kept_frames]


def _merge_color_filters(clips: list[MergeClip], ranges: list[tuple[int, int]],
                         kept_frames: list[int], fps: float, base_index: int,
                         seam: bool, strength: float,
                         progress_cb=None) -> list[str | None]:
    """Pre-compute per-clip lutyuv filters for the single-pass merge.

    Seam mode historically measured the previous *encoded temp clip* tail.
    Here the same chain is composed from raw source windows and the previous
    clip's affine LUT, avoiding the intermediate encode while keeping the
    previous-color-match dependency.
    """
    n = len(clips)
    filters: list[str | None] = [None] * n
    if not any(c.color_match for c in clips):
        return filters
    if not seam:
        bi = max(0, min(int(base_index), n - 1))
        base_stats = color_stats(clips[bi].path, scale_to=COLOR_MATCH_ANALYSIS_SIZE)
        if base_stats is None:
            return filters
        for i in range(1, n):
            c = clips[i]
            if not c.color_match:
                continue
            st = color_stats(c.path, scale_to=COLOR_MATCH_ANALYSIS_SIZE)
            if st is not None:
                filters[i] = color_match_filter(st, base_stats, strength)
        return filters

    if progress_cb:
        progress_cb(0.03, "analyzing seam color match")
    head_stats: dict[int, ColorStats | None] = {}
    tail_stats: dict[int, ColorStats | None] = {}
    for i in range(1, n):
        if not clips[i].color_match:
            continue
        nframes = min(SEAM_MATCH_FRAMES, kept_frames[i - 1], kept_frames[i])
        if nframes <= 0:
            continue
        sf, ef = ranges[i]
        e = min(ef, sf + nframes)
        head_stats[i] = color_stats(clips[i].path, start=sf / fps, end=e / fps,
                                    scale_to=COLOR_MATCH_ANALYSIS_SIZE)
        psf, pef = ranges[i - 1]
        s = max(psf, pef - nframes)
        tail_stats[i - 1] = color_stats(clips[i - 1].path, start=s / fps, end=pef / fps,
                                        scale_to=COLOR_MATCH_ANALYSIS_SIZE)

    coeffs: list[tuple[tuple[float, float], ...] | None] = [None] * n
    for i in range(1, n):
        if not clips[i].color_match:
            continue
        src = head_stats.get(i)
        ref = tail_stats.get(i - 1)
        if ref is not None and coeffs[i - 1] is not None:
            ref = _stats_after_lut(ref, coeffs[i - 1])
        if src is None or ref is None:
            continue
        filters[i] = color_match_filter(src, ref, strength)
        coeffs[i] = _color_match_coeffs(src, ref, strength)
    return filters


def _merge_clips_single_pass(clips: list[MergeClip], dst: str, cfg: dict,
                             strength: float, base_index: int,
                             color_match_mode: str, target_size: tuple[int, int] | None,
                             progress_cb, encoder: str | None) -> str:
    """Merge all hard-cut clips in one FFmpeg filter graph and one encode.

    This is the fast path for the common Ccc workflow (overlap trims, hard
    cuts, transition audio). Complex transitions and non-default audio modes
    stay on the legacy path. Frame ranges are still resolved and checked
    against the same target-fps count; the final output is verified too.
    """
    fps, infos, (W, H), ranges, kept_frames, durs = _merge_frame_ranges(clips, cfg, target_size)
    seam = color_match_mode == "seam"
    color_filters = _merge_color_filters(
        clips, ranges, kept_frames, fps, base_index, seam, strength, progress_cb)

    graph: list[str] = []
    for i, (c, info) in enumerate(zip(clips, infos)):
        vf = [f"scale={W}:{H}:force_original_aspect_ratio=disable",
              f"fps={fps:g}"]
        if color_filters[i]:
            vf.append(color_filters[i])
        vf += [
            "format=yuv420p", "setsar=1",
            f"trim=start_frame={ranges[i][0]}:end_frame={ranges[i][1]}",
            "setpts=PTS-STARTPTS",
        ]
        graph.append(f"[{i}:v:0]" + ",".join(vf) + f"[v{i}]")
        if info["has_audio"]:
            a0, a1 = ranges[i][0] / fps, ranges[i][1] / fps
            af = ("aresample=32000,aformat=sample_fmts=s16:channel_layouts=stereo,"
                  "asetpts=PTS-STARTPTS,"
                  f"apad=whole_dur={a1 + 0.05:.9f},"
                  f"atrim=start={a0:.9f}:end={a1:.9f},asetpts=PTS-STARTPTS")
            graph.append(f"[{i}:a:0]{af}[a{i}]")
        else:
            af = ("anullsrc=r=32000:cl=stereo,"
                  "aformat=sample_fmts=s16:channel_layouts=stereo,"
                  f"atrim=duration={durs[i]:.9f},asetpts=PTS-STARTPTS")
            graph.append(f"{af}[a{i}]")

    vlabels = "".join(f"[v{i}]" for i in range(len(clips)))
    alabels = "".join(f"[a{i}]" for i in range(len(clips)))
    graph.append(f"{vlabels}concat=n={len(clips)}:v=1:a=0[vout]")
    graph.append(f"{alabels}concat=n={len(clips)}:v=0:a=1[aout]")

    args = ["-y", "-hide_banner", "-loglevel", "error"]
    for c in clips:
        args += ["-i", c.path]
    args += ["-filter_complex", ";".join(graph), "-map", "[vout]", "-map", "[aout]"]

    out_path = Path(dst)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_out = out_path.with_name(f"{out_path.stem}.fastmerge.tmp.mp4")
    enc = str(encoder or cfg.get("edit", {}).get("merge_encoder") or "x264").strip().lower()
    if enc not in ("auto", "nvenc", "x264"):
        enc = "x264"
    tries = ["nvenc", "x264"] if enc in ("auto", "nvenc") else ["x264"]
    last_exc: Exception | None = None
    for kind in tries:
        tmp_out.unlink(missing_ok=True)
        if progress_cb:
            progress_cb(0.25 if kind == "nvenc" else 0.30,
                        f"single-pass merge · {kind}")
        if kind == "nvenc":
            video_args = ["-c:v", "h264_nvenc", "-preset", "p4", "-cq", "18",
                          "-b:v", "0", "-pix_fmt", "yuv420p"]
        else:
            video_args = ["-c:v", "libx264", "-preset", "fast", "-crf", "16",
                          "-pix_fmt", "yuv420p"]
        cmd = args + video_args + ["-c:a", "aac", "-b:a", "192k", "-ar", "32000",
                                   str(tmp_out)]
        try:
            _run(cmd)
            if not tmp_out.is_file():
                raise FfmpegError("single-pass merge produced no output")
            expected = sum(kept_frames)
            got = video_frame_count(str(tmp_out))
            if got != expected:
                tmp_out.unlink(missing_ok=True)
                raise FfmpegError(
                    f"单次合并帧数异常: 期望 {expected}，实际 {got}")
            tmp_out.replace(out_path)
            if progress_cb:
                progress_cb(1.0, "done")
            return str(out_path)
        except FfmpegError as exc:
            last_exc = exc
            tmp_out.unlink(missing_ok=True)
            # NVENC can fail on unsupported drivers/GPUs; fall through to the
            # CPU encoder. A CPU failure is surfaced to the caller.
    raise FfmpegError(f"single-pass merge failed: {last_exc}")


def merge_clips(clips: list[MergeClip], dst: str, base_cfg: dict | None = None,
                protect_frames: int = 12, strength: float = 0.6,
                target_size: tuple[int, int] | None = None,
                progress_cb=None, base_index: int = 0,
                audio_mode: str = "transition",
                color_match_mode: str = "base",
                encoder: str | None = None) -> str:
    """Merge clips with optional trims, transitions and color matching.

    The common hard-cut/transition-audio path uses a single FFmpeg filter
    graph and one final encode. Fancy transitions and non-default audio modes
    call the legacy pairwise implementation, preserving their exact behavior.
    `encoder` may be 'x264' (default), 'nvenc' (with x264 fallback), or 'auto'.
    """
    if not clips:
        raise FfmpegError("no clips to merge")
    cfg = base_cfg or config.load_config()
    hard_cut = all(str(c.transition_in or "none").strip().lower() == "none"
                   for c in clips)
    if (len(clips) >= 2 and hard_cut and audio_mode == "transition"
            and color_match_mode in ("base", "seam")):
        if progress_cb:
            progress_cb(0.02, "preparing single-pass merge")
        return _merge_clips_single_pass(
            clips, dst, cfg, strength, base_index, color_match_mode,
            target_size, progress_cb, encoder)
    return _merge_clips_legacy(
        clips, dst, base_cfg=cfg, protect_frames=protect_frames,
        strength=strength, target_size=target_size, progress_cb=progress_cb,
        base_index=base_index, audio_mode=audio_mode,
        color_match_mode=color_match_mode,
    )


def _mt_float(value, default: float = 0.0) -> float:
    try:
        if value is None or value == "":
            return default
        return float(value)
    except (TypeError, ValueError):
        return default


def _mt_probe(path: str) -> dict:
    try:
        return probe(path)
    except Exception:
        return {}


def merge_multitrack(clips: list[MergeClip], dst: str, base_cfg: dict | None = None,
                     overlays: list[dict] | None = None,
                     audio_tracks: list[dict] | None = None,
                     protect_frames: int = 12, strength: float = 0.6,
                     target_size: tuple[int, int] | None = None,
                     progress_cb=None, base_index: int = 0,
                     audio_mode: str = "transition",
                     color_match_mode: str = "base",
                     encoder: str | None = None,
                     base_visible: bool = True,
                     base_audio: bool = True) -> str:
    """Merge V1, then composite free video/audio tracks onto it.

    Overlay clips are video layers stacked in list order (later entries are on
    top). Each overlay may carry a free transform (x/y center and w/h size as
    fractions of the base frame, plus fit=contain|cover|fill). Their audio is
    mixed unless the item is marked muted. Independent audio clips are mixed
    with the V1 audio; each may carry a start_frame and volume. Extra layers
    are clipped to the V1 duration so the final output keeps the main timeline
    length. ``base_visible`` can hide the V1 picture while keeping its time
    base; ``base_audio`` can mute the V1 audio.
    """
    overlays = [dict(x) for x in (overlays or []) if isinstance(x, dict) and x.get("path")]
    audios = [dict(x) for x in (audio_tracks or []) if isinstance(x, dict) and x.get("path")]
    if not overlays and not audios and base_visible and base_audio:
        return merge_clips(
            clips, dst, base_cfg=base_cfg, protect_frames=protect_frames,
            strength=strength, target_size=target_size, progress_cb=progress_cb,
            base_index=base_index, audio_mode=audio_mode,
            color_match_mode=color_match_mode, encoder=encoder,
        )
    if not clips:
        raise FfmpegError("no clips to merge")
    cfg = base_cfg or config.load_config()
    fps = float((cfg.get("edit") or {}).get("fps", 24) or 24)
    dst_p = Path(dst)
    dst_p.parent.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path(tempfile.mkdtemp(prefix="ccc_mt_", dir=str(dst_p.parent)))
    base_path = tmp_dir / "base.mp4"

    def base_cb(p: float, stage: str) -> None:
        if progress_cb:
            progress_cb(max(0.01, min(0.8, float(p) * 0.8)), stage)

    try:
        merge_clips(
            clips, str(base_path), base_cfg=cfg,
            protect_frames=protect_frames, strength=strength,
            target_size=target_size, progress_cb=base_cb,
            base_index=base_index, audio_mode=audio_mode,
            color_match_mode=color_match_mode, encoder=encoder,
        )
        info = _mt_probe(str(base_path))
        W = int(info.get("width") or 0)
        H = int(info.get("height") or 0)
        base_dur = float(info.get("duration") or 0.0)
        has_base_audio = bool(info.get("has_audio"))
        if W <= 0 or H <= 0 or base_dur <= 0:
            raise FfmpegError("multitrack: cannot read merged base video")
        inputs: list[str] = ["-i", str(base_path)]
        input_count = 1
        filters: list[str] = []
        video_layers: list[tuple[str, float, float, int, int]] = []
        audio_labels: list[str] = []
        cur_label = "[0:v:0]"
        if not base_visible:
            filters.append("[0:v:0]drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill[vblack]")
            cur_label = "[vblack]"

        # Overlay video tracks (base first, then each overlay on top).
        for n, ov in enumerate(overlays):
            path = str(ov.get("path") or "")
            if not path or not Path(path).exists():
                continue
            pinfo = _mt_probe(path)
            src_dur = float(pinfo.get("duration") or 0.0)
            if src_dur <= 0:
                continue
            ts = max(0.0, _mt_float(ov.get("trim_start"), 0.0))
            te_raw = ov.get("trim_end")
            te = _mt_float(te_raw, src_dur) if te_raw not in (None, "") else src_dur
            te = min(te, src_dur)
            start = max(0.0, _mt_float(ov.get("start_frame"), 0.0) / fps)
            if te <= ts + 0.001 or start >= base_dur - 0.001:
                continue
            dur = min(te - ts, base_dur - start)
            if dur <= 0.001:
                continue
            inputs += ["-i", path]
            tr = ov.get("transform") if isinstance(ov.get("transform"), dict) else None
            if tr:
                tx = max(-0.5, min(1.5, _mt_float(tr.get("x"), 0.5)))
                ty = max(-0.5, min(1.5, _mt_float(tr.get("y"), 0.5)))
                tw = max(0.02, min(2.0, _mt_float(tr.get("w"), 1.0)))
                th = max(0.02, min(2.0, _mt_float(tr.get("h"), 1.0)))
                fit = str(tr.get("fit") or "contain").strip().lower()
            else:
                tx, ty, tw, th, fit = 0.5, 0.5, 1.0, 1.0, "contain"
            if fit not in ("contain", "cover", "fill"):
                fit = "contain"
            ov_opacity = _adj_clamp(_mt_float(ov.get("opacity"), 100.0), 0.0, 100.0)
            ov_rot = _adj_clamp(_mt_float(ov.get("rotation"), 0.0), -180.0, 180.0)
            ov_mx = bool(ov.get("mirror_x"))
            ov_my = bool(ov.get("mirror_y"))
            ov_crop = ov.get("crop") if isinstance(ov.get("crop"), dict) else {}
            cl = _adj_clamp(_mt_float(ov_crop.get("left"), 0.0), 0.0, 45.0)
            ct = _adj_clamp(_mt_float(ov_crop.get("top"), 0.0), 0.0, 45.0)
            cr = _adj_clamp(_mt_float(ov_crop.get("right"), 0.0), 0.0, 45.0)
            cb = _adj_clamp(_mt_float(ov_crop.get("bottom"), 0.0), 0.0, 45.0)
            prep: list[str] = []
            if (cl + ct + cr + cb) > 0.01:
                keep_w = max(0.1, 1.0 - (cl + cr) / 100.0)
                keep_h = max(0.1, 1.0 - (ct + cb) / 100.0)
                prep.append(
                    f"crop=w=trunc(iw*{keep_w:.6f}/2)*2:h=trunc(ih*{keep_h:.6f}/2)*2:"
                    f"x=trunc(iw*{cl / 100.0:.6f}/2)*2:y=trunc(ih*{ct / 100.0:.6f}/2)*2"
                )
            if ov_mx:
                prep.append("hflip")
            if ov_my:
                prep.append("vflip")
            ov_key = ov.get("key") if isinstance(ov.get("key"), dict) else {}
            ov_mask = ov.get("mask") if isinstance(ov.get("mask"), dict) else {}
            key_f, _key_mode = _adj_key_filters(ov_key)
            out_w = max(2, int(round(W * tw)))
            out_h = max(2, int(round(H * th)))
            left = int(round(W * tx - out_w / 2))
            top = int(round(H * ty - out_h / 2))
            if fit == "cover":
                geom = (f"scale={out_w}:{out_h}:force_original_aspect_ratio=increase,"
                        f"crop={out_w}:{out_h}:(iw-{out_w})/2:(ih-{out_h})/2,"
                        "format=rgba,setsar=1")
            elif fit == "fill":
                geom = f"scale={out_w}:{out_h},format=rgba,setsar=1"
            else:
                geom = (f"scale={out_w}:{out_h}:force_original_aspect_ratio=decrease,"
                        f"format=rgba,pad={out_w}:{out_h}:(ow-iw)/2:(oh-ih)/2:"
                        "color=black@0,setsar=1")
            chain = (
                f"trim=start={ts:.6f}:end={ts + dur:.6f},"
                f"setpts=PTS-STARTPTS+{start:.6f}/TB,fps={fps:.6f}"
            )
            if prep:
                chain += "," + ",".join(prep)
            if key_f:
                chain += "," + ",".join(key_f)
            chain += "," + geom
            filters.append(f"[{input_count}:v:0]{chain}[ovpre{n}]")
            ov_label = f"[ovpre{n}]"
            mask_info = _adj_mask_info(ov_mask, out_w, out_h)
            if mask_info:
                filters.append(
                    _adj_mask_source(
                        mask_info, out_w, out_h, dur, fps,
                        start=start, as_gray=False, alpha_only=True,
                    ) + f"[ovmsk{n}]"
                )
                filters.append(f"[ovpre{n}]format=rgba[ovrgba{n}]")
                filters.append(
                    f"[ovrgba{n}][ovmsk{n}]blend=all_mode=multiply:all_opacity=1,"
                    f"format=rgba[ovm{n}]"
                )
                ov_label = f"[ovm{n}]"
            post: list[str] = []
            if abs(ov_rot) > 0.01:
                post.append(
                    f"rotate={ov_rot * math.pi / 180.0:.6f}:"
                    "ow=rotw(iw):oh=roth(ih):c=none"
                )
            if ov_opacity < 99.99:
                post.append(f"colorchannelmixer=aa={ov_opacity / 100.0:.6f}")
            if post:
                filters.append(f"{ov_label}{','.join(post)}[ov{n}]")
                ov_label = f"[ov{n}]"
            if pinfo.get("has_audio") and not ov.get("muted"):
                avol = max(0.0, min(4.0, _mt_float(ov.get("volume"), 1.0)))
                delay_ms = int(round(start * 1000))
                alabel = f"[ovaud{n}]"
                filters.append(
                    f"[{input_count}:a:0]atrim=start={ts:.6f}:end={ts + dur:.6f},"
                    f"asetpts=PTS-STARTPTS,aresample=48000,"
                    f"aformat=sample_fmts=fltp:channel_layouts=stereo,"
                    f"volume={avol:.6f},adelay={delay_ms}|{delay_ms}{alabel}"
                )
                audio_labels.append(alabel)
            video_layers.append((ov_label, start, start + dur, left, top, out_w, out_h))
            input_count += 1

        for i, (ov_label, start, end, left, top, out_w, out_h) in enumerate(video_layers):
            out_label = f"[vmt{i}]"
            filters.append(
                f"{cur_label}{ov_label}overlay=eof_action=pass:shortest=0:"
                f"x={left}-(overlay_w-{out_w})/2:"
                f"y={top}-(overlay_h-{out_h})/2:"
                f"enable='between(t,{start:.6f},{end:.6f})'{out_label}"
            )
            cur_label = out_label
        need_video_reencode = bool(video_layers) or not base_visible
        vout = cur_label if need_video_reencode else None

        # Independent audio tracks.
        for n, au in enumerate(audios):
            path = str(au.get("path") or "")
            if not path or not Path(path).exists():
                continue
            pinfo = _mt_probe(path)
            src_dur = float(pinfo.get("duration") or 0.0)
            if src_dur <= 0 or not pinfo.get("has_audio") or au.get("muted"):
                continue
            ts = max(0.0, _mt_float(au.get("trim_start"), 0.0))
            te_raw = au.get("trim_end")
            te = _mt_float(te_raw, src_dur) if te_raw not in (None, "") else src_dur
            te = min(te, src_dur)
            start = max(0.0, _mt_float(au.get("start_frame"), 0.0) / fps)
            if te <= ts + 0.001 or start >= base_dur - 0.001:
                continue
            dur = min(te - ts, base_dur - start)
            if dur <= 0.001:
                continue
            volume = max(0.0, min(4.0, _mt_float(au.get("volume"), 1.0)))
            delay_ms = int(round(start * 1000))
            inputs += ["-i", path]
            label = f"[aud{n}]"
            filters.append(
                f"[{input_count}:a:0]atrim=start={ts:.6f}:end={ts + dur:.6f},"
                f"asetpts=PTS-STARTPTS,aresample=48000,"
                f"aformat=sample_fmts=fltp:channel_layouts=stereo,"
                f"volume={volume:.6f},adelay={delay_ms}|{delay_ms}{label}"
            )
            audio_labels.append(label)
            input_count += 1

        include_base_audio = bool(has_base_audio and base_audio)
        aout = None
        if audio_labels:
            mix_inputs = []
            if include_base_audio:
                filters.append(
                    "[0:a:0]aresample=48000,"
                    "aformat=sample_fmts=fltp:channel_layouts=stereo[abase]"
                )
                mix_inputs.append("[abase]")
            mix_inputs.extend(audio_labels)
            if len(mix_inputs) == 1:
                mixed = f"{mix_inputs[0]}apad=whole_dur={base_dur:.6f},atrim=duration={base_dur:.6f}[aout]"
            else:
                mixed = (
                    f"{''.join(mix_inputs)}amix=inputs={len(mix_inputs)}:"
                    f"duration=longest:dropout_transition=0:normalize=0,"
                    f"apad=whole_dur={base_dur:.6f},atrim=duration={base_dur:.6f}[aout]"
                )
            filters.append(mixed)
            aout = "[aout]"

        if not need_video_reencode and not aout and include_base_audio:
            shutil.copyfile(str(base_path), str(dst_p))
            if progress_cb:
                progress_cb(1.0, "done")
            return str(dst_p)

        out_path = tmp_dir / "composite.mp4"
        args = ["-y", "-hide_banner", "-loglevel", "error"] + inputs
        if filters:
            args += ["-filter_complex", ";".join(filters)]
        if need_video_reencode:
            args += ["-map", vout, "-c:v", "libx264", "-preset", "fast", "-crf", "16"]
        else:
            args += ["-map", "0:v:0", "-c:v", "copy"]
        if aout:
            args += ["-map", aout, "-c:a", "aac", "-ar", "48000", "-b:a", "160k"]
        elif include_base_audio:
            args += ["-map", "0:a:0?", "-c:a", "copy"]
        args += ["-t", f"{base_dur:.6f}", str(out_path)]
        if progress_cb:
            progress_cb(0.9, "compositing extra tracks")
        _run(args)
        if not out_path.exists():
            raise FfmpegError("multitrack composite produced no output")
        shutil.move(str(out_path), str(dst_p))
        if progress_cb:
            progress_cb(1.0, "done")
        return str(dst_p)
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def convert_image_to_video(src: str, dst: str, duration: float = 5.0,
                           fps: int = 24) -> str:
    """Turn a still image into a short 16:9 MP4 for timeline/merge use."""
    if not Path(src).exists():
        raise FfmpegError(f"图片不存在: {src}")
    dur = max(0.2, min(120.0, float(duration or 5.0)))
    r = int(fps or 24)
    dst_p = Path(dst)
    dst_p.parent.mkdir(parents=True, exist_ok=True)
    _run([
        "-y", "-hide_banner", "-loglevel", "error",
        "-loop", "1", "-framerate", str(r), "-i", src,
        "-t", f"{dur:.3f}",
        "-vf", f"scale=1920:1080:force_original_aspect_ratio=decrease,"
               f"pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps={r},format=yuv420p",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
        "-an", str(dst_p),
    ], timeout=300)
    return str(dst_p)


def derive_clip(src: str, dst: str, operation: str, trim_start: float = 0.0,
                trim_end: float | None = None, time: float = 0.0,
                duration: float = 3.0, fps: int = 24) -> str:
    """Create a derived project MP4 for timeline editing operations.

    operation:
      strip_audio - copy the video stream and remove audio
      mirror      - horizontal flip of the full source (audio kept)
      reverse     - reverse the trimmed segment (video + audio)
      freeze      - turn the frame at ``time`` into a short silent clip
    """
    src_p = Path(src)
    if not src_p.exists():
        raise FfmpegError(f"源文件不存在: {src}")
    info = probe(str(src_p))
    src_dur = float(info.get("duration") or 0.0)
    if operation == "strip_audio":
        if not int(info.get("width") or 0) or not info.get("fps"):
            raise FfmpegError("该文件没有视频画面，不能分离音频")
    elif operation in ("mirror", "reverse"):
        if not int(info.get("width") or 0) or not info.get("fps"):
            raise FfmpegError("该文件没有视频画面")
        if src_dur <= 0:
            raise FfmpegError("无法读取源视频时长")
    elif operation == "freeze":
        if not int(info.get("width") or 0) or not info.get("fps"):
            raise FfmpegError("该文件没有视频画面")
        if src_dur <= 0:
            raise FfmpegError("无法读取源视频时长")
    else:
        raise FfmpegError(f"未知的片段处理类型: {operation}")

    dst_p = Path(dst)
    dst_p.parent.mkdir(parents=True, exist_ok=True)
    if operation == "strip_audio":
        _run([
            "-y", "-hide_banner", "-loglevel", "error", "-i", str(src_p),
            "-map", "0:v:0", "-c:v", "copy", "-an",
            "-movflags", "+faststart", str(dst_p),
        ], timeout=900)
        return str(dst_p)
    if operation == "mirror":
        args = [
            "-y", "-hide_banner", "-loglevel", "error", "-i", str(src_p),
            "-map", "0:v:0", "-vf", "hflip",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
            "-pix_fmt", "yuv420p", "-movflags", "+faststart",
        ]
        if info.get("has_audio"):
            args += ["-map", "0:a:0", "-c:a", "aac", "-b:a", "192k"]
        else:
            args += ["-an"]
        args += [str(dst_p)]
        _run(args, timeout=900)
        return str(dst_p)
    if operation == "reverse":
        ts = max(0.0, min(float(trim_start or 0.0), max(0.0, src_dur - 0.001)))
        te = src_dur if trim_end is None or trim_end == "" else float(trim_end)
        te = max(ts + 0.001, min(te, src_dur))
        filters = [
            f"[0:v:0]trim=start={ts:.6f}:end={te:.6f},setpts=PTS-STARTPTS,reverse[v]"
        ]
        maps = ["-map", "[v]"]
        if info.get("has_audio"):
            filters.append(
                f"[0:a:0]atrim=start={ts:.6f}:end={te:.6f},"
                "asetpts=PTS-STARTPTS,areverse[a]"
            )
            maps += ["-map", "[a]", "-c:a", "aac", "-b:a", "192k"]
        else:
            maps += ["-an"]
        _run([
            "-y", "-hide_banner", "-loglevel", "error", "-i", str(src_p),
            "-filter_complex", ";".join(filters), *maps,
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
            "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(dst_p),
        ], timeout=1800)
        return str(dst_p)
    # freeze
    out_fps = int(fps or info.get("fps") or 24)
    t = max(0.0, min(float(time or 0.0), max(0.0, src_dur - 1.0 / max(1, out_fps))))
    dur = max(0.2, min(30.0, float(duration or 3.0)))
    tmp_dir = Path(tempfile.mkdtemp(prefix="ccc_freeze_", dir=str(dst_p.parent)))
    frame = tmp_dir / "frame.png"
    try:
        _run([
            "-y", "-hide_banner", "-loglevel", "error",
            "-ss", f"{t:.6f}", "-i", str(src_p),
            "-frames:v", "1", "-f", "image2", str(frame),
        ], timeout=300)
        if not frame.exists():
            raise FfmpegError("定格取帧失败")
        _run([
            "-y", "-hide_banner", "-loglevel", "error",
            "-loop", "1", "-framerate", str(out_fps), "-i", str(frame),
            "-t", f"{dur:.3f}",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
            "-pix_fmt", "yuv420p", "-an", "-movflags", "+faststart", str(dst_p),
        ], timeout=600)
        if not dst_p.exists():
            raise FfmpegError("定格视频生成失败")
        return str(dst_p)
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


# ---------------------------------------------------------- clip adjustments
def _adj_f(value, default: float = 0.0) -> float:
    try:
        if value is None or value == "":
            return float(default)
        n = float(value)
        return n if math.isfinite(n) else float(default)
    except (TypeError, ValueError):
        return float(default)


def _adj_clamp(value, lo: float, hi: float) -> float:
    return max(lo, min(hi, value))


def _adj_even(value: float, lo: int = 2) -> int:
    return max(lo, int(round(float(value) / 2.0)) * 2)


def _adj_sub(adjust: dict, key: str) -> dict:
    v = adjust.get(key) if isinstance(adjust, dict) else None
    return v if isinstance(v, dict) else {}


def _adj_color_filters(color: dict) -> list[str]:
    """Translate the color-grading panel into FFmpeg video filters."""
    if not isinstance(color, dict):
        return []
    out: list[str] = []
    temp = _adj_clamp(_adj_f(color.get("temperature")), -100.0, 100.0)
    if abs(temp) > 0.01:
        # FFmpeg's colortemperature filter turns a picture warm at lower K.
        kelvin = _adj_clamp(6500.0 - temp * 30.0, 1000.0, 40000.0)
        out.append(f"colortemperature=temperature={kelvin:.2f}")
    tint = _adj_clamp(_adj_f(color.get("tint")), -100.0, 100.0)
    if abs(tint) > 0.01:
        t = tint / 100.0
        out.append(
            "colorchannelmixer="
            f"rr={1.0 - 0.15 * t:.5f}:gg={1.0 + 0.25 * t:.5f}:bb={1.0 - 0.15 * t:.5f}"
        )
    bright = _adj_clamp(_adj_f(color.get("brightness")), -100.0, 100.0)
    contrast = _adj_clamp(_adj_f(color.get("contrast")), -100.0, 100.0)
    sat = _adj_clamp(_adj_f(color.get("saturation")), -100.0, 100.0)
    if abs(bright) + abs(contrast) + abs(sat) > 0.01:
        eq: list[str] = []
        if abs(bright) > 0.01:
            eq.append(f"brightness={bright / 100.0 * 0.35:.5f}")
        if abs(contrast) > 0.01:
            eq.append(f"contrast={1.0 + contrast / 100.0 * 0.55:.5f}")
        if abs(sat) > 0.01:
            factor = 1.0 + sat / 100.0 * (0.80 if sat >= 0 else 0.95)
            eq.append(f"saturation={_adj_clamp(factor, 0.0, 3.0):.5f}")
        out.append("eq=" + ":".join(eq))
    highlights = _adj_clamp(_adj_f(color.get("highlights")), -100.0, 100.0)
    shadows = _adj_clamp(_adj_f(color.get("shadows")), -100.0, 100.0)
    if abs(highlights) + abs(shadows) > 0.01:
        hi, sh = highlights / 100.0, shadows / 100.0
        ys = [
            0.0,
            _adj_clamp(0.25 + 0.35 * sh, 0.0, 0.90),
            _adj_clamp(0.50 + 0.10 * sh + 0.10 * hi, 0.0, 0.95),
            _adj_clamp(0.75 + 0.35 * hi, 0.0, 0.99),
            1.0,
        ]
        for i in (1, 2, 3):
            ys[i] = max(ys[i], ys[i - 1] + 0.01)
        ys[3] = min(ys[3], 0.99)
        xs = [0.0, 0.25, 0.50, 0.75, 1.0]
        pts = " ".join(f"{x:.2f}/{y:.3f}" for x, y in zip(xs, ys))
        out.append(f"curves=m='{pts}'")
    fade = _adj_clamp(_adj_f(color.get("fade")), 0.0, 100.0)
    if fade > 0.01:
        lift = fade / 100.0 * 0.18
        top = 1.0 - fade / 100.0 * 0.18
        out.append(
            f"colorlevels=romin={lift:.5f}:gomin={lift:.5f}:bomin={lift:.5f}:"
            f"romax={top:.5f}:gomax={top:.5f}:bomax={top:.5f}"
        )
    sharp = _adj_clamp(_adj_f(color.get("sharpness")), 0.0, 100.0)
    if sharp > 0.01:
        amount = sharp / 100.0 * 1.5
        out.append(f"unsharp=5:5:{amount:.4f}:5:5:0")
    vignette = _adj_clamp(_adj_f(color.get("vignette")), 0.0, 100.0)
    if vignette > 0.01:
        # Larger lens angle = stronger darkening; 0 disables the filter.
        angle = math.pi / max(1.6, 5.5 - vignette * 0.035)
        out.append(f"vignette=angle={angle:.6f}")
    return out


def _adj_hex_rgb(value, default: tuple[int, int, int] = (0, 255, 0)) -> tuple[int, int, int]:
    s = str(value or "").strip()
    if s.startswith("#"):
        s = s[1:]
    if len(s) == 3:
        s = "".join(ch * 2 for ch in s)
    if len(s) != 6:
        return default
    try:
        return tuple(int(s[i:i + 2], 16) for i in (0, 2, 4))
    except ValueError:
        return default


def _adj_key_filters(key: dict) -> tuple[list[str], str]:
    """Translate the cutout panel into chroma/luma key filters."""
    if not isinstance(key, dict):
        return [], "off"
    mode = str(key.get("mode") or "off").strip().lower()
    if mode not in ("off", "green", "blue", "black", "white", "custom"):
        return [], "off"
    if mode == "off":
        return [], mode
    similarity = _adj_clamp(_adj_f(key.get("similarity"), 30.0), 0.0, 100.0)
    blend_pct = _adj_clamp(_adj_f(key.get("blend"), 10.0), 0.0, 100.0)
    out: list[str] = []
    if mode in ("green", "blue", "custom"):
        if mode == "green":
            color = "0x00FF00"
        elif mode == "blue":
            color = "0x0000FF"
        else:
            r, g, b = _adj_hex_rgb(key.get("color"))
            color = f"0x{r:02X}{g:02X}{b:02X}"
        sim = _adj_clamp(0.01 + similarity / 100.0 * 0.50, 0.01, 0.90)
        bl = _adj_clamp(blend_pct / 100.0 * 0.50, 0.0, 0.90)
        out.append(
            f"chromakey=color={color}:similarity={sim:.5f}:blend={bl:.5f}"
        )
        if bool(key.get("spill")) and mode in ("green", "blue"):
            out.append(
                f"despill=type={'green' if mode == 'green' else 'blue'}:"
                "mix=0.5:expand=0.0:alpha=0"
            )
        return out, mode
    # Black / white background: key by luminance. The similarity slider maps
    # to a symmetric tolerance around the black or white end.
    tol = _adj_clamp(0.01 + similarity / 100.0 * 0.50, 0.01, 0.60)
    soft = _adj_clamp(blend_pct / 100.0 * 0.50, 0.0, 0.50)
    threshold = tol if mode == "black" else 1.0 - tol
    out.append(
        f"lumakey=threshold={threshold:.5f}:tolerance={tol:.5f}:softness={soft:.5f}"
    )
    return out, mode


def _adj_mask_info(mask: dict, target_w: int, target_h: int) -> dict | None:
    """Build a low-resolution grayscale mask expression and its extras."""
    if not isinstance(mask, dict):
        return None
    shape = str(mask.get("shape") or "none").strip().lower()
    if shape not in ("rectangle", "ellipse", "linear"):
        return None
    W = max(2, int(target_w))
    H = max(2, int(target_h))
    if W >= H:
        mw = 320
        mh = _adj_even(320.0 * H / max(1.0, float(W)))
    else:
        mh = 320
        mw = _adj_even(320.0 * W / max(1.0, float(H)))
    x = _adj_clamp(_adj_f(mask.get("x"), 50.0), 0.0, 100.0)
    y = _adj_clamp(_adj_f(mask.get("y"), 50.0), 0.0, 100.0)
    w = _adj_clamp(_adj_f(mask.get("w"), 60.0), 1.0, 100.0)
    h = _adj_clamp(_adj_f(mask.get("h"), 60.0), 1.0, 100.0)
    rot = _adj_clamp(_adj_f(mask.get("rotation"), 0.0), -180.0, 180.0)
    feather = _adj_clamp(_adj_f(mask.get("feather"), 8.0), 0.0, 50.0)
    invert = bool(mask.get("invert"))
    cx, cy = mw * x / 100.0, mh * y / 100.0
    rad = math.radians(rot)
    co, si = math.cos(rad), math.sin(rad)
    dx = f"(X-{cx:.4f})"
    dy = f"(Y-{cy:.4f})"
    rx = f"(({dx})*{co:.6f}+({dy})*{si:.6f})"
    ry = f"(-({dx})*{si:.6f}+({dy})*{co:.6f})"
    sigma = 0.0
    if shape == "rectangle":
        hw = max(0.5, mw * w / 200.0)
        hh = max(0.5, mh * h / 200.0)
        expr = f"255*lte(abs({rx}),{hw:.4f})*lte(abs({ry}),{hh:.4f})"
        sigma = min(mw, mh) * feather / 100.0 * 0.5
    elif shape == "ellipse":
        hw = max(0.5, mw * w / 200.0)
        hh = max(0.5, mh * h / 200.0)
        expr = f"255*lte(pow({rx}/{hw:.4f},2)+pow({ry}/{hh:.4f},2),1)"
        sigma = min(mw, mh) * feather / 100.0 * 0.5
    else:
        fw = max(0.75, min(mw, mh) * max(feather, 1.0) / 100.0 * 0.5)
        expr = f"255*clip(0.5-({rx})/{2.0 * fw:.4f},0,1)"
    if invert:
        expr = f"(255-({expr}))"
    return {
        "shape": shape, "expr": expr, "sigma": sigma,
        "mw": mw, "mh": mh,
    }


def _adj_mask_source(mask_info: dict, target_w: int, target_h: int,
                     duration: float, fps: float, start: float = 0.0,
                     as_gray: bool = False, alpha_only: bool = False) -> str:
    """Filter chain (no input) producing a white-on-black soft mask stream."""
    mw, mh = int(mask_info["mw"]), int(mask_info["mh"])
    expr = mask_info["expr"]
    if alpha_only:
        geq = f"geq=r=255:g=255:b=255:a='{expr}'"
    else:
        geq = f"geq=r='{expr}':g='{expr}':b='{expr}':a=255"
    chain = (
        f"color=c=black:s={mw}x{mh}:r={fps:.6f}:d={duration + 0.25:.6f},"
        f"format=rgba,{geq}"
    )
    sigma = float(mask_info.get("sigma") or 0.0)
    if sigma > 0.01:
        chain += f",gblur=sigma={sigma:.3f}:steps=1"
    chain += (
        f",scale={int(target_w)}:{int(target_h)}:flags=bilinear,"
        + ("format=gray" if as_gray else "format=rgba")
    )
    if start > 0.0001:
        chain += f",setpts=PTS+{start:.6f}/TB"
    return chain


def adjust_clip(src: str, dst: str, adjust: dict, trim_start: float = 0.0,
                trim_end: float | None = None, media: str = "video",
                bake_geometry: bool = True, fps: float | None = None) -> str:
    """Render a clip with the adjustment panel's values baked into a file.

    The source is never modified.  trim_start/trim_end select the base range so
    subsequent re-adjustments can rebuild from the original pixels/sound.
    ``media='audio'`` renders an audio-only file; ``bake_geometry=False`` is
    used for overlay clips whose position/opacity/rotation/crop are composited
    at merge time instead of being burned into the file.
    """
    src_p = Path(src)
    if not src_p.exists():
        raise FfmpegError(f"源文件不存在: {src}")
    info = probe(str(src_p))
    src_dur = float(info.get("duration") or 0.0)
    ts = max(0.0, float(trim_start or 0.0))
    if trim_end is None or trim_end == "":
        te = src_dur
    else:
        te = float(trim_end)
    te = min(max(0.0, te), src_dur)
    if te <= ts + 1e-4:
        raise FfmpegError("调节范围为空（入点必须小于出点）")
    adjust = adjust if isinstance(adjust, dict) else {}
    video = _adj_sub(adjust, "video")
    audio = _adj_sub(adjust, "audio")
    speed = _adj_sub(adjust, "speed")
    color = _adj_sub(adjust, "color")
    kind = str(media or "video").strip().lower()
    speed_f = _adj_clamp(_adj_f(speed.get("factor"), 1.0), 0.25, 4.0)
    pitch = bool(speed.get("pitch"))
    reverse = bool(speed.get("reverse"))
    out_dur = (te - ts) / speed_f
    has_audio = bool(info.get("has_audio"))
    if kind == "audio" and not has_audio:
        raise FfmpegError("该文件没有音频，无法应用音频调节")
    if kind != "audio" and (not int(info.get("width") or 0) or not info.get("fps")):
        raise FfmpegError("该文件没有视频画面，无法应用画面调节")
    fps_value = float(fps or info.get("fps") or 24.0)
    if fps_value <= 0:
        fps_value = 24.0

    def audio_filters() -> list[str]:
        af = [
            "aresample=48000",
            "aformat=sample_fmts=fltp:channel_layouts=stereo",
            f"atrim=start={ts:.6f}:end={te:.6f}",
            "asetpts=PTS-STARTPTS",
        ]
        if reverse:
            af.append("areverse")
        if abs(speed_f - 1.0) > 1e-6 or pitch:
            af.append(
                f"rubberband=tempo={speed_f:.6f}:"
                f"pitch={(speed_f if pitch else 1.0):.6f}"
            )
        denoise = str(audio.get("denoise") or "off").strip().lower()
        if denoise in ("low", "mid", "high"):
            nr, nf = {"low": (6, -25), "mid": (12, -30), "high": (18, -35)}[denoise]
            af.append(f"afftdn=nr={nr}:nf={nf}")
        volume_db = _adj_clamp(_adj_f(audio.get("volume")), -60.0, 12.0)
        if abs(volume_db) > 0.01:
            af.append(f"volume={10.0 ** (volume_db / 20.0):.6f}")
        fade_in = _adj_clamp(_adj_f(audio.get("fade_in")), 0.0, 30.0)
        fade_out = _adj_clamp(_adj_f(audio.get("fade_out")), 0.0, 30.0)
        fade_in = min(fade_in, out_dur)
        fade_out = min(fade_out, out_dur)
        if fade_in > 0.001:
            af.append(f"afade=t=in:st=0:d={fade_in:.6f}")
        if fade_out > 0.001:
            af.append(
                f"afade=t=out:st={max(0.0, out_dur - fade_out):.6f}:d={fade_out:.6f}"
            )
        return af

    dst_p = Path(dst)
    dst_p.parent.mkdir(parents=True, exist_ok=True)
    if kind == "audio":
        args = [
            "-y", "-hide_banner", "-loglevel", "error", "-i", str(src_p),
            "-vn", "-af", ",".join(audio_filters()),
            "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
            "-t", f"{out_dur:.6f}", "-movflags", "+faststart", str(dst_p),
        ]
        _run(args, timeout=1800)
        if not dst_p.exists():
            raise FfmpegError("调节音频渲染失败")
        return str(dst_p)

    W = int(info.get("width") or 0)
    H = int(info.get("height") or 0)
    W -= W % 2
    H -= H % 2
    key = _adj_sub(adjust, "key")
    mask = _adj_sub(adjust, "mask")
    key_f, key_mode = _adj_key_filters(key) if bake_geometry else ([], "off")
    key_enabled = bool(key_f) and bake_geometry
    mask_info = _adj_mask_info(mask, W, H) if bake_geometry else None
    mask_enabled = bool(mask_info)
    base_v = [
        f"trim=start={ts:.6f}:end={te:.6f}",
        "setpts=PTS-STARTPTS",
        f"fps={fps_value:.6f}",
    ]

    def speed_tail() -> list[str]:
        tail: list[str] = []
        if reverse:
            tail.append("reverse")
        if abs(speed_f - 1.0) > 1e-6:
            tail += [f"setpts=PTS/{speed_f:.9f}", f"fps={fps_value:.6f}"]
        return tail

    color_f = _adj_color_filters(color)
    crop = video.get("crop") if isinstance(video.get("crop"), dict) else {}
    cl = _adj_clamp(_adj_f(crop.get("left")), 0.0, 45.0)
    ct = _adj_clamp(_adj_f(crop.get("top")), 0.0, 45.0)
    cr = _adj_clamp(_adj_f(crop.get("right")), 0.0, 45.0)
    cb = _adj_clamp(_adj_f(crop.get("bottom")), 0.0, 45.0)
    crop_any = (cl + ct + cr + cb) > 0.01
    mirror_x = bool(video.get("mirror_x") or video.get("mirror"))
    mirror_y = bool(video.get("mirror_y"))
    scale_pct = _adj_clamp(_adj_f(video.get("scale"), 100.0), 10.0, 300.0)
    xf = _adj_clamp(_adj_f(video.get("x"), 50.0), 0.0, 100.0) / 100.0
    yf = _adj_clamp(_adj_f(video.get("y"), 50.0), 0.0, 100.0) / 100.0
    rotation = _adj_clamp(_adj_f(video.get("rotation")), -180.0, 180.0)
    opacity = _adj_clamp(_adj_f(video.get("opacity"), 100.0), 0.0, 100.0)
    geom_changed = bool(
        bake_geometry and (
            crop_any or mirror_x or mirror_y or abs(scale_pct - 100.0) > 0.01
            or abs(rotation) > 0.01 or opacity < 99.99
            or abs(xf - 0.5) > 0.001 or abs(yf - 0.5) > 0.001
        )
    )
    has_audio_out = has_audio
    af = ",".join(audio_filters())
    if not (geom_changed or key_enabled or mask_enabled):
        vf = ",".join(base_v + color_f + speed_tail() + ["format=yuv420p"])
        args = [
            "-y", "-hide_banner", "-loglevel", "error", "-i", str(src_p),
            "-vf", vf,
        ]
        if has_audio_out:
            args += ["-af", af]
        else:
            args += ["-an"]
        args += [
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
            "-pix_fmt", "yuv420p",
        ]
        if has_audio_out:
            args += ["-c:a", "aac", "-b:a", "192k", "-ar", "48000"]
        args += ["-t", f"{out_dur:.6f}", "-movflags", "+faststart", str(dst_p)]
        _run(args, timeout=1800)
        if not dst_p.exists():
            raise FfmpegError("调节视频渲染失败")
        return str(dst_p)

    pre: list[str] = []
    cw0, ch0 = W, H
    if crop_any:
        cw0 = _adj_even(W * max(0.1, 1.0 - (cl + cr) / 100.0))
        ch0 = _adj_even(H * max(0.1, 1.0 - (ct + cb) / 100.0))
        cx0 = max(0, min(W - cw0, int(round(W * cl / 100.0))))
        cy0 = max(0, min(H - ch0, int(round(H * ct / 100.0))))
        pre.append(f"crop={cw0}:{ch0}:{cx0}:{cy0}")
    if mirror_x:
        pre.append("hflip")
    if mirror_y:
        pre.append("vflip")
    if abs(scale_pct - 100.0) > 0.01:
        sw = _adj_even(cw0 * scale_pct / 100.0)
        sh = _adj_even(ch0 * scale_pct / 100.0)
        pre.append(f"scale={sw}:{sh}:flags=lanczos")
    post = ["format=rgba"]
    if abs(rotation) > 0.01:
        rad = rotation * math.pi / 180.0
        post.append(f"rotate={rad:.6f}:ow=rotw(iw):oh=roth(ih):c=none")
    if opacity < 99.99:
        post.append(f"colorchannelmixer=aa={opacity / 100.0:.6f}")
    fg_chain = (
        base_v + pre + (key_f if key_enabled else [])
        + color_f + speed_tail() + post
    )
    graph = [f"[0:v:0]{','.join(fg_chain)}[fg]"]
    graph.append(
        f"color=c=black:s={W}x{H}:r={fps_value:.6f}:d={out_dur + 0.5:.6f}[bg]"
    )
    graph.append(
        "[bg][fg]overlay="
        f"x={xf:.6f}*main_w-overlay_w/2:y={yf:.6f}*main_h-overlay_h/2:"
        "shortest=1[vcomp]"
    )
    if mask_enabled:
        graph.append("[vcomp]format=rgba[vcrgba]")
        graph.append(
            _adj_mask_source(
                mask_info, W, H, out_dur, fps_value, start=0.0, as_gray=False
            ) + "[vmask]"
        )
        graph.append(
            "[vcrgba][vmask]blend=all_mode=multiply:all_opacity=1,"
            "format=gbrp,format=yuv420p[vout]"
        )
    else:
        graph.append("[vcomp]format=yuv420p[vout]")
    if has_audio_out:
        graph.append(f"[0:a:0]{af}[aout]")
    args = [
        "-y", "-hide_banner", "-loglevel", "error", "-i", str(src_p),
        "-filter_complex", ";".join(graph), "-map", "[vout]",
    ]
    if has_audio_out:
        args += ["-map", "[aout]", "-c:a", "aac", "-b:a", "192k", "-ar", "48000"]
    else:
        args += ["-an"]
    args += [
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
        "-pix_fmt", "yuv420p", "-t", f"{out_dur:.6f}",
        "-movflags", "+faststart", str(dst_p),
    ]
    _run(args, timeout=1800)
    if not dst_p.exists():
        raise FfmpegError("调节视频渲染失败")
    return str(dst_p)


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
