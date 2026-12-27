#!/usr/bin/env bash
# umwandeln.sh <video> <zielordner>: bereitet ein Video fuer glas-hintergrund vor. Das Original bleibt unveraendert.
set -euo pipefail; V="$1"; Z="$2"; mkdir -p "$Z"
fps=$(ffprobe -v error -select_streams v:0 -show_entries stream=avg_frame_rate -of csv=p=0 "$V" | head -1); fps=$(awk -F/ '{printf "%.5f", $1/($2?$2:1)}' <<<"$fps")
T=$(mktemp -d "$Z/.neu.XXXX"); trap 'rm -rf "$T"' EXIT
# Helligkeit oben, U und V nebeneinander darunter, alles als Graubild (siehe glas-hintergrund.c). Breite durch 16 teilbar, hoechstens 2560
W=$(ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0 "$V" | head -1 | awk -F, '{w=$1>2560?2560:$1; w=int(w/16)*16; h=int($2*w/$1/4+0.5)*4; print w":"h}')
F="[0:v:0]scale=$W:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p,extractplanes=y+u+v[y][u][v];[u][v]hstack[c];[y][c]vstack,setparams=range=full,scale=in_range=full:out_range=full,format=yuv420p,setparams=range=tv[o]"
ffmpeg -nostdin -y -v error -i "$V" -an -filter_complex "$F" -map "[o]" -c:v h264_nvenc -preset p7 -tune hq -profile:v high -rc vbr -cq 20 -b:v 0 -bf 0 -refs 1 -dpb_size 1 -g 1000000 -no-scenecut 1 -color_range tv -colorspace bt709 -color_primaries bt709 -color_trc bt709 -f h264 "$T/video.h264" ||
ffmpeg -nostdin -y -v error -i "$V" -an -filter_complex "$F" -map "[o]" -c:v libx264 -preset slow -crf 18 -profile:v high -bf 0 -refs 1 -g 1000000 -keyint_min 1000000 -sc_threshold 0 -f h264 "$T/video.h264"
if ffprobe -v error -select_streams a:0 -show_entries stream=index -of csv=p=0 "$V" | grep -q .; then
  d=$(ffprobe -v error -select_streams v:0 -show_entries stream=duration -of csv=p=0 "$V" | head -1); ffmpeg -nostdin -y -v error -i "$V" -vn -af apad -t "${d/N\/A/600}" -ar 48000 -ac 2 -f s16le "$T/ton.pcm"; fi
# stille Tonspur weglassen
[[ -f "$T/ton.pcm" ]] && ! tr -d "\0" < "$T/ton.pcm" | head -c 1 | grep -qa . && rm -f "$T/ton.pcm"
ffmpeg -nostdin -y -v error -i "$V" -frames:v 1 -q:v 2 "$T/standbild.jpg"; echo "$fps" > "$T/fps"
rm -f "$Z/ton.pcm" || true; mv "$T"/* "$Z/"
