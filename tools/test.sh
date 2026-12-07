#!/bin/sh
# Run all Can Buddy tests (no installs needed: Node and Python's built-in test runners).
set -e
cd "$(dirname "$0")/.."
echo "== app logic (Node) =="
TZ=America/Los_Angeles node --test tests/*.test.mjs
echo "== v1 importer (Python) =="
python3 -m unittest discover -s tests
