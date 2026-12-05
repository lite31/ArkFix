#!/bin/sh
# Renders the CLI frames: each line of cli-frames.txt names a PNG, the recording it shows, and
# UNTIL seconds ("-" for the whole run). render.mjs writes the terminal as HTML, and agent-browser
# screenshots it at a 1440 x 900 viewport at 2x, so every frame is 2880 x 1800.
#   sh render-cli-frames.sh <records dir> <frames list> <out dir> <agent-browser session>
R=$1; LIST=$2; O=$3; S=$4; H=$(mktemp -d)/frame.html; D=$(dirname "$0")
agent-browser --session "$S" set viewport 1440 900 2 > /dev/null
while read -r png rec until; do
	if [ "$until" = - ]; then node "$D/render.mjs" "$R/$rec.log" "$R/$rec.json" "$H"
	else UNTIL=$until node "$D/render.mjs" "$R/$rec.log" "$R/$rec.json" "$H"; fi
	agent-browser --session "$S" open "file://$H" > /dev/null
	agent-browser --session "$S" screenshot "$O/$png" > /dev/null
done < "$LIST"
