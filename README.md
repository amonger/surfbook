# The Regional Surf Books

A pipeline that turns the global surf-spot dataset in `surf-server/finaldata.json`
(6,243 spots) into designed, print-ready regional books, typeset with
[paged.js](https://pagedjs.org/).

The first volume is **Devon** — 22 spots across two coasts, 42 pages,
11 × 8.5 in landscape.

```bash
npm install
node pipeline/run.mjs devon
open build/devon/devon-surf-book.pdf
```

The first run takes a few minutes because it fetches coastline, place and
photograph data. Everything is cached in `.cache/`, so later runs take about
twenty seconds.

---

## How it works

Seven stages. Each reads the previous stage's JSON from `data/<region>/` and
writes its own, so any stage can be re-run on its own while you work on it.

| | Stage | What it does |
|---|---|---|
| 01 | `extract` | Filters the 12 MB global file down to the region by geopath prefix. |
| 02 | `clean` | Decodes doubly-escaped HTML, repairs prose, normalises vocabulary, merges duplicate records, and keeps an audit trail of every change. |
| 03 | `enrich` | Fetches the OpenStreetMap coastline and measures which way each break faces; finds nearby settlements, landmarks and amenities; pulls an area note from Wikipedia. |
| 04 | `imagery` | Searches Wikimedia Commons by coordinate, scores candidates, rejects anything unlicensed or off-subject, and prepares three print derivatives of each keeper. |
| 05 | `compose` | Scores every spot, assigns it a tier, orders the chapters along the coast, claims the cover and chapter openers, and builds an explicit page plan. |
| 06 | `render` | Walks the plan and writes the book as one HTML file with every map and diagram inlined as SVG. |
| 07 | `pdf` | Paginates with paged.js in headless Chrome, checks the result against the plan, and prints to PDF. |

```bash
node pipeline/run.mjs devon --list          # show the stages
node pipeline/run.mjs devon --from 5        # re-run composition onwards
node pipeline/run.mjs devon --only 6,7      # just re-render and re-print
node pipeline/lib/vocab.mjs --audit         # check the vocabulary still covers the dataset
```

## Adding a region

Everything region-specific lives in one reviewable file, `regions/<id>.json`.
Copy `regions/devon.json` and edit:

- `source.geopathPrefixes` — which slice of the dataset to take.
- `bounds` — a sanity envelope. Spots outside it are reported, not dropped.
- `exclude` / `mergeGroups` / `renames` / `acknowledgedPairs` — the judgement
  calls, each with a stated reason. Stage 02 reports anything you have not
  ruled on yet, so a new region surfaces its own problems on the first run.
- `chapters` — title, subtitle, epigraph, intro, and which subregions belong to
  each, plus an ordering (`east-to-west`, `north-to-south`, `score`, …).
- `tiers` — how many spreads and pages to allocate. Omit `feature` to scale it
  with the spot count; `"standard": "rest"` gives a page to everything left;
  `"gazetteer": false` drops the thumbnail section entirely, so every spot
  gets its own page however thin its record.
- `additionalSpots` — breaks the snapshot is missing, with the reference they
  came from. Stage 01 validates them and refuses to half-add one.
- `secretSpots` / `secretSpotsNote` — breaks known by name with no position.
  They get a text-only list at the back, several to a page.
- `maps.coastlineBounds` — the envelope to fetch coastline for.

Edited prose lives beside it in `copy/<id>.json`, keyed by spot id.

Then `node pipeline/run.mjs <id>`.

## Things worth knowing

**Nothing is sorted or chosen by a language model.** Tiering, image selection,
ordering, vocabulary and text repair are all rules in code, so the same input
always gives the same book and every decision can be argued with.

**Spots with no location are listed, not placed.** Fourteen records worldwide
sit at 0, 0 — open ocean south of Ghana, which is what an unfilled location form
leaves behind. Putting them on a map would be a lie, so they are kept out of the
atlas and printed at the back as *secret spots*, with an invitation to ask
locally. Only the coordinate pair is rejected: a single zero is real, and the
Greenwich meridian runs through England. A region can name further spots the
same way with `secretSpots`, for breaks that are known to exist but that no
record covers.

**An article with the right name is not always the right article.** Area notes
are looked up by place name, and Mead is a hamlet above Welcombe Mouth as well
as a drink made from fermented honey. The drink went into the book. Coordinates
settle it where the article has them — but many good village articles have none,
Abbotsham's included, so a missing coordinate cannot disqualify one by itself.
Failing coordinates, the opening sentence has to call its subject a settlement
and place it in this county.

**The descriptions are rewritten; the facts are not.** The source prose was
written piecemeal over many years by many hands, and reads like it — the person
changes between entries, and some of it is slang, score-settling, a web address
or someone's name. So the prose is edited once, by hand, into `copy/<id>.json`,
and read back like any other input rather than regenerated per build. Every
practical detail survives the edit, nothing is asserted that the record does not
support, and the book's data-notes page says plainly that it happened. Ratings,
tides and swell windows are untouched.

**The snapshot has holes, and they can be filled.** `finaldata.json` is one
export of a community site; some breaks that were on it are not in the export.
Greencliff and Abbotsham Cliff is one, recovered from an archived copy of its
page. Such a record is declared in the region config with its reference, is
merged by stage 01, and carries its provenance to the printed page, so a reader
can tell which entries came from the dataset. Where the archived page had no
position — that one records none — the coordinate is derived from
OpenStreetMap, and the book says so rather than implying a fix that was never
made.

**Which way a break faces is computed, not copied.** It is absent from the
source, and it is the single most useful fact about a surf spot. OpenStreetMap
draws coastline with the land on the left of each way, so the seaward normal is
known. Two things make a naive reading wrong, and both are handled: offshore
rocks are closed ways whose normal points back at the mainland (which turned
Thurlestone from south-west-facing to north-east-facing), and averaging short
tangents wanders into the river wherever the shore passes an estuary — so a
single chord spanning ~1.8 km of shore is used instead. Where the shore doubles
back inside that span, the figure is printed as approximate.

**Disagreements are classified, not hidden.** When a break's recorded swell
window points away from the way it faces, that is either a wrap-around spot or
bad data. Lynmouth faces north-north-east and wants a south-westerly: real, and
the most interesting kind of entry. Woolacombe is a straight, open, west-facing
beach that cannot receive swell from the east: the record is wrong, and the book
suppresses its swell rose and says so on the data-notes page.

**Photographs are licensed and credited.** Only CC0, public-domain and CC BY /
CC BY-SA images pass; anything with an unclear or non-commercial licence is
rejected rather than assumed. Candidates are scored on resolution, subject
keywords, orientation, distance and licence — Commons geosearch cheerfully
returns the car-park sign and the parish war memorial alongside the beach.

**Pages are built to a measured budget.** Every page is a fixed-size object, so
anything too long is clipped rather than reflowed — a failure mode that is
invisible until it is printed. The side columns declare what each block costs in
millimetres (calibrated against the rendered page, not the stylesheet) and drop
what will not fit; prose is trimmed on a sentence boundary. Stage 07 then
re-measures every box in the browser and reports anything that still overflows,
so "no overflow: every box contains its content" is a check, not a hope.

## Layout

```
pipeline/
  run.mjs            orchestrator
  01..07-*.mjs       the stages
  lib/
    geo.mjs          distance, bearing, Mercator projection, bbox fitting
    text.mjs         entity decoding, prose repair, typographic cleanup
    vocab.mjs        the dataset's closed vocabulary, with a coverage audit
    http.mjs         cached, rate-limited, retrying fetch; Overpass fallbacks
    svg.mjs          coastline maps, compass roses, bars and charts
    io.mjs           stage paths and logging
templates/book.mjs   one function per page type
copy/<id>.json       edited spot descriptions, read by stage 02
styles/book.css      the print stylesheet
regions/<id>.json    everything region-specific
data/<id>/           stage output (gitignored)
build/<id>/          book.html, images/, the PDF (gitignored)
.cache/              cached network responses (gitignored)
```

## Sources and licences

- Spot records: the community surf dataset in `surf-server/finaldata.json`,
  plus any `additionalSpots` the region config declares, each with its reference.
  Descriptions are rewritten for the book; the data is not.
- Coastline, places and amenities: © OpenStreetMap contributors, ODbL, via the
  Overpass API.
- Area notes: Wikipedia, CC BY-SA.
- Photographs: Wikimedia Commons, each credited on its plate and listed in full
  on the book's Photographs page. Many come from the Geograph British Isles
  project (CC BY-SA 2.0).

The pipeline identifies itself with a descriptive User-Agent, caches every
response, and rate-limits per host.
