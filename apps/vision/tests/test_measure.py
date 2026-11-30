"""Tests for the measuring service. The fixture is a synthetic person (generated, not a real photo).

Run: python3 -m unittest discover -s apps/vision/tests   (needs scripts/fetch-models.sh first)
"""
import base64
import json
import os
import sys
import threading
import unittest
import urllib.request

import cv2 as cv
import numpy as np

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, '..'))
from stylist_vision import measure as M  # noqa: E402
from stylist_vision.colour import delta_e00, from_lab, to_lab  # noqa: E402
from stylist_vision.server import make_handler  # noqa: E402

MODELS = os.path.join(HERE, '..', 'models')
PERSON = cv.imread(os.path.join(HERE, 'fixtures', 'person.jpg'))


def models_present() -> bool:
    return os.path.exists(os.path.join(MODELS, 'face_recognition_sface_2021dec.onnx'))


class ColourTests(unittest.TestCase):
    def test_ciede2000_reference_pairs(self):
        # Published test data, Sharma, Wu and Dalal (2005), pairs 1 and 7.
        self.assertAlmostEqual(delta_e00((50, 2.6772, -79.7751), (50, 0, -82.7485)), 2.0425, places=3)
        self.assertAlmostEqual(delta_e00((50, 0, 0), (50, -1, 2)), 2.3669, places=3)
        self.assertEqual(delta_e00((40, 10, 10), (40, 10, 10)), 0.0)

    def test_lab_round_trip(self):
        px = np.array([[[30, 60, 120], [200, 180, 160]]], np.uint8)
        self.assertLessEqual(int(np.abs(from_lab(to_lab(px)).astype(int) - px).max()), 2)


@unittest.skipUnless(models_present(), 'models not downloaded')
class MeasureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m = M.Models(MODELS)

    def test_analyze_finds_one_person_full_length(self):
        a = M.analyze(self.m, PERSON)
        self.assertEqual(len(a.faces), 1)
        self.assertEqual(a.people, 1)
        self.assertEqual(M.photo_problems(a), [])
        body = M.body_metrics(a)
        self.assertTrue(6.5 < body['height_heads'] < 10.5)

    def test_photo_problems_catch_cut_off_and_missing_person(self):
        top_half = PERSON[: PERSON.shape[0] // 2]
        self.assertIn('feet_not_visible', M.photo_problems(M.analyze(self.m, top_half)))
        blank = np.full_like(PERSON, 230)
        self.assertTrue({'no_person', 'no_face'} & set(M.photo_problems(M.analyze(self.m, blank))))

    def test_compare_identical_images_reports_no_change(self):
        r = M.compare(self.m, PERSON, PERSON.copy())
        self.assertTrue(r['measured'])
        self.assertGreater(r['face_similarity'], 0.99)
        self.assertLess(r['skin_max_de'], 0.5)
        self.assertLess(r['pose_offset'], 0.002)
        for k, v in r['head_units'].items():
            self.assertLess(abs(v), 0.01, k)
        for k, v in r['body'].items():
            self.assertLess(abs(v), 0.01, k)

    def test_compare_never_changes_the_images(self):
        person, render = PERSON.copy(), PERSON.copy()
        M.compare(self.m, person, render)
        self.assertTrue(np.array_equal(person, PERSON) and np.array_equal(render, PERSON))

    def test_compare_measures_a_stretched_body_and_darker_skin_with_direction(self):
        # A "render" whose body below the chin is 8% longer (the head unchanged, as FLUX does it)
        # and whose skin is 6 units darker everywhere.
        a = M.analyze(self.m, PERSON)
        chin = int(a.face.box[1] + a.face.box[3] * 1.05)
        h, w = PERSON.shape[:2]
        body = cv.resize(PERSON[chin:], (w, int((h - chin) * 1.08)), interpolation=cv.INTER_LINEAR)
        tall = np.vstack([PERSON[:chin], body])
        lab = to_lab(tall)
        lab[..., 0] -= 6
        r = M.compare(self.m, PERSON, from_lab(lab))
        self.assertTrue(r['measured'])
        self.assertGreater(r['head_units']['height'], 0.05)  # 6.9% by construction
        self.assertLess(abs(r['head_units']['outline_chest']), 0.03)  # width untouched
        self.assertLess(r['skin']['face']['dL'], -3)

    def test_compare_reports_a_render_without_a_face(self):
        a = M.analyze(self.m, PERSON)
        x, y, w, h = (int(v) for v in a.face.box)
        faceless = PERSON.copy()
        faceless[max(0, y - h):y + 2 * h, max(0, x - w):x + 2 * w] = 230
        r = M.compare(self.m, PERSON, faceless)
        self.assertFalse(r['measured'])

    def test_person_facts_measure_skin_and_order_by_lightness(self):
        a = M.analyze(self.m, PERSON, embed=False)
        f = M.person_facts(PERSON, a)['skin']
        self.assertIn(f['depth'], [n for _, n in M.ITA_BANDS])
        lab = to_lab(PERSON)
        lab[..., 0] -= 8                                  # same person, 8 L* darker
        f2 = M.person_facts(from_lab(lab), M.analyze(self.m, from_lab(lab), embed=False))['skin']
        self.assertLess(f2['ita'], f['ita'] - 5)

    def test_trim_garment_keeps_resolution_and_drops_border(self):
        canvas = np.full((1000, 1000, 3), 250, np.uint8)
        cv.rectangle(canvas, (300, 200), (700, 900), (40, 50, 120), -1)
        out = M.trim_garment(canvas)
        self.assertLess(out.shape[0] * out.shape[1], 0.4 * 1000 * 1000)
        self.assertTrue(np.array_equal(out[out.shape[0] // 2, out.shape[1] // 2], canvas[550, 500]))  # not resized
        busy = np.random.default_rng(1).integers(0, 255, (300, 300, 3), dtype=np.uint8)
        self.assertEqual(M.trim_garment(busy).shape, busy.shape)        # no plain border: unchanged

    def test_crop_person_keeps_head_and_feet(self):
        crop = M.crop_person(self.m, PERSON)
        self.assertLessEqual(crop.shape[0], PERSON.shape[0])
        self.assertEqual(M.photo_problems(M.analyze(self.m, crop)), [])


@unittest.skipUnless(models_present(), 'models not downloaded')
class ServerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from http.server import ThreadingHTTPServer
        cls.server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(M.Models(MODELS)))
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.url = f'http://127.0.0.1:{cls.server.server_address[1]}'

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def post(self, path, body):
        req = urllib.request.Request(self.url + path, json.dumps(body).encode(), {'content-type': 'application/json'})
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())

    def test_endpoints(self):
        jpg = base64.b64encode(cv.imencode('.jpg', PERSON)[1].tobytes()).decode()
        code, a = self.post('/analyze', {'image': jpg})
        self.assertEqual((code, a['problems'], a['faces']), (200, [], 1))
        self.assertEqual(len(a['face']['embedding']), 128)
        code, p = self.post('/prepare', {'person': jpg, 'garments': [jpg]})
        self.assertEqual(code, 200)
        self.assertLessEqual(p['pixels']['person'][1], p['pixels']['person'][0])
        code, c = self.post('/compare', {'person': jpg, 'render': jpg})
        self.assertEqual(code, 200)
        self.assertTrue(c['report']['measured'])
        self.assertNotIn('image', c)
        self.assertEqual(self.post('/analyze', {'image': ''})[0], 400)
        self.assertEqual(self.post('/nope', {})[0], 404)


if __name__ == '__main__':
    unittest.main()
