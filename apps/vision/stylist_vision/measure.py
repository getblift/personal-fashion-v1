"""Measures a person in a photo and how a try-on render differs from them.

The rule this module serves: a try-on result must never show the user features that are not theirs.
It never edits a render (edits looked worse than the render itself). It measures what must not
change (face, skin tone, height and width relative to the head, joints, hair) so the API can tell
FLUX precisely what to fix, and refuse what it can't get right.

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

from .colour import delta_e00, to_lab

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


# ---------- facts about the person, for choosing clothes ----------

# Individual Typology Angle bands (Chardon et al. 1991; used in dermatology and cosmetics to grade
# constitutive skin colour from L* and b*). Lighting shifts L*, so these are a measurement of this
# photo, not a medical classification.
ITA_BANDS = [(55, 'very light'), (41, 'light'), (28, 'intermediate'), (10, 'tan'), (-30, 'brown'), (-999, 'dark')]


def person_facts(img: np.ndarray, a: Analysis) -> dict | None:
    """Skin colour facts a stylist uses, measured: depth (ITA band) and hue, and how far to trust them.

    Skin is the median of both cheeks, white-balanced against the wall behind the person (skipped
    when the wall is itself strongly coloured). Only skin is measured: height and build come from
    the user, because a single photo has no scale and the outline at the waist includes the arms.
    ITA depends on exposure, so the band can shift with lighting; the order between people held
    on the 12-person test set (by eye).
    """
    f = a.face
    if f is None:
        return None
    lab = _cheek_lab(img, f).astype(float)
    wb = False
    if a.mask is not None:
        bg = a.mask == 0
        bg[int(a.size[1] * 0.6):] = False                       # wall, not floor
        if bg.sum() > 2000:
            b_lab = np.median(to_lab(img[bg]), axis=0)
            if np.hypot(b_lab[1], b_lab[2]) < 15:               # near-neutral wall: usable reference
                wb = True
                lab[1] -= b_lab[1]
                lab[2] -= b_lab[2]
    L, A, B = (float(v) for v in lab)
    ita = float(np.degrees(np.arctan2(L - 50, B)))
    return {'skin': {
        'L': round(L, 1), 'a': round(A, 1), 'b': round(B, 1), 'ita': round(ita, 1),
        'depth': next(name for lim, name in ITA_BANDS if ita > lim),
        'hue': round(float(np.degrees(np.arctan2(B, A))), 1),     # higher = more yellow, lower = more red
        'white_balanced': wb,
    }}


# ---------- compare a render with the person ----------

def head_units(a: Analysis) -> dict[str, float] | None:
    """Body sizes in head units: what a viewer compares when a body looks taller or broader.

    Height is mask top to soles over face height; widths are over face width (YuNet's face box is
    stable to about 1% between a photo and a good render). Joint widths come from the pose model
    (noisy by a few percent); outline widths from the person mask (pixel-exact, but clothing counts).
    """
    if a.landmarks is None or a.height_px is None or a.face is None:
        return None
    L, fw, fh = a.landmarks, float(a.face.box[2]), float(a.face.box[3])
    sh_y, hip_y = (L[L_SH, 1] + L[R_SH, 1]) / 2, (L[L_HIP, 1] + L[R_HIP, 1]) / 2
    return {
        'height': a.height_px / fh,
        'shoulders': _dist(L, L_SH, R_SH) / fw,
        'hips': _dist(L, L_HIP, R_HIP) / fw,
        'outline_chest': _silhouette_width(a, sh_y + (hip_y - sh_y) * 0.3) / fw,
        'outline_waist': _silhouette_width(a, sh_y + (hip_y - sh_y) * 0.7) / fw,
        'outline_hips': _silhouette_width(a, hip_y) / fw,
    }


def compare(m: Models, person_img: np.ndarray, render_img: np.ndarray) -> dict:
    """Measures how a render differs from the person's photo. Never changes either image.

    Every number is a direction FLUX can act on: proportions relative to the head (height, width),
    joint positions, skin tone per body area (lighter / darker / redder / yellower), face match.
    """
    a = analyze(m, person_img)
    b = analyze(m, render_img)
    rep: dict = {'measured': False, 'render_faces': len(b.faces)}
    if a.face is None or a.landmarks is None or a.height_px is None:
        rep['reason'] = 'face or body not found in the original'
        return rep
    if b.face is None or len(b.faces) != 1 or b.landmarks is None or b.height_px is None:
        rep['reason'] = 'the render does not show exactly one person with a visible face'
        return rep
    rep['measured'] = True
    rep['face_similarity'] = float(np.dot(a.face.embedding, b.face.embedding))

    # Sizes relative to the head, render against photo: +0.05 = 5% taller / broader for the same head.
    ua, ub = head_units(a), head_units(b)
    rep['head_units'] = {k: round(ub[k] / ua[k] - 1, 4) for k in ua if ua[k]} if ua and ub else None
    ma, mb = body_metrics(a), body_metrics(b)
    rep['body'] = {k: round(mb[k] / ma[k] - 1, 4) for k in ma if ma[k]} if ma and mb else None
    rep['pose_offset'] = _pose_offset(a, b)

    # Skin: same body area in both photos when visible in both, else the original's other skin.
    cheek_a = _cheek_lab(person_img, a.face)
    orig = {}
    for name, reg in skin_regions(a).items():
        s_ = skin_samples(person_img, a, reg, cheek_a)
        if len(s_) > 30:
            orig[name] = np.median(s_, axis=0)
    fallback = np.median(list(orig.values()), axis=0) if orig else cheek_a
    def face_area(img_: np.ndarray, f) -> np.ndarray:
        mask = np.zeros(img_.shape[:2], np.uint8)
        fx, fy, fw, fh = f.box
        cv.ellipse(mask, (int(fx + fw / 2), int(fy + fh / 2)), (int(fw * 0.4), int(fh * 0.45)), 0, 0, 360, 255, -1)
        return mask

    fs = skin_samples(person_img, a, face_area(person_img, a.face), cheek_a)
    if len(fs) > 30:
        orig['face'] = np.median(fs, axis=0)
    areas = dict(skin_regions(b))
    areas['face'] = face_area(render_img, b.face)
    skin = {}
    # Each photo's skin pixels are picked by closeness to its own cheek colour: picking the render's
    # by the original's cheek would keep only pixels near the old tone and hide a real shift.
    cheek_b = _cheek_lab(render_img, b.face)
    for name, reg in areas.items():
        ref = orig.get(name, fallback)
        s_ = skin_samples(render_img, b, reg, cheek_b)
        if len(s_) <= 30:
            continue
        res = np.median(s_, axis=0)
        d = res - ref
        skin[name] = {'de': round(delta_e00(ref, res, kL=2.0), 2), 'dL': round(float(d[0]), 1),
                      'da': round(float(d[1]), 1), 'db': round(float(d[2]), 1), 'same_area': name in orig}
    rep['skin'] = skin
    rep['skin_max_de'] = max((v['de'] for v in skin.values()), default=None)
    ha, hb = hair_lab(person_img, a), hair_lab(render_img, b)
    rep['hair_de'] = round(delta_e00(ha, hb, kL=2.0), 2) if ha is not None and hb is not None else None
    return rep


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
