# Identity lock: calibration

The rule: a try-on never shows the user features that are not theirs (face, skin tone, height,
build, distinctive features, things they didn't pick). `apps/vision` enforces the parts that can be
measured; the vision-model check in the API covers the rest (added items, changed features).

## How a render is locked (apps/vision/stylist_vision/measure.py `lock`)

1. **Body fit.** The rendered body is carried onto the original body with an x scale, a y scale and
   a shift, fitted on shoulders, hips, knees, ankles, heels, the top of the head and the soles. The
   render is warped into the original photo's frame. Height, head-to-body ratio and framing become
   the person's own. Calibration showed FLUX.2-pro changes these often (up to 11% taller, wider or
   slimmer) in renders that look right at thumbnail size.
2. **Head paste.** The original head and hair are blended back in place. Where the render's head was
   larger, the pasted area also covers it above the chin (otherwise a ghost outline shows).
3. **Skin.** Neck, hands and forearms are compared with the same areas of the original (CIEDE2000,
   lightness weighted half because shading moves lightness). Small drift is corrected per area; a
   correction that doesn't help is undone.
4. **Measure** what remains and let the API judge it (`apps/api/src/identity.ts`).

## Calibration run 1 (29 Nov 2026)

12 synthetic people (generated with FLUX.2-pro: deep to fair skin, slim to plus-size, short to tall,
turban, beard, glasses, bindi, nose stud, tattoo) x 2 looks each, 24 try-ons, 48 renders, every
render checked by eye. Synthetic on purpose: no real person's biometric data was processed.

| Measure (after the body fit) | median | p90 | max | limit |
|---|---|---|---|---|
| Height in head lengths, change | 1.1% | 3.8% | 4.7% | 6% |
| Shoulder-to-hip ratio, change | 1.4% | 2.4% | 5.7% | 7% |
| Shoulder / hip width, change | 1.4% | 4.0% | 4.9% | 6% |
| Joint offset (share of height) | 0.6% | 0.8% | 1.6% | 2% |
| Scale correction applied | 2.6% | 9.5% | 14.1% | 16% |
| Skin difference (ΔE00, kL=2) | 1.7 | 2.9 | 4.4 | 4.0 |
| Face similarity after paste | 0.986 | | min 0.954 | ≥ 0.9 |

Torso-to-leg ratio is reported but not judged: long kurtas and wide trousers hide the hip and knee
joints and move it by up to 11% on correct renders.

Findings that shaped the design:
- **SFace cannot prove identity on its own**: different synthetic people scored up to 0.80 (its
  usual same-person threshold is about 0.36). The face guarantee comes from pasting the original
  head; the score only confirms the paste.
- **Accessories and shoes were the main unrelated features**: belts on nearly every shirt + chinos
  render, bangles and earrings on kurtis, sneakers swapped for formal shoes or flats. Body
  measurements can't see these; the render prompt now forbids additions and the vision check refuses
  them (`added`, `features_kept`).
- Azure's content filter blocks prompts containing the word "jeans" for text-to-image (seen while
  making the test set; try-on prompts with jeans titles rendered fine).

## Re-running

```bash
apps/vision/scripts/fetch-models.sh
python3 -m stylist_vision.server &          # from apps/vision
VISION_URL=http://127.0.0.1:8090 FOUNDRY_ENDPOINT=... OPENROUTER_KEY_FILE=... \
  node_modules/.bin/tsx scripts/eval-identity.mts <set> <looks.json> <out>
python3 apps/vision/eval/remeasure.py <out> apps/vision/models > measures.jsonl   # free: no renders
```

Before launch, repeat with photos from people who agreed to it (phone photos differ from synthetic
ones: lighting, backgrounds, poses), and set the limits from that run.
