#!/bin/bash
# cap.sh <out.png>: capture IDE window 26330 once two consecutive captures 2.5 s apart are identical
out=$1; t=$(mktemp -d); prev=""
for i in $(seq 1 12); do sleep 2.5; screencapture -x -o -l 26330 $t/c.png; h=$(md5 -q $t/c.png)
  if [ "$h" = "$prev" ]; then cp $t/c.png "$out"; rm -rf $t; echo "stable after $i: $out"; exit 0; fi; prev=$h; done
cp $t/c.png "$out"; rm -rf $t; echo "UNSTABLE: $out"; exit 1
