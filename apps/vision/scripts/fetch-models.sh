#!/usr/bin/env bash
# Downloads the four ONNX models from OpenCV Zoo and checks them against pinned SHA-256 digests.
# Licences: YuNet MIT; SFace, MediaPipe person detector and pose Apache-2.0 (see vendor/).
#   apps/vision/scripts/fetch-models.sh [target folder, default apps/vision/models]
set -euo pipefail
DIR=${1:-$(cd "$(dirname "$0")/.." && pwd)/models}
mkdir -p "$DIR"
BASE=https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models
while read -r sha path; do
  file="$DIR/$(basename "$path")"
  if [ ! -f "$file" ] || ! echo "$sha  $file" | sha256sum -c --quiet - 2>/dev/null; then
    curl -sSfL -o "$file" "$BASE/$path"
  fi
  echo "$sha  $file" | sha256sum -c --quiet -
done <<'EOF'
8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4 face_detection_yunet/face_detection_yunet_2023mar.onnx
0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79 face_recognition_sface/face_recognition_sface_2021dec.onnx
47fd5599d6fa17608f03e0eb0ae230baa6e597d7e8a2c8199fe00abea55a701f person_detection_mediapipe/person_detection_mediapipe_2023mar.onnx
9d89c599319a18fb7d2e28451a883476164543182bafca5f09eb2cf767ed2f3f pose_estimation_mediapipe/pose_estimation_mediapipe_2023mar.onnx
EOF
echo "models ready in $DIR"
