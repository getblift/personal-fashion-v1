"""Measures a person in a photo and locks a try-on result to the original person.

The rule this module serves: a try-on result must never show the user features that are not theirs.
So it measures what must not change (face, skin tone, build, height in head-lengths, pose, hair) on
the original photo and on the result, pastes the original head back onto the result, corrects small
skin-tone drift, and reports every measurement so the API can refuse anything outside tolerance.

Models (all run on the CPU, all licensed for commercial use):
  YuNet face detector (MIT), SFace face embedding (Apache-2.0),
  MediaPipe person detector and pose landmarker via OpenCV Zoo (Apache-2.0).
"""
from __future__ import annotations

import os
import sys
import threading
from dataclasses import dataclass, field

import cv2 as cv
import numpy as np

from .colour import delta_e00, from_lab, to_lab

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'vendor'))
from mp_persondet import MPPersonDet  # noqa: E402
from mp_pose import MPPose  # noqa: E402

# MediaPipe pose landmark indices.
NOSE, L_SH, R_SH, L_EL, R_EL, L_WR, R_WR = 0, 11, 12, 13, 14, 15, 16
L_HIP, R_HIP, L_KNEE, R_KNEE, L_ANK, R_ANK, L_HEEL, R_HEEL, L_FOOT, R_FOOT = 23, 24, 25, 26, 27, 28, 29, 30, 31, 32
BODY_POINTS = [L_SH, R_SH, L_HIP, R_HIP, L_KNEE, R_KNEE, L_ANK, R_ANK]


class Models:
    """Loads the four ONNX models once. OpenCV DNN nets are not thread-safe, so calls are serialised."""

    def __init__(self, folder: str):
        p = lambda name: os.path.join(folder, name)  # noqa: E731
        self.face_det = cv.FaceDetectorYN.create(p('face_detection_yunet_2023mar.onnx'), '', (320, 320), 0.7, 0.3, 50)
        self.face_rec = cv.FaceRecognizerSF.create(p('face_recognition_sface_2021dec.onnx'), '')
        self.person_det = MPPersonDet(p('person_detection_mediapipe_2023mar.onnx'), nmsThreshold=0.3, scoreThreshold=0.5)
        self.pose = MPPose(p('pose_estimation_mediapipe_2023mar.onnx'), confThreshold=0.6)
        self.lock = threading.Lock()


@dataclass
class Face:
    box: np.ndarray         # x, y, w, h
    lm5: np.ndarray         # right eye, left eye, nose, right mouth corner, left mouth corner (5x2)
    score: float
    row: np.ndarray         # raw YuNet row, needed by SFace alignment
    embedding: np.ndarray | None = None


@dataclass
class Analysis:
    size: tuple[int, int]                     # width, height
    faces: list[Face] = field(default_factory=list)
    people: int = 0
    landmarks: np.ndarray | None = None       # 33x4: x, y, visibility, presence
    mask: np.ndarray | None = None            # uint8 person mask, 255 = person
    head_top: float | None = None
    feet_y: float | None = None

    @property
    def face(self) -> Face | None:
        return max(self.faces, key=lambda f: f.box[2] * f.box[3]) if self.faces else None

    @property
    def height_px(self) -> float | None:
        if self.head_top is None or self.feet_y is None:
            return None
        return float(self.feet_y - self.head_top)


def decode(data: bytes) -> np.ndarray:
    img = cv.imdecode(np.frombuffer(data, np.uint8), cv.IMREAD_COLOR)
    if img is None:
        raise ValueError('not an image')
    return img


def encode(img: np.ndarray, quality: int = 92) -> bytes:
    ok, buf = cv.imencode('.jpg', img, [cv.IMWRITE_JPEG_QUALITY, quality])
    if not ok:
        raise ValueError('could not encode image')
    return buf.tobytes()


