#!/bin/zsh -l
# Finder starts Terminal outside the checkout. Keep the Mac awake only while publishing.
set -eu
cd "${0:A:h:h}"
exec /usr/bin/caffeinate -i python3 -B tools/publish.py --interactive "$@"
