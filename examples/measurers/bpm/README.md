# BPM measurer

Gives each video its tempo in beats per minute, so Sift's filter can find
clips by BPM ("+ measurement", BPM between 118 and 128). Videos with no
steady beat (speech, ambient sound, silence) get none.

Uses librosa, in a Python environment of its own inside this folder, and
the ffmpeg inside Sift (nothing else to install).

## Setup

1. Copy this folder to `~/Library/Application Support/Sift Media/measurers/bpm`
   (Settings → Measurers → Open shows that folder).
2. In Terminal, in the copied folder:

       python3 -m venv .venv
       .venv/bin/pip install -r requirements.txt

3. Settings → Measurers: switch BPM on.

If the install fails on a very new Python (librosa's numba can lag behind),
make the environment with an older one instead, e.g.
`brew install python@3.12` and then `python3.12 -m venv .venv`.

## Trying it by hand

    echo /path/to/clip.mp4 | .venv/bin/python bpm.py

It uses an ffmpeg on the PATH when not run by Sift.

## Tuning

`MIN_PULSE` in bpm.py is how steady the beat must be to give a number:
higher gives fewer, surer tempos; lower lets looser rhythms through. After
changing it, Settings → Measurers → Measure again.