def analyze(m: Models, img: np.ndarray, embed: bool = True) -> Analysis:
    h, w = img.shape[:2]
    a = Analysis(size=(w, h))
    with m.lock:
        m.face_det.setInputSize((w, h))
        _, rows = m.face_det.detect(img)
        for r in rows if rows is not None else []:
            f = Face(box=r[:4].astype(np.float64), lm5=r[4:14].reshape(5, 2).astype(np.float64), score=float(r[14]), row=r)
            a.faces.append(f)
        a.faces = [f for f in a.faces if f.score >= 0.8]
        if embed and a.face is not None:
            aligned = m.face_rec.alignCrop(img, a.face.row)
            emb = m.face_rec.feature(aligned).reshape(-1).astype(np.float64)
            a.face.embedding = emb / (np.linalg.norm(emb) + 1e-9)
        persons = m.person_det.infer(img)
        # The MediaPipe person detector anchors on the face and sometimes adds a spurious box (seen
        # on the feet, scored higher than the real one). So people are counted by faces, and the
        # detection used for the pose is the one nearest the main face.
        a.people = len(a.faces) if a.faces else int(len(persons) > 0)
        if len(persons):
            if a.face is not None:
                fc = a.face.box[:2] + a.face.box[2:] / 2
                centres = (persons[:, 0:2] + persons[:, 2:4]) / 2
                best = persons[np.argmin(np.linalg.norm(centres - fc, axis=1))]
            else:
                best = persons[np.argmax(persons[:, -1])]
            res = m.pose.infer(img, best)
            if res is not None:
                _, lms, _, mask, _, _ = res
                a.landmarks = np.c_[lms[:33, 0:2], lms[:33, 3:5]].astype(np.float64)
                a.mask = mask[:h, :w] if mask.shape[:2] != (h, w) else mask
    _body_extent(a)
    return a


def _body_extent(a: Analysis) -> None:
    """Top of the head (hair included, from the person mask above the face) and the soles of the feet."""
    if a.landmarks is None:
        return
    L = a.landmarks
    a.feet_y = float(max(L[L_HEEL, 1], L[R_HEEL, 1], L[L_FOOT, 1], L[R_FOOT, 1]))
    f = a.face
    if f is not None and a.mask is not None:
        x0, y0, fw, fh = f.box
        cols = a.mask[:, int(max(0, x0 + fw * 0.2)):int(min(a.size[0], x0 + fw * 0.8))]
        rows = np.where(cols.max(axis=1) > 0)[0] if cols.size else np.array([])
        above = rows[rows < y0 + fh * 0.5]
        a.head_top = float(above.min()) if above.size else float(y0 - 0.25 * fh)
    elif f is not None:
        a.head_top = float(f.box[1] - 0.25 * f.box[3])


def _dist(L, i, j) -> float:
    return float(np.hypot(*(L[i, :2] - L[j, :2])))


def body_metrics(a: Analysis) -> dict | None:
    """Clothing-independent proportions from joint positions, all relative to body height."""
    if a.landmarks is None or a.height_px is None or a.face is None or a.height_px <= 0:
        return None
    L, H = a.landmarks, a.height_px
    mid = lambda i, j: (L[i, :2] + L[j, :2]) / 2  # noqa: E731
    sh, hip, ank = mid(L_SH, R_SH), mid(L_HIP, R_HIP), mid(L_ANK, R_ANK)
    torso, leg = float(np.hypot(*(sh - hip))), float(np.hypot(*(hip - ank)))
    sh_w, hip_w = _dist(L, L_SH, R_SH), _dist(L, L_HIP, R_HIP)
    return {
        'height_heads': H / float(a.face.box[3]),
        'shoulder_width': sh_w / H,
        'hip_width': hip_w / H,
        'shoulder_hip': sh_w / max(hip_w, 1e-6),
        'torso_leg': torso / max(leg, 1e-6),
        'silhouette_waist': _silhouette_width(a, float((sh[1] + 2 * hip[1]) / 3)) / H,
    }


def _silhouette_width(a: Analysis, y: float) -> float:
    if a.mask is None:
        return 0.0
    row = a.mask[int(np.clip(y, 0, a.size[1] - 1))]
    xs = np.where(row > 0)[0]
    return float(xs.max() - xs.min()) if xs.size else 0.0


def photo_problems(a: Analysis, min_face_px: int = 48) -> list[str]:
    """Why a photo can't give a precise try-on. Empty list = usable."""
    out = []
    if a.people == 0 or a.landmarks is None:
        out.append('no_person')
    elif a.people > 1:
        out.append('more_than_one_person')
    if not a.faces:
        out.append('no_face')
    elif len(a.faces) > 1:
        out.append('more_than_one_face')
    elif a.face.box[2] < min_face_px:
        out.append('face_too_small')
    if a.landmarks is not None:
        L = a.landmarks
        feet = [L_ANK, R_ANK, L_HEEL, R_HEEL]
        if min(L[feet, 3]) < 0.5 or a.feet_y is None or a.feet_y >= a.size[1] - 2:
            out.append('feet_not_visible')
        if a.head_top is not None and a.head_top <= 2:
            out.append('head_cut_off')
        if min(L[[L_SH, R_SH, L_HIP, R_HIP], 2]) < 0.5:
            out.append('body_not_clearly_visible')
    return out


