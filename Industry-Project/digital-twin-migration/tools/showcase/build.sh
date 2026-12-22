#!/usr/bin/env bash
# 逐镜合帧 → 片段 → 串联 → 叠角标。用法：bash tools/showcase/build.sh [--no-overlays]
set -euo pipefail
cd "$(dirname "$0")/../.."
WINPWD="$(pwd -W 2>/dev/null || pwd)"
SH=.box-agent-scratch/showcase
C=$SH/clips
mkdir -p "$C"
FF="ffmpeg -y -hide_banner -loglevel error"
ENC="-c:v libx264 -crf 16 -preset slow -pix_fmt yuv420p -r 30"

seq_clip() { # $1 frames dir, $2 shot name
  $FF -framerate 30 -i "$1/f%04d.png" $ENC -movflags +faststart "$C/$2.mp4"
  echo "clip $2 $(ffprobe -v error -show_entries format=duration -of csv=p=0 "$C/$2.mp4")s"
}

# 1) 直接帧序列
seq_clip "$SH/frames/s01" s01
seq_clip "$SH/frames/s02" s02
seq_clip "$SH/frames/s04" s04
seq_clip "$SH/frames/s05" s05
seq_clip "$SH/frames/s06" s06
seq_clip "$SH/frames/s07" s07
seq_clip "$SH/frames/s11" s11

# 2) S08 四段（各 75 帧）串成 10 s
$FF -framerate 30 -i "$SH/frames/s08a/f%04d.png" -framerate 30 -i "$SH/frames/s08b/f%04d.png" \
    -framerate 30 -i "$SH/frames/s08c/f%04d.png" -framerate 30 -i "$SH/frames/s08d/f%04d.png" \
    -filter_complex "[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0[out]" -map "[out]" $ENC -movflags +faststart "$C/s08.mp4"
echo "clip s08 $(ffprobe -v error -show_entries format=duration -of csv=p=0 "$C/s08.mp4")s"

# 3) S03 单帧推近 6 s
$FF -loop 1 -i "$SH/frames/s03/f0001.png" \
    -vf "zoompan=z='min(1.02+0.0009*on,1.18)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=180:s=1920x1080:fps=30" \
    -t 6 $ENC -movflags +faststart "$C/s03.mp4"
echo "clip s03 $(ffprobe -v error -show_entries format=duration -of csv=p=0 "$C/s03.mp4")s"

# 4) S09 四视图各 1.5 s + 四宫格 2 s
for v in overview walk control datawall; do
  $FF -loop 1 -i "$SH/frames/s09/$v.png" \
      -vf "zoompan=z='min(1.01+0.0012*on,1.10)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=45:s=1920x1080:fps=30" \
      -t 1.5 $ENC "$C/s09_$v.mp4"
done
$FF -i "$SH/frames/s09/overview.png" -i "$SH/frames/s09/walk.png" -i "$SH/frames/s09/control.png" -i "$SH/frames/s09/datawall.png" \
    -filter_complex "[0]scale=960:540[a];[1]scale=960:540[b];[2]scale=960:540[c];[3]scale=960:540[d];[a][b][c][d]xstack=inputs=4:layout=0_0|960_0|0_540|960_540[g]" \
    -map "[g]" -frames:v 1 "$SH/frames/s09/grid.png"
$FF -loop 1 -i "$SH/frames/s09/grid.png" \
    -vf "zoompan=z='min(1.01+0.0009*on,1.08)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=60:s=1920x1080:fps=30" \
    -t 2 $ENC "$C/s09_grid.mp4"
printf "file '%s'\n" "$WINPWD/$C/s09_overview.mp4" "$WINPWD/$C/s09_walk.mp4" "$WINPWD/$C/s09_control.mp4" "$WINPWD/$C/s09_datawall.mp4" "$WINPWD/$C/s09_grid.mp4" > "$SH/s09.txt"
$FF -f concat -safe 0 -i "$SH/s09.txt" -c copy -movflags +faststart "$C/s09.mp4"
echo "clip s09 $(ffprobe -v error -show_entries format=duration -of csv=p=0 "$C/s09.mp4")s"

# 5) S12 三帧并置 5 s
$FF -i "$SH/frames/s12/f0001.png" -i "$SH/frames/s12/f0002.png" -i "$SH/frames/s12/f0003.png" \
    -filter_complex "[0]scale=640:1080[a];[1]scale=640:1080[b];[2]scale=640:1080[c];[a][b][c]hstack=inputs=3[g]" \
    -map "[g]" -frames:v 1 "$SH/frames/s12/strip.png"
$FF -loop 1 -i "$SH/frames/s12/strip.png" \
    -vf "zoompan=z='min(1.01+0.0004*on,1.05)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=150:s=1920x1080:fps=30" \
    -t 5 $ENC "$C/s12.mp4"
echo "clip s12 $(ffprobe -v error -show_entries format=duration -of csv=p=0 "$C/s12.mp4")s"

# 6) S13 落版 5 s（淡入淡出）
$FF -loop 1 -i "$SH/frames/s13/f0001.png" -vf "fade=t=in:st=0:d=0.6,fade=t=out:st=4.4:d=0.6" -t 5 $ENC "$C/s13.mp4"
echo "clip s13 $(ffprobe -v error -show_entries format=duration -of csv=p=0 "$C/s13.mp4")s"

echo "片段就绪：$(ls "$C" | wc -l) 个"
