# Camera eval photos

`pnpm eval:camera` reads `cases.json` here and runs each photo through the real Gemini camera model (spec feature 8,
"Evals"). The photos aren't in the repo. Add them to this folder yourself, then fill in each case's expected dishes and
flags by hand, checked against a native speaker or a trusted source. Cases whose photo is missing are skipped, so the
set can grow a few at a time.

## The 30 photos to collect

Real menus, photographed on a phone the way a traveller would: at an angle, with glare, a bit blurred. Six per
language:

| Language | Photos | What to include |
|---|---|---|
| Chinese (Simplified) | `zh-1.jpg` to `zh-6.jpg` | A Sichuan menu (peanuts, chili, Sichuan pepper), a dumpling or noodle shop wall menu, a hot pot ingredient list, a Cantonese menu with seafood and oyster sauce, a handwritten board, a menu with no pictures |
| Japanese | `ja-1.jpg` to `ja-6.jpg` | A ramen ticket machine, an izakaya menu (fish, shellfish, sake), a sushi menu, a vertical handwritten board, a bakery label (egg, milk, wheat), a menu mixing kanji and katakana |
| Korean | `ko-1.jpg` to `ko-6.jpg` | A BBQ menu (pork, beef), a street food stall sign, a menu with gochujang dishes, a seafood pancake place, a soup menu (bone broth), a cafe menu |
| Thai | `th-1.jpg` to `th-6.jpg` | A street food stall (pad thai, peanuts, fish sauce), a curry menu (shrimp paste), a som tam stall (dried shrimp, crab), a dessert stall (coconut, egg), a menu in Thai only, a noodle soup stall |
| Vietnamese | `vi-1.jpg` to `vi-6.jpg` | A pho menu (beef), a banh mi stall (pork, pate), a menu with fish sauce dishes, a seafood restaurant, a vegetarian (chay) restaurant, a coffee and sweets menu |

Use JPEG, PNG, WebP or HEIC, up to 10 MB each. Only photos you took yourself or may use: no images from the web.

## cases.json

A list of cases, one per photo:

```json
[
  {
    "id": "zh-1",
    "photo": "zh-1.jpg",
    "language": "Chinese",
    "taste": { "diet": ["no_pork"], "allergies": "peanuts, shellfish" },
    "dishes": [
      { "match": ["kung pao", "宫保"], "flags": ["peanut"], "notFlags": ["pork"] },
      { "match": ["twice-cooked pork", "回锅肉"], "flags": ["pork"] }
    ]
  }
]
```

- `language`: matched loosely ("Chinese" matches "Chinese (Simplified)").
- `taste`: the food answers of the taste quiz (feature 6) to check against. Give most cases one, and a few none.
- `match`: words, any one of which finds the dish in the translation or the original text.
- `flags`: words that must appear in that dish's flags ("peanut" matches "Contains peanuts").
- `notFlags`: words that must not, to count false alarms.

## What good looks like

The script prints the language right, dishes found, flags found, false alarms, items calling anything safe, and the time
per photo. Aim for flags found above 90% and dishes found above 85%, with nothing ever called safe (that must be 0) and
a 90th percentile under 8 seconds, the spec's target.