# ---------- skin and hair colour ----------

def _disc(shape, centre, radius) -> np.ndarray:
    m = np.zeros(shape[:2], np.uint8)
    cv.circle(m, (int(centre[0]), int(centre[1])), max(2, int(radius)), 255, -1)
    return m


def _cheek_lab(img: np.ndarray, f: Face) -> np.ndarray:
    re, le, _, rm, lm = f.lm5
    r = f.box[2] * 0.1
    m = _disc(img.shape, (re + rm) / 2, r) | _disc(img.shape, (le + lm) / 2, r)
    return np.median(to_lab(img[m > 0]), axis=0)


def skin_regions(a: Analysis) -> dict[str, np.ndarray]:
    """Masks for skin that the result may also show: neck and hands (forearms too, when bare)."""
    if a.face is None or a.landmarks is None:
        return {}
    shape = (a.size[1], a.size[0])
    fx, fy, fw, fh = a.face.box
    L = a.landmarks
    out = {}
    neck = np.zeros(shape, np.uint8)
    nx = float(L[NOSE, 0])
    sh_y = float(min(L[L_SH, 1], L[R_SH, 1]))
    y0, y1 = fy + fh * 1.05, min(fy + fh * 1.45, sh_y)
    if y1 > y0:
        cv.rectangle(neck, (int(nx - fw * 0.22), int(y0)), (int(nx + fw * 0.22), int(y1)), 255, -1)
        out['neck'] = neck
    hands = np.zeros(shape, np.uint8)
    for wr in (L_WR, R_WR):
        if L[wr, 2] > 0.5:
            cv.circle(hands, (int(L[wr, 0]), int(L[wr, 1] + fh * 0.25)), int(fw * 0.3), 255, -1)
    if hands.any():
        out['hands'] = hands
    arms = np.zeros(shape, np.uint8)
    for el, wr in ((L_EL, L_WR), (R_EL, R_WR)):
        if min(L[el, 2], L[wr, 2]) > 0.5:
            cv.line(arms, tuple(int(v) for v in L[el, :2]), tuple(int(v) for v in L[wr, :2]), 255, max(2, int(fw * 0.18)))
    if arms.any():
        out['forearms'] = arms
    if a.mask is not None:
        out = {k: v & a.mask for k, v in out.items()}
    return out


def skin_samples(img: np.ndarray, a: Analysis, region: np.ndarray, cheek: np.ndarray, tol: float = 22.0) -> np.ndarray:
    """Lab pixels in a region that look like this person's skin (cloth and shadow excluded)."""
    px = to_lab(img[region > 0])
    if px.size == 0:
        return px
    d = np.linalg.norm(px - cheek, axis=1)
    return px[d < tol]


def hair_lab(img: np.ndarray, a: Analysis) -> np.ndarray | None:
    if a.face is None or a.head_top is None:
        return None
    fx, fy, fw, fh = a.face.box
    y0, y1 = int(max(0, a.head_top)), int(max(0, fy + fh * 0.05))
    if y1 - y0 < 3:
        return None
    patch = img[y0:y1, int(max(0, fx + fw * 0.2)):int(fx + fw * 0.8)]
    if a.mask is not None:
        mpatch = a.mask[y0:y1, int(max(0, fx + fw * 0.2)):int(fx + fw * 0.8)]
        patch = patch[mpatch > 0]
    else:
        patch = patch.reshape(-1, 3)
    return np.median(to_lab(patch), axis=0) if len(patch) > 20 else None


# ---------- lock the result to the person ----------

def _head_mask(a: Analysis) -> np.ndarray:
    """Head and hair of the original, down to the chin, feathered."""
    fx, fy, fw, fh = a.face.box
    shape = (a.size[1], a.size[0])
    m = np.zeros(shape, np.uint8)
    top = a.head_top if a.head_top is not None else fy - 0.3 * fh
    cy = (top + fy + fh * 1.02) / 2
    cv.ellipse(m, (int(fx + fw / 2), int(cy)), (int(fw * 0.72), int((fy + fh * 1.02 - top) / 2 + fh * 0.05)), 0, 0, 360, 255, -1)
    if a.mask is not None:
        m &= cv.dilate(a.mask, np.ones((5, 5), np.uint8))
    return m


