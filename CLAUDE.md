# Working notes

Conventions and decisions for this project. `README.md` explains what the
pipeline does; this file explains how to work on it, and why certain things are
the way they are. Read it before changing the pipeline or adding a region.

## Standing rules

These came from the project owner and are not up for quiet reinterpretation.

1. **Scripts filter the data, not a language model.** Tiering, ordering, image
   selection, vocabulary and text repair are rules in code, so the same input
   always gives the same book and every decision can be argued with. If a task
   seems to want judgement at build time, encode the judgement as a rule or put
   it in the region config — do not infer it per run.
2. **The descriptions are rewritten by hand, into `copy/<region>.json`.** This
   is the one place prose is authored rather than derived. It is a stored
   artefact read like any other input, never regenerated per build.
3. **The owner wrote the original source prose.** Treat it as their material to
   edit, not someone else's to preserve verbatim.
4. **Nothing in the book names an external person, a website or a URL.** Not in
   the prose, not in the audit trail, not in the colophon. Check the rendered
   HTML, not just the templates — a URL has leaked in via the audit list and via
   the colophon before.

## The voice

One voice throughout, first person, the owner's own: *"This is one of my
favourite spots."* Measured and observant. Warm without gushing.

Do not write:
- Surf slang beyond ordinary vocabulary. Peak, line-up, swell, tide, offshore
  are fine. Sick, gnarly, groms, kooks, boyz, mafia are not.
- Anything about keeping spots secret, or about who is and is not welcome in the
  water. The secret-spots page is the one exception and it is phrased as an
  invitation: we do not know where these are, so ask around.
- Names, web addresses, or complaints aimed at the original website.

Do keep every practical fact: tides, rips, parking, gates, hazards, the way in.
The edit changes the telling, never the information. Ratings, tides and swell
windows are data and are never touched by the copy layer.

An empty string in `copy/<region>.json` suppresses a passage entirely — use it
when a record says the same thing twice under two headings.

## Where decisions live

Everything region-specific is in `regions/<id>.json`, with a stated reason for
each judgement call. Nothing region-specific belongs in pipeline code.

| Key | What it is for |
|---|---|
| `source.geopathPrefixes` | which slice of the dataset to take |
| `bounds` | sanity envelope; spots outside are reported, not dropped |
| `placeContext` | words a local Wikipedia article would use (see below) |
| `exclude` / `mergeGroups` / `renames` / `acknowledgedPairs` | the judgement calls |
| `additionalSpots` | breaks missing from the snapshot, **with** a position |
| `secretSpots` | breaks known by name with **no** position |
| `chapters` | title, subtitle, epigraph, intro, match, ordering |
| `tiers` | `feature` (omit to scale), `standard: "rest"`, `gazetteer: false` |
| `maps.coastlineBounds` | envelope to fetch coastline for |

Devon currently: 23 located spots, 10 secret, 45 pages (incl. the two-page conditions lookup at the front), no gazetteer.

## Adding a spot from an archived page

This is the established workflow and it has been run twice (Greencliff and
Abbotsham Cliff, Clovelly).

1. The owner pastes the archived page text. `web.archive.org` cannot be fetched
   from here — the fetch agent is blocked and `curl` is refused by the sandbox.
   Ask them to paste rather than trying to work around it.
2. Check the vocabulary **before** writing the entry. Run each enum value
   through `pipeline/lib/vocab.mjs` and confirm it resolves. Older captures use
   different wording — `short (<50m)` without the space had to be added as an
   alias. A miss is a real finding, not something to paper over.
3. Add it to `regions/<id>.json` with the dataset's own field names
   (`wave_type`, `spot_bottom`, `best_tide`, `movement`, `spot_access_time`…)
   and the source prose verbatim, so the record is faithful.
4. Add the rewritten prose to `copy/<id>.json` under the same id.
5. Rebuild and look at the page.

**With a coordinate it goes in `additionalSpots` and becomes a fully mapped
spot. Without one it goes in `secretSpots`** and is listed, with whatever
description and record it has, under its own chapter. Both need a `geopath` —
that is what files a spot under the right chapter.

Record provenance in `source.note`, and say so plainly when a coordinate was
derived or supplied rather than recorded. Keep the reference URL in the config;
never let it reach the page.

Prose field mapping, which is not obvious:

| Source field | Heading in the book | On the archived page |
|---|---|---|
| `overview_description` | The spot | Atmosphere |
| `general_description` | In the water | General |
| `tips_description` | Local knowledge | Additional Information |
| `access_description` | Getting there | Access |

## Conventions that are easy to get backwards

- **Bearings read "spot is 1.5 km WSW *of* place"**, so the stored bearing is
  from the place out to the spot. Getting this the wrong way round put every
  beach in the book on the landward side of its own village for several builds.
- **OSM draws coastline with land on the left**, so the seaward normal is the
  tangent **+90°**. Offshore rocks are closed ways whose normal points back at
  the mainland, so islands are excluded from aspect. Averaging short tangents
  wanders up estuaries; a single ~1.8 km chord is used instead.
- **`0, 0` means no location**, not a point off Ghana. Only the *pair* is
  rejected — a single zero is real, and the Greenwich meridian runs through
  England.
- **MediaWiki returns HTTP 200 with an error body** when busy. `mediawikiJson`
  exists because that got cached as "no results" and silently left spots
  without photographs.
- **An article with the right name is not always the right article.** "Mead" is
  a hamlet and a drink. Coordinates settle it where the article has them, but
  many good village articles have none (Abbotsham's does not), so a missing
  coordinate cannot disqualify one — the opening sentence is read instead, and
  must call its subject a settlement and place it within `placeContext`.

## Verification, not hope

- `node pipeline/lib/vocab.mjs --audit` must say the vocabulary covers all
  enumerated values. Run it after touching `vocab.mjs`.
- Stage 07 re-measures every layout box in the browser. **"no overflow: every
  box contains its content" is the gate** — pages are fixed-size, so anything
  too long is clipped silently and invisibly until it is printed. Never ship a
  build with layout warnings.
- Page count from paged.js must match the plan.
- After changing anything that affects prose or page structure, grep the
  rendered `build/<id>/book.html` for leaked URLs, site names, file paths and
  banned vocabulary. Strip tags first; the Google Fonts `@import` inside
  `<style>` is the one legitimate `https://`.
- Look at the actual pages (`pdftoppm` → read the image). Several real errors —
  the honey-wine area note, the duplicated passage, a dangling conjunction —
  were only visible on the page.

Re-run from the right stage. `--from 2` will not pick up a change to stage 01's
output, which has caused confusion twice.

## Outstanding

Ten Devon North breaks are named with no record at all. The owner is supplying
archived pages for them one at a time:

> Fremington Quay · Grunta (Morte Point) · Hartland Quay · Lee Bay ·
> Lester Point · Oyster Falls · Skateparks Left · Speke's Mill · Taw Bore ·
> Umberleigh River Wave

The site's current index confirms this list is exhaustive for Devon North.

Known latent bug, out of scope while the book is Devon: the hazard filter drops
dangers with the reason *"not a hazard in UK waters"* regardless of region — it
is keyed to the book rather than to the spot's own country, and will be wrong
for the first non-UK volume.

Also unresolved: the Woody Bay plate is a woodland waterfall. It is geotagged at
the bay and the keyword scorer cannot see pixels.
