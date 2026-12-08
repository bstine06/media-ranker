"""BPM measurer for Sift (batch mode).

Sift starts this once and writes one file path per line; for each it prints
one line back: the tempo in beats per minute, or "none" when there's no
steady beat to go by (speech, ambient sound, silence, no sound track).
Anything else it has to say goes to stderr.

The audio is read with SIFT_FFMPEG (the ffmpeg inside Sift), or an ffmpeg
on the PATH when run by hand for testing:

    echo /path/to/clip.mp4 | .venv/bin/python bpm.py
"""

import os
import shutil
import subprocess
import sys

import numpy as np
import librosa

SR = 22050
# At least this much sound to find a beat in (seconds).
MIN_SECONDS = 3.0
# Quieter than this throughout: silence (RMS of samples in -1..1).
SILENT_RMS = 1e-3
# How regular the beat must be: the onset strength's autocorrelation at
# the beat's period, relative to its peak at zero (its average taken out
# first, or anything steady looks regular). A metronome is near 1; speech
# and noise sit far lower.
MIN_PULSE = 0.3


def ffmpeg() -> str:
    path = os.environ.get("SIFT_FFMPEG") or shutil.which("ffmpeg")
    if not path:
        sys.exit("No ffmpeg: run this from Sift, or put one on the PATH")
    return path


def load_audio(ff: str, path: str):
    """The file's sound as mono samples at SR; None if it has none."""
    cmd = [ff, "-v", "error", "-i", path, "-vn", "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"]
    r = subprocess.run(cmd, capture_output=True)
    if r.returncode != 0 or not r.stdout:
        return None
    return np.frombuffer(r.stdout, dtype=np.float32)


def pulse(onset_env, bpm: float) -> float:
    """How strongly the onsets repeat at this tempo (0..1)."""
    ac = librosa.autocorrelate(onset_env - onset_env.mean())
    if ac[0] <= 0:
        return 0.0
    hop_seconds = 512 / SR
    lag = int(round(60.0 / bpm / hop_seconds))
    if lag <= 0 or lag >= len(ac):
        return 0.0
    # The best within a frame of the beat's period (it rarely falls exactly on one).
    near = ac[max(lag - 1, 1) : lag + 2]
    return float(near.max() / ac[0])


def measure(y):
    if y is None or len(y) < SR * MIN_SECONDS:
        return None
    if float(np.sqrt(np.mean(y**2))) < SILENT_RMS:
        return None
    onset_env = librosa.onset.onset_strength(y=y, sr=SR)
    tempo, beats = librosa.beat.beat_track(onset_envelope=onset_env, sr=SR)
    bpm = float(np.atleast_1d(tempo)[0])
    if bpm <= 0 or len(beats) < 4 or pulse(onset_env, bpm) < MIN_PULSE:
        return None
    # librosa's tempo snaps to a coarse grid (117.5 for 120); the beats it
    # found, averaged, are much closer.
    intervals = np.diff(librosa.frames_to_time(beats, sr=SR))
    return 60.0 / float(intervals.mean())


def main() -> None:
    ff = ffmpeg()
    for line in sys.stdin:
        path = line.rstrip("\n")
        try:
            bpm = measure(load_audio(ff, path))
        except Exception as e:  # one bad file is "none", not the end of the run
            print(f"{path}: {e}", file=sys.stderr)
            bpm = None
        print("none" if bpm is None else f"{bpm:.1f}", flush=True)


if __name__ == "__main__":
    main()