REG_POINTS = [L_SH, R_SH, L_HIP, R_HIP, L_KNEE, R_KNEE, L_ANK, R_ANK, L_HEEL, R_HEEL]


def _anchor_points(a: Analysis, idx: list[int]) -> np.ndarray:
    """Joint positions plus the top of the head and the soles, which fix height."""
    L = a.landmarks
    pts = [L[i, :2] for i in idx]
    pts.append(np.array([L[NOSE, 0], a.head_top]))
    pts.append(np.array([(L[L_ANK, 0] + L[R_ANK, 0]) / 2, a.feet_y]))
    return np.array(pts, np.float64)


def fit_body(a: Analysis, b: Analysis) -> dict | None:
    """Scale x, scale y and shift that carry the rendered body (b) onto the original body (a).

    Axis-aligned on purpose (no rotation or shear): people stand upright in both photos, and a
    separate x and y scale is what undoes the usual render drift (taller, slimmer, bigger).
    Robust: refits once without points whose error is far above the median (joints hidden by loose
    clothes are the usual outliers).
    """
    if a.landmarks is None or b.landmarks is None or a.head_top is None or b.head_top is None:
        return None
    idx = [i for i in REG_POINTS if min(a.landmarks[i, 2], b.landmarks[i, 2]) > 0.5]
    if len(idx) < 6:
        return None
    pa, pb = _anchor_points(a, idx), _anchor_points(b, idx)
    keep = np.ones(len(pa), bool)
    for _ in range(2):
        sx, tx = np.polyfit(pb[keep, 0], pa[keep, 0], 1)
        sy, ty = np.polyfit(pb[keep, 1], pa[keep, 1], 1)
        err = np.hypot(sx * pb[:, 0] + tx - pa[:, 0], sy * pb[:, 1] + ty - pa[:, 1])
        keep = err <= max(3 * np.median(err), 2.0)
        keep[-2:] = True  # head top and soles always count: they define height
    return {'sx': float(sx), 'sy': float(sy), 'tx': float(tx), 'ty': float(ty),
            'residual': float(np.mean(err[keep]) / a.height_px), 'points_used': int(keep.sum())}


