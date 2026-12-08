#!/bin/sh
# Builds dist/bpm.zip: this measurer frozen into one program (PyInstaller),
# with Python and librosa inside, for Settings → Measurers → Install… on a
# Mac with nothing installed. Apple Silicon only (built for this Mac's chip).
#
#   .venv/bin/pip install -r requirements.txt pyinstaller
#   ./build.sh
#
# The program runs on macOS as old as the Python it's built with allows:
# PY=/path/to/python ./build.sh to build with another one's venv.
set -e
cd "$(dirname "$0")"
PY=${PY:-.venv/bin/python}

rm -rf build dist
"$PY" -m PyInstaller --noconfirm --log-level WARN --onedir --name bpm \
    --distpath build/out --workpath build/work --specpath build \
    --collect-all librosa \
    bpm.py

# The measurer: measurer.json beside the program's folder.
mkdir -p dist/bpm
mv build/out/bpm dist/bpm/bin
cat > dist/bpm/measurer.json <<'JSON'
{
    "name": "BPM",
    "command": "./bin/bpm",
    "types": ["video"],
    "batch": true
}
JSON
cp README.md dist/bpm/README.md
ditto -c -k --keepParent dist/bpm dist/bpm.zip
echo "Built $(pwd)/dist/bpm.zip ($(du -sh dist/bpm.zip | cut -f1) zipped, $(du -sh dist/bpm | cut -f1) unpacked)"
