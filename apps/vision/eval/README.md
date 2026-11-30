# Identity check: calibration

The rule: a try-on never shows the user features that are not theirs (face, skin tone, height,
build, distinctive features, things they didn't pick). `apps/vision` measures the parts that can be
measured; the vision-model check in the API covers the rest (added items, changed features).

**Renders are never edited.** An earlier version warped renders onto the original body, pasted the
original head back and corrected skin. It looked worse than FLUX's own render (body fat shifted,
tucks and drape broke), so it was removed. Now a miss goes back to FLUX with what was measured.

## How a render is checked (apps/vision/stylist_vision/measure.py `compare`)

Each raw render is compared with the original photo (the full-resolution crop):

- **Height in head lengths**: person-mask top to soles over face height. Precise to about 1%.
- **Shoulder and hip width in face widths** (pose joints). Noisy: the pose model places joints from
  the clothes, so a kurti or long sleeves moved them 8-11% on renders that look right.
- **Outline width** at chest, waist and hips in face widths (person mask, clothing included):
  reported only, because the garment's cut changes it.
- **Skin tone** per area (face, hands, neck, forearms), CIEDE2000 with lightness weighted half, and
  the direction (darker / lighter / redder / yellower). Each photo's skin pixels are picked by
  closeness to its own cheek colour. Face and hands are judged; neck and forearms only reported
  (collars and sleeves shade them).
- **Face similarity** (SFace) and **joint offset** after aligning the bodies.

`apps/api/src/identity.ts` judges the report and writes each miss as an instruction with the amount
and direction ("The body came out 9% taller relative to the head than in the original photo: ...;
do not lengthen the body.").

## What happens on a miss (apps/api/src/pipeline.ts)

1. First retry: a fresh render from the original photo, with the measured corrections in full,
   right after the first sentence of the prompt.
2. Second retry (only with `TRY_MAX_RETRIES=2`): when only measurements still fail, FLUX corrects
   its own render (references: the render, the original photo, the items). The item photos must be
   included: without them FLUX put the person's old clothes back.
3. Still failing: refused (422 not_accurate), the try-on is given back.

## Calibration (29 Nov 2026)

12 synthetic people (generated with FLUX.2-pro: deep to fair skin, slim to plus-size, short to tall,
turban, beard, glasses, bindi, nose stud, tattoo) x 2 looks, 90 saved renders across three runs.
Synthetic on purpose: no real person's biometric data was processed.

| Measure on the raw render | median | p90 | max | limit |
|---|---|---|---|---|
| Height in head lengths, change | 2.0% | 5.6% | 9.9% | 5% |
| Shoulder width (face widths), change | 2.6% | 5.9% | 9.8% | 12% |
| Hip width (face widths), change | 2.4% | 6.1% | 10.7% | 12% |
| Skin, face (ΔE00, kL=2) | 2.1 | 3.5 | 6.3 | 5 |
| Skin, hands | 3.2 | 5.0 | 6.8 | 5 |
| Joint offset (share of height) | 0.6% | 1.0% | 1.6% | 2% |
| Face similarity | 0.91 | | min 0.81 | ≥ 0.80 |

24 of 90 renders miss at least one limit; by eye those are the bodies 5-10% taller or shorter and
the visibly darker skin. Renders run about 2.5 ΔE darker overall (backgrounds too), so part of the
skin shift is FLUX's exposure.

Retry experiment, 9 renders that missed (old limits), check off:

| Retry | fixed | notes |
|---|---|---|
| Fresh render, corrections truncated to 160 characters (bug) | 2 of 9 | |
| Fresh render, corrections in full and up front | 4 of 6 still failing under the new limits | height 8.9% → ok; 9.4% → 5.1%; skin 6.3 stuck |
| FLUX corrects its render (render, photo) | 1 of 2 | the other put the old trousers and shoes back |
| FLUX corrects its render (render, photo, items) | 2 of 2 alone, 2 of 6 in the pipeline | sometimes barely changes the render |

Findings that shaped the design:
- **SFace cannot prove identity on its own**: different synthetic people scored up to 0.80. It
  catches a different face, not a slightly changed one; the vision check covers that.
- **Belly and weight**: front-view measurements did not catch a flattened belly (p03) that is
  visible by eye. The vision check's `body_kept` is the guard there.
- **Accessories and shoes** were the main unrelated features (belts, bangles, earrings, swapped
  shoes). Measurements can't see these; the prompt forbids them and the vision check refuses them.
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

## Decision: which of the user's clothes to pick (30 Nov 2026)

Test set: 8 synthetic people x 3 tops each (men: navy shirt, mustard polo, white kurta; women: red
top, olive top, pink kurti) x 2 occasions (weekday office, evening family wedding). No stylist
labels yet, so only what needs none was tested: repeatability, order effects, sensitivity to the
person and the occasion. About $2 in total.

| Approach | Result |
|---|---|
| FLUX asked to pick and wear the best top (12 renders) | All 4 men got the navy shirt whatever their skin or build; for p10 the seed alone flipped the pick. No reason given; ~$0.09 a decision. |
| Vision model reads the person from the photo (gpt-5-mini, gpt-4.1-mini) | Clearly lighter person called lighter 56% / 8%; p10's cool undertone called warm; height stated from one photo in 23-24 of 24 runs. |
| Vision model ranks 3 tops at once | Same top picked 53% when shown last vs 6% otherwise; reordering changed the majority pick for 6 of 16 cases. High reasoning: still 7 of 16, 10x cost, 21 s. |
| **apps/api/src/choose.ts**: measured skin + stated build and height, each item scored alone 3 times, winner only when it leads by 1 point | Two independent runs never named different winners (0 of 16); winner in 13 of 32, otherwise "too close"; $0.0054 a decision. |

Still open: scores barely depend on the person (navy shirt 7.7-8.0 for every man at the wedding),
so the judgement is mostly occasion and item. Making it personal needs stylist-backed rules or a
stylist-labelled set, and the user's own likes. Skin depth (ITA) is right as an order but its
band shifts with exposure; body outline is not measured (arms widen it at the waist).

Public stylist-labelled data checked: O4U (six experts, outfits vs physical traits; not used),
FashionStylist (nine experts, no person-fit task, CC BY-NC), Deep Armocromia (expert colour
seasons, no download), ViBE (labels from catalogue models, not stylists).