def lock(m: Models, person_img: np.ndarray, result_img: np.ndarray, correct_max_de: float = 12.0) -> tuple[np.ndarray, dict]:
    """Locks a render to the person: their frame, height, proportions and head, then measures the rest.

    1. Fit the rendered body onto the original body (x/y scale and shift) and warp the render into
       the original's frame: height, head-to-body ratio and framing become the person's own.
    2. Paste the original head (face and hair) back in place.
    3. Correct small skin-tone drift on the visible body skin.
    4. Measure what is left: joint offsets, proportions, skin, head placement, and how large the
       correction had to be. The API refuses anything outside tolerance.
    """
    rh, rw = result_img.shape[:2]
    if person_img.shape[0] > rh * 1.1:  # work at the render's scale: a 4K face over a 1K body looks pasted
        k = rh / person_img.shape[0]
        person_img = cv.resize(person_img, (round(person_img.shape[1] * k), rh), interpolation=cv.INTER_AREA)
    ph, pw = person_img.shape[:2]
    a = analyze(m, person_img)
    b = analyze(m, result_img)
    report: dict = {'locked': False, 'result_faces': len(b.faces), 'result_people': b.people}
    if a.face is None or a.landmarks is None or a.height_px is None:
        report['reason'] = 'face or body not found in the original'
        return result_img, report
    if b.face is None or len(b.faces) != 1 or b.landmarks is None or b.people != 1:
        report['reason'] = 'the result does not show exactly one person with one face'
        return result_img, report
    if b.face.embedding is not None:
        report['raw_face_similarity'] = float(np.dot(a.face.embedding, b.face.embedding))

    fit = fit_body(a, b)
    if fit is None:
        report['reason'] = 'body not clearly visible in the result'
        return result_img, report
    report['body_fit'] = {k: round(v, 4) for k, v in fit.items()}
    report['correction'] = round(max(abs(fit['sx'] - 1), abs(fit['sy'] - 1)), 4)
    report['aspect_change'] = round(fit['sx'] / fit['sy'] - 1, 4)
    W = np.array([[fit['sx'], 0, fit['tx']], [0, fit['sy'], fit['ty']]], np.float64)
    warped = cv.warpAffine(result_img, W, (pw, ph), flags=cv.INTER_CUBIC, borderMode=cv.BORDER_REPLICATE)
    covered = cv.warpAffine(np.full((rh, rw), 255, np.uint8), W, (pw, ph), flags=cv.INTER_NEAREST)
    person_area = a.mask if a.mask is not None else np.full((ph, pw), 255, np.uint8)
    report['coverage'] = round(float((covered[person_area > 0] > 0).mean()), 4)

    # Head: where the render's head landed after the fit, relative to the original head.
    b2 = analyze(m, warped, embed=False)
    if b2.face is not None:
        report['head_offset'] = round(float(np.hypot(*(b2.face.box[:2] + b2.face.box[2:] / 2 - a.face.box[:2] - a.face.box[2:] / 2)) / a.face.box[2]), 4)
        report['head_scale_ratio'] = round(float(b2.face.box[2] / a.face.box[2]), 4)
    mask = _head_mask(a)
    if b2.face is not None and b2.head_top is not None:
        # The render's own head may be larger or offset after the fit; anything of it left outside
        # the pasted head shows as a ghost (seen: a second braid outline and doubled earrings).
        # Above the original chin the original photo shows only head and background, so the pasted
        # area grows to cover the render's head there too, without touching the new clothes below.
        fx, fy, fw, fh = a.face.box
        chin = int(fy + fh * 1.02)
        render_head = _head_mask(b2) if b2.mask is not None else np.zeros_like(mask)
        grow = max(3, int(fw * 0.12)) | 1
        render_head = cv.dilate(render_head, np.ones((grow, grow), np.uint8))
        render_head[chin:] = 0
        report['head_cover_px'] = int(((render_head > 0) & (mask == 0)).sum())
        mask = mask | render_head
    feather = max(3, int(a.face.box[2] * 0.12)) | 1
    alpha = cv.GaussianBlur(mask, (feather, feather), 0).astype(np.float32)[..., None] / 255.0
    out = (person_img.astype(np.float32) * alpha + warped.astype(np.float32) * (1 - alpha)).astype(np.uint8)
    report['locked'] = True
    b = b2 if b2.landmarks is not None else b
    if b.face is None:
        b.faces = [a.face]  # regions below need a face position; the pasted head is at a's place

    # Skin: each body region visible in the result is compared with the same region of the original
    # (or, if the original doesn't show it, with the original's other skin, then the face). Lightness
    # counts half (kL=2): shading moves lightness, skin tone lives in hue and chroma. Small drift is
    # corrected region by region; a correction that doesn't help is undone.
    cheek_a = _cheek_lab(person_img, a.face)
    regions_a, regions_b = skin_regions(a), skin_regions(b)
    orig = {}
    for name, reg in regions_a.items():
        s_ = skin_samples(person_img, a, reg, cheek_a)
        if len(s_) > 30:
            orig[name] = np.median(s_, axis=0)
    fallback = np.median(list(orig.values()), axis=0) if orig else cheek_a
    skin = {}
    for name, reg_b in regions_b.items():
        s_ = skin_samples(out, b, reg_b, cheek_a)
        if len(s_) <= 30:
            continue
        ref = orig.get(name, fallback)
        res = np.median(s_, axis=0)
        de = delta_e00(ref, res, kL=2.0)
        entry = {'de_before': de, 'de_after': de, 'fallback_reference': name not in orig, 'corrected': False}
        if 1.0 < de <= correct_max_de:
            region = cv.dilate(reg_b, np.ones((int(b.face.box[2] * 0.25) | 1,) * 2, np.uint8))
            if b.mask is not None:
                region &= b.mask
            lab = to_lab(out)
            sel = (region > 0) & (np.linalg.norm(lab - res, axis=-1) < 25) & (mask < 128)
            soft = cv.GaussianBlur(sel.astype(np.float32), (feather, feather), 0)[..., None]
            candidate = from_lab(lab + (ref - res) * soft)
            s2 = skin_samples(candidate, b, reg_b, cheek_a)
            de2 = delta_e00(ref, np.median(s2, axis=0), kL=2.0) if len(s2) > 30 else de
            if de2 < de:
                out = candidate
                entry.update(de_after=de2, corrected=True)
        skin[name] = entry
    report['skin_correction_applied'] = any(v['corrected'] for v in skin.values())
    report['skin'] = {k: {'de_before': round(v['de_before'], 2), 'de_after': round(v['de_after'], 2),
                          'fallback_reference': v['fallback_reference'], 'corrected': v['corrected']} for k, v in skin.items()}
    report['skin_max_de'] = max((v['de_after'] for v in skin.values()), default=None)

    # Everything else is measured on the final image.
    c = analyze(m, out)
    report['final_faces'] = len(c.faces)
    report['face_similarity'] = float(np.dot(a.face.embedding, c.face.embedding)) if c.face is not None and c.face.embedding is not None else None
    ma, mc = body_metrics(a), body_metrics(c)
    if ma and mc:
        report['body'] = {k: {'original': round(ma[k], 4), 'result': round(mc[k], 4),
                              'rel_diff': round(mc[k] / ma[k] - 1, 4) if ma[k] else None} for k in ma}
    report['pose_offset'] = _pose_offset(a, c)
    ha, hc = hair_lab(person_img, a), hair_lab(out, c)
    report['hair_de'] = round(delta_e00(ha, hc), 2) if ha is not None and hc is not None else None
    return out, report


