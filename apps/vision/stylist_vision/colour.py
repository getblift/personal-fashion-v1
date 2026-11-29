"""CIELAB conversion and the CIEDE2000 colour difference (ΔE00).

ΔE00 is the standard measure of how different two colours look: about 1 is the smallest difference
a trained eye notices side by side, 2 to 3 is noticeable to most people, above 5 is clearly a
different colour.
"""
from __future__ import annotations

import cv2 as cv
import numpy as np


def to_lab(bgr: np.ndarray) -> np.ndarray:
    """uint8 BGR pixels (any shape ending in 3) to float CIELAB (L 0-100, a and b around 0)."""
    flat = bgr.reshape(-1, 1, 3).astype(np.uint8)
    lab = cv.cvtColor(flat, cv.COLOR_BGR2LAB).reshape(-1, 3).astype(np.float64)
    lab[:, 0] *= 100.0 / 255.0
    lab[:, 1:] -= 128.0
    return lab.reshape(bgr.shape[:-1] + (3,))


def from_lab(lab: np.ndarray) -> np.ndarray:
    """Float CIELAB back to uint8 BGR (inverse of to_lab)."""
    shape = lab.shape
    x = lab.reshape(-1, 3).astype(np.float64).copy()
    x[:, 0] *= 255.0 / 100.0
    x[:, 1:] += 128.0
    x = np.clip(np.round(x), 0, 255).astype(np.uint8).reshape(-1, 1, 3)
    return cv.cvtColor(x, cv.COLOR_LAB2BGR).reshape(shape)


def delta_e00(lab1, lab2, kL: float = 1.0) -> float:
    """CIEDE2000 difference between two Lab colours (Sharma, Wu and Dalal 2005).

    kL > 1 weighs lightness less (kL=2 is the usual choice when shading varies, as on skin).
    """
    L1, a1, b1 = (float(v) for v in lab1)
    L2, a2, b2 = (float(v) for v in lab2)
    C1, C2 = np.hypot(a1, b1), np.hypot(a2, b2)
    Cm = (C1 + C2) / 2
    G = 0.5 * (1 - np.sqrt(Cm**7 / (Cm**7 + 25.0**7)))
    a1p, a2p = (1 + G) * a1, (1 + G) * a2
    C1p, C2p = np.hypot(a1p, b1), np.hypot(a2p, b2)
    h1p = np.degrees(np.arctan2(b1, a1p)) % 360
    h2p = np.degrees(np.arctan2(b2, a2p)) % 360
    dLp, dCp = L2 - L1, C2p - C1p
    if C1p * C2p == 0:
        dhp = 0.0
    elif abs(h2p - h1p) <= 180:
        dhp = h2p - h1p
    elif h2p - h1p > 180:
        dhp = h2p - h1p - 360
    else:
        dhp = h2p - h1p + 360
    dHp = 2 * np.sqrt(C1p * C2p) * np.sin(np.radians(dhp / 2))
    Lpm, Cpm = (L1 + L2) / 2, (C1p + C2p) / 2
    if C1p * C2p == 0:
        hpm = h1p + h2p
    elif abs(h1p - h2p) <= 180:
        hpm = (h1p + h2p) / 2
    elif h1p + h2p < 360:
        hpm = (h1p + h2p + 360) / 2
    else:
        hpm = (h1p + h2p - 360) / 2
    T = (1 - 0.17 * np.cos(np.radians(hpm - 30)) + 0.24 * np.cos(np.radians(2 * hpm))
         + 0.32 * np.cos(np.radians(3 * hpm + 6)) - 0.20 * np.cos(np.radians(4 * hpm - 63)))
    dtheta = 30 * np.exp(-(((hpm - 275) / 25) ** 2))
    Rc = 2 * np.sqrt(Cpm**7 / (Cpm**7 + 25.0**7))
    Sl = kL * (1 + 0.015 * (Lpm - 50) ** 2 / np.sqrt(20 + (Lpm - 50) ** 2))
    Sc = 1 + 0.045 * Cpm
    Sh = 1 + 0.015 * Cpm * T
    Rt = -np.sin(np.radians(2 * dtheta)) * Rc
    return float(np.sqrt((dLp / Sl) ** 2 + (dCp / Sc) ** 2 + (dHp / Sh) ** 2 + Rt * (dCp / Sc) * (dHp / Sh)))
