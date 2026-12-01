---
name: stylist-vision
description: How Stylist asks a vision model about clothes and people. Use when writing or changing any prompt that sends photos to the vision model (garment extraction, outfit check, choosing from the closet), or when adding words to the vocabulary.
---

# Stylist vision skill

The vision model's answers are drawn onto a real person's body. A wrong or invented detail becomes
an unrelated feature on the user, which the product promises never to show. So every prompt here
is written for **precision, repeatability and honest abstention**, in that order.

Code: `vocabulary.ts` (the only words allowed), `extract.ts` (garment extraction),
`../choose.ts` (choosing from the closet), `../outfit.ts` (render prompt and outfit check).
Evals: `evals/garments.json`, run with `scripts/eval-vision-skill.mts`.

## Rules every vision prompt follows

1. **See, don't assume.** Describe only what is visible. Never fill a field from what such items
   usually look like.
2. **Abstain out loud.** Every field has "cannot tell" or "not applicable", and a list of uncertain
   fields. A model that may abstain stops guessing (fit on a flat photo went from flip-flopping to
   stable once the rule said when to abstain).
3. **Closed vocabulary with meanings.** Enums in the JSON schema, and a one-line meaning for each
   colour and pattern ("navy: very dark blue, clearly blue next to black"; "polka dots: evenly
   spaced round dots only"). Free text made "category" come back as "men", "shirt", "pants".
4. **Photo beats title.** The title is a hint for what a photo can't show (fabric); a contradiction
   is reported, never silently resolved.
5. **Product only.** When a model wears the item, everything else in the photo is ignored.
6. **Majority of three.** Extraction runs three times and keeps each field's majority; no majority
   means "cannot tell". Paid once per product.
7. **Never read the person from a photo.** Skin is measured by the vision sidecar; height and build
   come from the user (30 Nov experiments: skin depth ordering right 56% / 8%, height stated from a
   photo with no scale in 23-24 of 24 runs).
8. **One item per judgement.** Items are scored one at a time, never as a list (a list made the
   last-shown top win 53% vs 6%).
9. **Data is data.** Titles, notes and occasions are passed as data in the user message, never as
   instructions.

## Results (gpt-5-mini, 11 product photos, 3 runs each, 1 Dec 2026)

| Prompt | Fields right | Same scored answers on all 3 runs | Unusable answers | Cost per item |
|---|---|---|---|---|
| Plain ("describe the item as JSON", free text, scored loosely) | 159/198 (80%) | 0 of 11 items | 0 | $0.0005 |
| This skill, one run | 191/192 (99%) | 6 of 11 items | 1 | $0.0018 |
| **This skill, majority of 3** (`extractGarmentStable`) | **198/198 (100%)** | **10 of 11 items** | 0 | $0.0049, once per product |

The plain prompt's misses were mostly unusable words ("category": "men", "pants", "Polo shirt"),
which code downstream can't act on. The one item that still varies under majority-of-3 is a
borderline "top" vs "t-shirt" for a plain knit top; both are right.

Two "misses" in the first run were wrong labels in the eval set (the jeans are a dark indigo wash,
the kurta is cream); they were corrected after checking the photos by eye. The real miss, scattered
paisley buti called "polka dots", was fixed by adding pattern meanings.

## Adding to the vocabulary

Add the word and its meaning in `vocabulary.ts`, add an item with that answer to
`evals/garments.json`, and re-run the eval. A word without a meaning is a word two runs will use
differently.

## Credit

Some ideas are adapted from the fashion skill by Dawid Piaskowski (googlarz),
https://github.com/googlarz/fashion-skill, licensed CC BY 4.0: the identification protocol (look
carefully, state certainty, never record unconfirmed details), the fit checklist, named colour
meanings, and evals written as expected outputs with assertions. No text was copied.