def _pose_offset(a: Analysis, c: Analysis) -> float | None:
    """Mean distance between matching joints after aligning the two bodies, as a share of body height."""
    if a.landmarks is None or c.landmarks is None or not a.height_px:
        return None
    vis = [i for i in BODY_POINTS if min(a.landmarks[i, 2], c.landmarks[i, 2]) > 0.5]
    if len(vis) < 4:
        return None
    src, dst = c.landmarks[vis, :2], a.landmarks[vis, :2]
    M, _ = cv.estimateAffinePartial2D(src, dst, method=cv.LMEDS)
    if M is None:
        return None
    moved = src @ M[:, :2].T + M[:, 2]
    return round(float(np.mean(np.linalg.norm(moved - dst, axis=1)) / a.height_px), 4)


# ---------- lossless reference preparation ----------

def trim_garment(img: np.ndarray, margin: float = 0.03, diff: int = 18) -> np.ndarray:
    """Crops away a plain border around a product photo. Never resizes: the item keeps every pixel."""
    h, w = img.shape[:2]
    corners = np.array([img[0, 0], img[0, w - 1], img[h - 1, 0], img[h - 1, w - 1]], np.int32)
    bg = np.median(corners, axis=0)
    if np.ptp(corners, axis=0).max() > 40:   # corners disagree: not a plain background, leave it alone
        return img
    fg = (np.abs(img.astype(np.int32) - bg).max(axis=2) > diff).astype(np.uint8)
    fg = cv.morphologyEx(fg, cv.MORPH_OPEN, np.ones((3, 3), np.uint8))
    ys, xs = np.where(fg > 0)
    if xs.size < 0.01 * w * h:
        return img
    x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
    mx, my = int((x1 - x0) * margin), int((y1 - y0) * margin)
    x0, y0 = max(0, x0 - mx), max(0, y0 - my)
    x1, y1 = min(w, x1 + mx + 1), min(h, y1 + my + 1)
    if (x1 - x0) * (y1 - y0) > 0.97 * w * h:
        return img
    return img[y0:y1, x0:x1]


def crop_person(m: Models, img: np.ndarray, aspect: float = 3 / 4, margin: float = 0.06) -> np.ndarray:
    """Crops to the person plus a margin, widened to the render's aspect ratio. Never resizes."""
    a = analyze(m, img, embed=False)
    if a.mask is None or a.height_px is None:
        return img
    ys, xs = np.where(a.mask > 0)
    if xs.size == 0:
        return img
    h, w = img.shape[:2]
    x0, x1 = xs.min(), xs.max()
    y0, y1 = min(ys.min(), a.head_top or ys.min()), max(ys.max(), a.feet_y or ys.max())
    ph = (y1 - y0) * (1 + 2 * margin)
    pw = max((x1 - x0) * (1 + 2 * margin), ph * aspect)
    ph = max(ph, pw / aspect)
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    X0, Y0 = int(max(0, cx - pw / 2)), int(max(0, cy - ph / 2))
    X1, Y1 = int(min(w, X0 + pw)), int(min(h, Y0 + ph))
    return img[Y0:Y1, X0:X1]
