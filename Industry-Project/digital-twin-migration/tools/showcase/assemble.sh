#!/usr/bin/env bash
# 13 镜串联 → 叠角标 → 出 90 s 画面版。用法：bash tools/showcase/assemble.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
WINPWD="$(pwd -W 2>/dev/null || pwd)"
SH=.box-agent-scratch/showcase
C=$SH/clips
FF="ffmpeg -y -hide_banner -loglevel error"
OUT=$SH/digital-twin-showcase-90s-picture.mp4

ORDER="s01 s02 s03 s04 s05 s06 s07 s08 s09 s10 s11 s12 s13"
LIST=$SH/masters.txt
: > "$LIST"
total=0
for s in $ORDER; do
  if [ ! -f "$C/$s.mp4" ]; then echo "缺片段：$s" >&2; exit 1; fi
  d=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$C/$s.mp4")
  total=$(python -c "print(f'{float('$total')+float('$d'):.3f}')" 2>/dev/null || node -e "console.log((Number('$total')+Number('$d')).toFixed(3))")
  echo "file '$WINPWD/$C/$s.mp4'" >> "$LIST"
  echo "  $s  $d s"
done
echo "片段合计 $total s"

$FF -f concat -safe 0 -i "$LIST" -c copy -movflags +faststart "$SH/master-silent.mp4"
$FF -i "$SH/master-silent.mp4" \
    -vf "subtitles=$SH/overlays.ass:fontsdir='C\:/Windows/Fonts'" \
    -c:v libx264 -crf 17 -preset slow -pix_fmt yuv420p -r 30 -movflags +faststart "$OUT"

ffprobe -v error -show_entries stream=codec_name,width,height,r_frame_rate,nb_frames:format=duration,size,bit_rate -of default=noprint_wrappers=1 "$OUT"
echo "完成：$OUT"
