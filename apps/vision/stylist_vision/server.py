"""HTTP wrapper for the measuring functions, run as a sidecar next to the API (localhost only).

  GET  /health
  POST /analyze  {"image": b64, "min_face_px"?: int}           -> photo problems and measurements
  POST /prepare  {"person": b64, "garments": [b64]}             -> lossless crops for the render
  POST /compare  {"person": b64, "render": b64}                 -> {"report": {...}} (images unchanged)

Standard library only (no web framework), so the container stays small. Images travel as base64
JPEG/PNG. Requests are limited to 40 MB.
"""
from __future__ import annotations

import base64
import json
import os
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from . import measure as M

MAX_BODY = 40 * 1024 * 1024


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode('ascii')


def _img(value) -> 'M.np.ndarray':
    if not isinstance(value, str) or not value:
        raise ValueError('expected a base64 image')
    return M.decode(base64.b64decode(value, validate=False))


def handle_analyze(models: M.Models, body: dict) -> dict:
    img = _img(body.get('image'))
    a = M.analyze(models, img)
    f = a.face
    return {
        'problems': M.photo_problems(a, int(body.get('min_face_px', 48))),
        'size': list(a.size),
        'people': a.people,
        'faces': len(a.faces),
        'face': {'box': [round(v, 1) for v in f.box], 'score': round(f.score, 3),
                 'embedding': [round(v, 6) for v in f.embedding]} if f is not None and f.embedding is not None else None,
        'body': {k: round(v, 4) for k, v in (M.body_metrics(a) or {}).items()} or None,
        'facts': M.person_facts(img, a),
    }


def _cap(img, side: int):
    """Shrinks only images larger than the render accepts (long side > side); never enlarges."""
    h, w = img.shape[:2]
    if max(h, w) <= side:
        return img
    k = side / max(h, w)
    return M.cv.resize(img, (round(w * k), round(h * k)), interpolation=M.cv.INTER_AREA)


def handle_prepare(models: M.Models, body: dict) -> dict:
    """Crops away empty space. The full-resolution person crop is kept to measure renders against; the
    render gets copies capped at render_side (the same cap the app used before), so no item loses
    detail compared with today."""
    side = int(body.get('render_side', 1024))
    person = _img(body.get('person'))
    cropped = M.crop_person(models, person)
    garments = [M.trim_garment(_img(g)) for g in body.get('garments', [])]
    render_garments = [_cap(g, side) for g in garments]
    px = lambda i: int(i.shape[0] * i.shape[1])  # noqa: E731
    return {
        'person': _b64(M.encode(cropped, 95)),
        'person_render': _b64(M.encode(_cap(cropped, side), 95)),
        'garments': [_b64(M.encode(g, 95)) for g in render_garments],
        'pixels': {'person': [px(person), px(cropped)], 'garments': [px(_img(g)) for g in body.get('garments', [])],
                   'garments_after': [px(g) for g in render_garments]},
    }


def handle_compare(models: M.Models, body: dict) -> dict:
    return {'report': M.compare(models, _img(body.get('person')), _img(body.get('render')))}


ROUTES = {'/analyze': handle_analyze, '/prepare': handle_prepare, '/compare': handle_compare}


def make_handler(models: M.Models):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'

        def _send(self, code: int, payload: dict) -> None:
            data = json.dumps(payload, default=float).encode()
            self.send_response(code)
            self.send_header('content-type', 'application/json')
            self.send_header('content-length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):  # noqa: N802
            self._send(200, {'ok': True}) if self.path == '/health' else self._send(404, {'error': 'not found'})

        def do_POST(self):  # noqa: N802
            route = ROUTES.get(self.path)
            if route is None:
                return self._send(404, {'error': 'not found'})
            length = int(self.headers.get('content-length') or 0)
            if length <= 0 or length > MAX_BODY:
                return self._send(413, {'error': 'body missing or too large'})
            started = time.time()
            try:
                result = route(models, json.loads(self.rfile.read(length)))
            except ValueError as err:
                return self._send(400, {'error': str(err)[:200]})
            except Exception as err:  # never leak image data; log the type and message only
                print(json.dumps({'level': 'error', 'route': self.path, 'err': repr(err)[:300]}), file=sys.stderr)
                return self._send(500, {'error': 'measurement failed'})
            result['ms'] = int((time.time() - started) * 1000)
            self._send(200, result)

        def log_message(self, fmt, *args):  # quiet access log: route and status only
            print(json.dumps({'route': self.path, 'status': args[1] if len(args) > 1 else None}), file=sys.stderr)

    return Handler


def main() -> None:
    folder = os.environ.get('VISION_MODELS', os.path.join(os.path.dirname(__file__), '..', 'models'))
    port = int(os.environ.get('VISION_PORT', '8090'))
    host = os.environ.get('VISION_HOST', '127.0.0.1')
    models = M.Models(folder)
    server = ThreadingHTTPServer((host, port), make_handler(models))
    print(json.dumps({'msg': 'vision ready', 'host': host, 'port': port}), file=sys.stderr)
    server.serve_forever()


if __name__ == '__main__':
    main()
