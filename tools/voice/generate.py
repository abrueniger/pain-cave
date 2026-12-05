# /// script
# requires-python = ">=3.10"
# dependencies = ["mlx-audio", "soundfile", "numpy"]
# ///
"""Generates the ramp-test coach clips with Fish Audio S2 Pro (local, Apple Silicon via mlx-audio).

    uv run tools/voice/generate.py                 # missing or changed clips only
    uv run tools/voice/generate.py --only step-220,end-done --force

Voice = reference.flac + its transcript (lines.json "reference"); delivery = inline [tags] in each text.
Output: src/renderer/public/voice/<id>.ogg (Opus, mono, loudness-normalised). Needs ffmpeg with libopus.
manifest.json records text and seed per clip, so a clip is only regenerated when its text changes.
Fish Audio S2 is licensed under the Fish Audio Research License (non-commercial use) — see NOTICE.
"""
import argparse
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import mlx.core as mx
import numpy as np
import soundfile as sf
from mlx_audio.tts.utils import load_model

HERE = Path(__file__).resolve().parent
OUT = HERE.parents[1] / "src" / "renderer" / "public" / "voice"
MODEL = "mlx-community/fish-audio-s2-pro-8bit"
CHARS_PER_S = 14  # rough speaking rate for the length check
SEEDS_TRIED = 4


def expected_s(text: str) -> float:
    return len(re.sub(r"\[[^\]]*\]", "", text).strip()) / CHARS_PER_S


def plausible(secs: float, text: str) -> bool:
    # Too long usually means the model added words; too short means it dropped some.
    e = expected_s(text)
    return 0.5 * e - 0.5 <= secs <= 2 * e + 1.5


def trim(audio: np.ndarray, sr: int, threshold=0.01, pad_s=0.05) -> np.ndarray:
    loud = np.flatnonzero(np.abs(audio) > threshold)
    if not len(loud):
        return audio
    pad = int(pad_s * sr)
    return audio[max(0, loud[0] - pad): loud[-1] + pad]


def encode(audio: np.ndarray, sr: int, dest: Path):
    with tempfile.NamedTemporaryFile(suffix=".wav") as tmp:
        sf.write(tmp.name, audio, sr)
        subprocess.run(
            ["ffmpeg", "-loglevel", "error", "-y", "-i", tmp.name,
             "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-ar", "48000", "-ac", "1",
             "-c:a", "libopus", "-b:a", "48k", str(dest)],
            check=True,
        )


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", help="comma-separated clip ids")
    ap.add_argument("--force", action="store_true", help="regenerate even if unchanged")
    ap.add_argument("--seed", type=int, help="first seed to try (default: the recorded one, else 1)")
    args = ap.parse_args()

    doc = json.loads((HERE / "lines.json").read_text())
    lines: dict[str, str] = doc["lines"]
    manifest_path = HERE / "manifest.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}

    ids = args.only.split(",") if args.only else list(lines)
    unknown = [i for i in ids if i not in lines]
    if unknown:
        sys.exit(f"unknown ids: {', '.join(unknown)}")
    todo = [i for i in ids if args.force or manifest.get(i, {}).get("text") != lines[i] or not (OUT / f"{i}.ogg").exists()]
    if not todo:
        print("nothing to do")
        return

    OUT.mkdir(parents=True, exist_ok=True)
    model = load_model(MODEL)
    sr = model.sample_rate
    ref, ref_sr = sf.read(HERE / doc["reference"]["audio"], dtype="float32")
    if ref_sr != sr:
        sys.exit(f"reference must be {sr} Hz, is {ref_sr} Hz")
    ref = mx.array(ref)

    flagged = []
    for n, cid in enumerate(todo, 1):
        text = lines[cid]
        first = args.seed or manifest.get(cid, {}).get("seed", 1)
        best = None
        for seed in range(first, first + SEEDS_TRIED):
            mx.random.seed(seed)
            res = model.generate(text=text, ref_audio=ref, ref_text=doc["reference"]["text"], verbose=False)
            audio = trim(np.concatenate([np.array(r.audio) for r in res]), sr)
            secs = len(audio) / sr
            score = abs(secs - expected_s(text))
            if best is None or score < best[0]:
                best = (score, seed, audio, secs)
            if plausible(secs, text):
                break
        _, seed, audio, secs = best
        ok = plausible(secs, text)
        encode(audio, sr, OUT / f"{cid}.ogg")
        manifest[cid] = {"text": text, "seed": seed, "seconds": round(secs, 2)}
        manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")
        if not ok:
            flagged.append(cid)
        print(f"[{n}/{len(todo)}] {cid}: {secs:.1f}s (expected ~{expected_s(text):.1f}s) seed {seed}"
              + ("" if ok else "  <-- check length"), flush=True)

    if flagged:
        print("check these by ear:", ", ".join(flagged))


if __name__ == "__main__":
    main()
