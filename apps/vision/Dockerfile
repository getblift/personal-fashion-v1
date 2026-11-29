# Identity-check measuring service: a sidecar in the API container app, reachable on localhost:8090.
# Build from the repository root:  docker build -f apps/vision/Dockerfile -t stylist-vision .
# Base image: our registry copy in CI (base/python:3.13-slim), Docker Hub elsewhere.
ARG BASE_IMAGE=python:3.13-slim
FROM ${BASE_IMAGE}
ARG GIT_SHA=dev
ENV GIT_SHA=$GIT_SHA PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    VISION_HOST=127.0.0.1 VISION_PORT=8090 VISION_MODELS=/app/models
WORKDIR /app
RUN pip install --no-cache-dir opencv-python-headless==5.0.0.93 numpy==2.5.3 \
 && apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY apps/vision/scripts/fetch-models.sh ./scripts/fetch-models.sh
RUN bash scripts/fetch-models.sh /app/models
COPY apps/vision/stylist_vision ./stylist_vision
COPY apps/vision/vendor ./vendor
RUN useradd -r -u 10001 vision
USER vision
EXPOSE 8090
CMD ["python", "-m", "stylist_vision.server"]
