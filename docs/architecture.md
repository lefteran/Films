# Film-O-List — Architecture

**Film-O-List** is a serverless, static personal movie library. It turns a private, color-coded Excel
workbook into a public, version-controlled JSON catalogue, serves that catalogue as a fast
client-side web application on GitHub Pages, and allows new films to be added directly from the
browser through the GitHub API — with no backend server, database, or hosting cost.

---

## 1. Design Principles

| Principle | Decision |
| --- | --- |
| **Static-first** | The runtime is plain HTML/CSS/JavaScript. There is no application server. |
| **Single source of truth** | [`data/movies_lite.json`](../data/movies_lite.json) plus [`data/synopses.json`](../data/synopses.json) form the canonical database. The catalogue is loaded eagerly; synopses are lazy-loaded on demand. Writes go through the GitHub Contents API. |
| **Private source data** | [`data/all_movies.xlsx`](../data/all_movies.xlsx) is local-only and gitignored. It is an input to Phase 1, not part of the deployed app. |
| **Zero infrastructure** | GitHub Pages hosts the frontend and GitHub hosts the data. TMDB supplies metadata and images. |
| **Idempotent ingestion** | Re-running the migration script must produce the same JSON for the same workbook and TMDB responses, without creating duplicate records. |
| **No build step** | The deployed files are the authored files. No bundler, transpiler, or server-side rendering. |

---

## 2. High-Level Data Flow

```text
┌─────────────────────────┐
│ data/all_movies.xlsx    │  private, local workbook
│ color-coded workbook    │
└────────────┬────────────┘
             │  PHASE 1 — offline, run manually
             ▼
┌──────────────────────────────────────────────────────────────┐
│ scripts/excel_to_tmdb.py                                     │
│  • openpyxl: read cells, fill colours, hyperlinks            │
│  • colour → tag mapping                                      │
│  • IMDb ID extraction (tt\d{7,8})                            │
│  • TMDB API: metadata, synopsis, runtime, poster             │
│  • normalise + deduplicate + split into minified files       │
└──────┬────────────────────────────────────────┬──────────────┘
       ▼                                        ▼
┌─────────────────────────┐      ┌──────────────────────────┐
│ data/movies_lite.json   │      │ data/synopses.json       │
│ array without synopsis  │      │ { shelf_id: synopsis }   │
│ minified                │      │ minified                 │
└────────────┬────────────┘      └────────────▲─────────────┘
             │  PHASE 2 — eager load            │ lazy load on first modal
             ▼                                  │
┌───────────────────────────────────────────────┴──────────────┐
│ Static frontend (GitHub Pages)                               │
│  index.html  +  src/css/  +  src/js/                         │
│  fetch('data/movies_lite.json') → grid → search → filters    │
│  openModal() → fetch('data/synopses.json') once              │
└────────────┬─────────────────────────────────────────────────┘
             │  PHASE 3 — serverless write paths
             ▼
┌──────────────────────────────────────────────────────────────┐
│ Hidden /add page → TMDB → GitHub Contents API (PAT)          │
│ GitHub Actions → manage_movie.py → TMDB/AI → commit JSON      │
└──────────────────────────────────────────────────────────────┘
```

---

## 3. Phase 1 — Data Migration

### 3.1 Purpose

Convert the personal Excel catalogue into two flat, minified JSON files enriched with TMDB metadata
and poster URLs: `movies_lite.json` for grid data and `synopses.json` for on-demand text. The
migration is an **offline, one-off (or on-demand) operation**, never part of the request path.

### 3.2 Current implementation status

The migration implementation lives at [`scripts/excel_to_tmdb.py`](../scripts/excel_to_tmdb.py). It
currently:

* loads [`data/all_movies.xlsx`](../data/all_movies.xlsx) with
  `openpyxl.load_workbook(..., data_only=True)`;
* selects the `Alphanumeric` worksheet;
* reads `shelf_id`, title, director, actors, and year;
* extracts the title cell's fill colour and hyperlink;
* maps colours to tags;
* resolves a TMDB ID by IMDb ID first, then by title + year as a fallback;
* fetches full TMDB details with `append_to_response=credits` (localised title, overview, runtime,
  poster, cast);
* uses the first four full names from `credits.cast` for `actors`, falling back to the Excel string
  only when the cast list is empty;
* stores the Greek overview when TMDB provides one and leaves missing overviews empty for the AI
  synopsis patcher;
* writes two minified UTF-8 files: `data/movies_lite.json` and `data/synopses.json`;
* sleeps 200 ms between TMDB calls.

The exporter is being hardened incrementally as described below.

### 3.3 Workbook layout assumed by the prototype

| Column index | Field | Notes |
| --- | --- | --- |
| `A` (`row[0]`) | `shelf_id` | Physical shelf / location identifier. |
| `C` (`row[2]`) | title | Cell value is the original title; cell fill is the tag source; the cell hyperlink usually contains an IMDb URL. |
| `D` (`row[3]`) | `director` | Free text. |
| `E` (`row[4]`) | `actors` | Free text. |
| `F` (`row[5]`) | `year` | Release year. |

Rows without a title are skipped.

### 3.4 Colour → tag mapping

Excel stores fill colours as 8-character ARGB hex strings (e.g. `FFCCFFCC`). The prototype uses a
static dictionary:

| ARGB | Tag |
| --- | --- |
| `FFCCFFCC` | `Official GR Subs` |
| `FF9CC2E5` | `Greek Movie` |
| `FFFABF8F` | `Custom GR Subs` |
| `FFCC0069` | `HDD Only` |
| `FF00B0F0` | `HD` |
| `FFFFFF00` | `EN Subs Only` |

Unmapped or theme/indexed colours produce an empty tag list. The mapping must stay synchronised with
the workbook and be documented here whenever it changes.

### 3.5 TMDB enrichment

Request strategy, in priority order:

1. **IMDb lookup (preferred):**
   `GET https://api.themoviedb.org/3/find/{imdb_id}?external_source=imdb_id&language=el-GR`
   → first item in `movie_results`.
2. **Title + year search fallback:**
   `GET https://api.themoviedb.org/3/search/movie?query={title}&language=el-GR&primary_release_year={year}`
   → first item in `results`.

`language=el-GR` is used so that `title` and `overview` are Greek localisations where available;
`runtime` populates `duration_minutes`.

The movie-details request adds `append_to_response=credits`. Actor names are taken from
`credits.cast[:4]` and joined with `", "`, because TMDB provides full names while the Excel sheet may
contain abbreviations such as "P. Richard". The Excel `actors` value is retained only when the
credits cast list is missing or empty.

Director values remain as provided by the Excel sheet in the full export; legacy
"Lastname, Firstname" formats are repaired later by `scripts/patch_credits.py`. Missing Greek
overviews are left empty by the exporter and filled by `scripts/patch_synopses_ai.py`, which fetches
the English overview and translates it through a BYOK OpenAI-compatible endpoint (see §3.9).

Poster URL construction:

```text
https://image.tmdb.org/t/p/w500{poster_path}
```

`w500` is chosen as a balance between visual quality and grid performance. The app may later request
a smaller size (`w342`) for thumbnails and use `w500` in a detail view.

### 3.6 Output files and schema

Phase 1 emits **two minified JSON files**. Both use `json.dump(..., ensure_ascii=False,
separators=(',', ':'))`, so there is no indentation or insignificant whitespace.

#### `data/movies_lite.json` — catalogue array

Each movie object contains everything needed to render the grid and the modal header, but **no
`synopsis` key**:

```json
[{"shelf_id":"A1","original_title":"The Example Movie","director":"Jane Doe","actors":"John Smith, Anna Lee","year":1999,"tags":["HD","Official GR Subs"],"imdb_id":"tt0123456","tmdb_id":12345,"greek_title":"Η Παράδειγμα Ταινία","duration_minutes":98,"poster_url":"https://image.tmdb.org/t/p/w500/example.jpg"}]
```

| Field | Type | Source | Notes |
| --- | --- | --- | --- |
| `shelf_id` | string / number | Excel A | Preserve as-is; avoid numeric coercion that drops leading zeros. Also the key into `synopses.json`. |
| `original_title` | string | Excel C | Always present (empty rows skipped). |
| `director` | string \| null | Excel D | |
| `actors` | string \| null | TMDB `credits.cast[:4]`, fallback Excel E | Full TMDB names joined with commas; Excel only when cast is empty. |
| `year` | number \| null | Excel F | |
| `tags` | string[] | Cell fill colour (Excel) or TMDB `en-US` genres (managed/backfilled) | Empty array when no mapping/genres are available. |
| `imdb_id` | string \| null | Hyperlink regex | Matches `tt` + 7–8 digits. |
| `tmdb_id` | number \| null | TMDB | |
| `greek_title` | string \| null | TMDB `title` | Greek localisation when available. |
| `duration_minutes` | number \| null | TMDB `runtime` | |
| `poster_url` | string \| null | TMDB `poster_path` | `null` when no poster exists. |

#### `data/synopses.json` — `shelf_id` → synopsis map

A single JSON object whose keys are movie `shelf_id` values and whose values are the Greek TMDB
`overview` text, or an AI-translated English overview added by the synopsis patcher:

```json
{"A1":"Σύνοψη της ταινίας...","B4":"..."}
```

`shelf_id` is treated as unique. If the workbook repeats a shelf ID, the later synopsis replaces the
earlier one and the migration logs a warning. Films without a synopsis are stored with an empty
string so lookups remain predictable. Keeping synopses out of the initial catalogue removes the
largest text field from the first download; the browser fetches this file only when a modal is first
opened.

In the initial split of the existing 3.45 MB `movies.json`, `movies_lite.json` is about 1.13 MB and
`synopses.json` is about 1.75 MB, so the first page load no longer downloads the synopsis corpus.
The current export contains 24 duplicate `shelf_id` values (3,279 films, 3,255 unique IDs), which is
a known data-quality limitation of the `shelf_id` key.

`data/movies.json` is no longer written by the current script; it is superseded by the two files
above.

### 3.7 Hardening requirements for the production script

* Read `TMDB_API_KEY` from the environment (`.env` locally), never hardcode it.
* Handle HTTP 429 / 5xx with bounded exponential backoff and respect `Retry-After`.
* Normalise ARGB values (uppercase, pad to 8 characters, tolerate `FFFFFFFF` / `00000000`).
* Deduplicate by `tmdb_id`, then `imdb_id`, then normalised title + year.
* Write both output files from the same in-memory pass so the catalogue and synopsis map stay
  consistent.
* Log progress and write a summary (processed, matched, unmatched, skipped).
* Keep the script importable and side-effect free at module level for testability.
* Never crash the whole run because one row has malformed data.

### 3.8 Credit patching (`scripts/patch_credits.py`)

The credits patcher repairs legacy actor and director formatting without re-exporting the Excel:

1. Load `data/movies_lite.json`.
2. Flag a movie when `actors` contains a period (`.`), `director` contains a comma (`,`), or either
   field contains Greek characters (for example after a previous Greek-localised credits run).
3. For flagged movies with a valid `tmdb_id`, call
   `GET /3/movie/{tmdb_id}?append_to_response=credits&language=en-US` using `TMDB_API_KEY` from
   `.env`, guaranteeing Latin cast and crew names.
4. Replace `actors` with the first four names from `credits.cast` when available.
5. Replace `director` with the name of the first crew member whose `job` is `Director`.
6. Save `movies_lite.json` progressively every 25 flagged records and once more at the end, using
   UTF-8 and `json.dump(..., separators=(",", ":"))`.

The script logs the total flagged count, each movie with its reasons, actor/director updates, and
progressive save checkpoints. Movies without a `tmdb_id` or with missing credits are skipped safely.

### 3.9 AI synopsis patching (`scripts/patch_synopses_ai.py`)

Missing synopses are filled from TMDB first, with a BYOK OpenAI-compatible translation fallback:

1. Load `data/movies_lite.json` and `data/synopses.json`.
2. Select movies whose `shelf_id` is missing from the synopsis map or maps to a `null`/blank value.
3. For movies with an `imdb_id` (falling back to `tmdb_id`), query TMDB (`/3/find/{imdb_id}?external_source=imdb_id&language=el-GR` or `/3/movie/{tmdb_id}?language=el-GR`) for an existing Greek `overview`.
4. If no Greek overview is available, fetch the English `overview` (`language=en-US`) and send it to the configured model using `AI_API_KEY`, `AI_BASE_URL` (optional, for local or gateway routing), and `AI_MODEL`. The system prompt instructs the model to output only a natural Greek translation.
5. Store the Greek synopsis in `synopses.json` and save progressively every 25 records, plus a final save, using the same minified format.

`AI_BASE_URL` makes the workflow provider-agnostic: it can target a cloud OpenAI-compatible gateway
or a local interface. Missing API key, model, TMDB ID, or English overview is logged and skipped.

### 3.10 Genre backfill (`scripts/patch_genres.py`)

Existing catalogue entries may predate genre extraction. The backfill script:

1. Loads `data/movies_lite.json` once.
2. Selects every movie whose `tags` list is missing or empty.
3. For movies with a valid `tmdb_id`, calls `GET /3/movie/{tmdb_id}?language=en-US` and extracts
   `genres[].name`.
4. Stores the unique genre names in `tags`, sleeps 0.25 s after each request, and skips movies
   without a TMDB ID or failed requests.
5. Rewrites the catalogue once with UTF-8 and `json.dump(..., separators=(",", ":"))`.

The script is a one-off back-office operation; new movies receive genres directly through
`manage_movie.py`.

### 3.11 IMDb ID backfill (`scripts/backfill_imdb_ids.py`)

Movies imported before IMDb enrichment may have a null/empty `imdb_id`. The backfill script:

1. Loads `data/movies_lite.json` and selects every movie with a missing IMDb ID.
2. Builds title variants from `original_title`/`greek_title` and searches TMDB
   `/3/search/movie` with and without the release year.
3. Prefilters candidates by title similarity and year, then fetches
   `movie/{tmdb_id}?append_to_response=external_ids,credits&language=en-US`.
4. Accepts a match only when title/year evidence is strong and the TMDB director matches the stored
   director; otherwise the movie remains unmatched.
5. Writes the IMDb ID into the existing movie record, saves every 25 processed movies, and writes
   [`imdb_backfill_report.md`](imdb_backfill_report.md) with matched and unmatched results.

`--limit N` processes a subset and `--dry-run` previews matches without modifying the catalogue.

### 3.12 Poster backfill (`scripts/patch_posters.py`)

Movies that already have an `imdb_id` may still have `poster_url: null`. The poster backfill script:

1. Loads `data/movies_lite.json` once and selects movies where `poster_url` is `null` and `imdb_id` is present.
2. Calls `GET /3/find/{imdb_id}?external_source=imdb_id` using `TMDB_API_KEY` from `.env`/environment.
3. Checks `movie_results` (and `tv_results` as a fallback) for a `poster_path`, building `https://image.tmdb.org/t/p/w500{poster_path}`.
4. Updates `poster_url` in memory, saves progressively every 25 found posters and once at the end in minified UTF-8 (`ensure_ascii=False, separators=(",", ":")`), and prints a summary of how many posters were found.

`--dry-run` queries TMDB and reports how many posters were found without modifying `data/movies_lite.json`.

### 3.13 Duration backfill (`scripts/patch_durations.py`)

Movies missing `duration_minutes` (`null`, empty, or `0`) that have an `imdb_id` are backfilled from TMDB:

1. Loads `data/movies_lite.json` once and selects movies missing `duration_minutes` with a non-empty `imdb_id`.
2. Resolves the TMDB movie ID via `GET /3/find/{imdb_id}?external_source=imdb_id` (with `tmdb_id` fallback) and fetches `GET /3/movie/{tmdb_id}?language=en-US` for `runtime`.
3. Updates `duration_minutes` when a positive integer runtime is returned, saves progressively every 25 updates and once at the end in minified UTF-8, and supports `--dry-run`.

### 3.14 Incomplete credits backfill (`scripts/patch_incomplete_credits.py`)

Repairs abbreviated or comma-formatted actor/director credits listed in `temp/incomplete_credits.json`:

1. Loads `temp/incomplete_credits.json` and matches each record in `data/movies_lite.json` by `(shelf_id, original_title)` (or `imdb_id`).
2. Resolves the movie on TMDB via `imdb_id` (`/3/find/{imdb_id}`, falling back to `tmdb_id`) and fetches `GET /3/movie/{tmdb_id}?language=en-US&append_to_response=credits`.
3. Updates `actors` (top 4 cast names) and `director` (first `Director` crew member), saves progressively every 25 changed movies and once at the end in minified UTF-8, and supports `--dry-run`.

### 3.15 Genres & subgenres enrichment (`scripts/enrich_genres_subgenres.py`)

Enriches `data/movies_lite.json` without modifying the source file:

1. Uses `tmdb_id` directly when present, or resolves it via `GET /3/find/{imdb_id}?external_source=imdb_id`.
2. Calls `GET /3/movie/{tmdb_id}?language=en-US&append_to_response=keywords` (with retry/backoff for `429`/`5xx` and graceful `404` handling).
3. Extracts official `genres` and maps `keywords.keywords` against a curated `SUBGENRE_WHITELIST` into `subgenres`.
4. Writes the full enriched array with 2-space indentation to `movies_enriched.json` (saving progressively every 50 movies), keeping `genres: []` and `subgenres: []` when a movie is not found.

### 3.16 Duplicate detection (`scripts/find_duplicates.py`)

Scans `data/movies_lite.json` and groups duplicate entries using Union-Find across `imdb_id`, `tmdb_id`, and normalized `(original_title, year)`, writing the grouped matches (`group_id`, `match_on`, `imdb_id`, `title`, `year`, `shelf_id`) to `temp/duplicates.csv`.

---

## 4. Phase 2 — Frontend Application

### 4.1 Purpose

A fast, client-side-only catalogue that loads `data/movies_lite.json` and renders a responsive movie
grid with instant search and tag filters. Synopsis text is loaded lazily from `data/synopses.json`
the first time a movie modal is opened. Hosted on GitHub Pages.

### 4.2 Hosting and URL layout

GitHub Pages serves static files; it has **no server-side rewrites**. Serving from the repository
root (branch `main`, folder `/`) gives clean URLs:

| URL | File | Purpose |
| --- | --- | --- |
| `/` | `index.html` (thin shell at repo root) | Main library application. |
| `/add/` | `add/index.html` | Hidden add-movie route (Phase 3). GitHub Pages serves `/add` with a redirect to `/add/`. |
| `/data/movies_lite.json` | `data/movies_lite.json` | Catalogue array (no synopses), loaded on page start. |
| `/data/synopses.json` | `data/synopses.json` | Lazy-loaded `shelf_id` → synopsis map for modals. |
| `/src/...` | CSS / JS | Application assets referenced by the root shell. |

The root `index.html` is intentionally thin: it contains the mount points and loads
`src/css/styles.css` and `src/js/app.js`, keeping actual frontend source in `src/`.

Paths inside `add/` must be resolved relative to the document, e.g.
`new URL('../data/movies_lite.json', window.location.href)`.

### 4.3 Runtime components

| File (planned) | Responsibility |
| --- | --- |
| `index.html` | Semantic shell: header with search and grid-size toggle, tag filters, grid container, status/empty states. |
| `src/css/styles.css` | Responsive normal/small grid densities, card layout, tag chips, modal scroll area, focus styles, dark/light-friendly colours. |
| `src/js/data.js` | Fetch + validate `movies_lite.json`; in-memory cache; optional localStorage cache with version key. |
| `src/js/filters.js` | Normalise text, tokenise search, apply tag and text predicates. |
| `src/js/render.js` | Build cards with `DocumentFragment`; lazy-load posters; fallback poster. |
| `src/js/export_xlsx.js` | Zero-dependency OOXML (`.xlsx`) workbook generator (ZIP STORE + CRC-32 + worksheet/styles XML) for exporting the full movie catalogue. |
| `src/js/app.js` | Bootstrap, event wiring, grid-size toggle, Excel export trigger, URL state, debounced search, result counts, lazy synopsis loading. |

### 4.4 Data flow

```text
page load
  → fetch('data/movies_lite.json')
  → parse + validate array
  → state = { movies, query: '', activeTags: Set, sort: 'title' }
  → derive filteredMovies = movies.filter(matchesQuery && matchesTags)
  → sort
  → render(filteredMovies) into grid
  → user opens a movie modal
      → if synopsesData === null: fetch('data/synopses.json') once
      → display synopsesData[movie.shelf_id] in .modal-synopsis
  → user input (debounced 150 ms) / tag toggle / sort change
  → update state → re-derive → re-render
```

Single source of state is kept in `app.js`; rendering is a pure function of that state. No
framework is required because the dataset is small (hundreds to low thousands of rows) and the UI has
few interactions.

### 4.5 Behaviour specification

* **Search:** case-insensitive, accent-insensitive substring matching across `original_title`,
  `greek_title`, `director`, `actors`, `tags`, `shelf_id`, `imdb_id`, and year. Both the query and
  searchable fields pass through `normalizeText()`, which uses
  `.normalize("NFD").replace(/[\u0300-\u036f]/g, "")` and lowercasing, so "Francois" matches
  "François" and unaccented Greek matches accented Greek.
* **Default order:** when the search query is empty (including whitespace-only input), the filtered
  result set is copied and shuffled with a Fisher-Yates shuffle before rendering. This randomizes
  both the initial view and every cleared search while preserving active tag filters.
* **Genre interactions:** card tags render as clickable badges. Clicking a badge or choosing a genre
  from the header `<select>` sets the search input, updates `?search=`, and applies filters
  immediately. The dropdown is populated from all unique tags/genres in the loaded catalogue.
* **URL search persistence:** on load, a `?search=` parameter populates the input and is applied once
  the catalogue is fetched. Typing updates the parameter with `history.replaceState`; clearing the
  input removes it. Unrelated query parameters are preserved.
* **Tag filters:** multi-select chips. Selecting several tags narrows results (AND semantics), which
  matches the physical meaning of a film having multiple attributes.
* **Sorting:** title (A–Z), year (newest/oldest), shelf ID.
* **Grid density:** `#moviesGrid` starts with `.small-grid`; the header button toggles between small
  (`minmax(130px, 1fr)`) and large (`minmax(200px, 1fr)`) layouts. `aria-pressed` and the accessible
  label are synchronised with the active class on load and after each toggle.
* **Modal metadata:** the shelf location is labelled "List No."; when `imdb_id` exists, a
  "Προβολή στο IMDb" link opens `https://www.imdb.com/title/{imdb_id}/` in a new tab.
* **Modal layout:** the poster is top-aligned in the flex row and never stretches; `.modal-details`
  scrolls independently at `max-height: 70vh` (55vh on mobile) so long synopses stay inside the modal.
* **Card content:** poster, title (Greek title preferred with original fallback), year, director,
  tags, shelf ID.
* **Empty state:** explicit message plus a “clear filters” action.
* **Result count:** live count, e.g. “123 of 480 films”.
* **URL state:** search text is mirrored to `?search=`, restored on load, and removed when the input
  is cleared. Tag-filter URL persistence remains planned for `?tags=`.
* **Branding:** the header uses `src/images/logo.png` and links it to `./`, so clicking the logo performs a full
  navigation that drops the query string and clears the search. The page favicon and Apple touch icon
  are loaded from `src/images/favicon.png`.
* **Excel export:** the header “Εξαγωγή Excel” button (`#exportExcelBtn`) generates a native `.xlsx`
  file (`Film-O-List_YYYY-MM-DD.xlsx`) entirely client-side via `src/js/export_xlsx.js` (no third-party
  scripts), containing the entire catalogue sorted naturally by `shelf_id` with columns: `List No.`,
  `Title`, `Director`, `Greek Title`, `Actors`, `Year`, `Duration (min)`, `Genres`, `Subgenres`,
  `Tags`, `IMDb ID`, `IMDb URL`, `TMDB ID`, and `Date Added`, plus a frozen styled header row and
  auto-filter.
* **Accessibility:** keyboard-operable filters, visible focus rings, `alt` text, `aria-pressed` on
  toggles, sufficient contrast.
* **Performance:** `loading="lazy"` and `decoding="async"` on posters; one initial JSON request (the
  synopsis file is deferred until the first modal open); no runtime dependencies; render via
  `DocumentFragment`.

### 4.6 Failure handling

* Fetch failure → visible error state with a retry button.
* Invalid JSON or non-array payload → error state; log to console.
* Synopses fetch failure → the modal shows a load error and the next modal open retries.
* Missing `poster_url` → local placeholder graphic, unchanged card dimensions.
* GitHub Pages propagation delay after a Phase 3 commit → cache-busted refetch and user messaging.

---

## 5. Phase 3 — Serverless Movie Addition

### 5.1 Purpose

Allow adding a film without a traditional backend through two serverless paths:

1. **Browser add page:** search TMDB, construct the entry, and commit through the GitHub Contents API
   with a Personal Access Token (PAT) (sections 5.2–5.8).
2. **GitHub Actions management:** trigger `manage_movie.yml` with an action (`add`, `modify`, or
   `delete`) plus an IMDb ID and, when needed, a list number. `add` performs the full TMDB/AI
   ingestion; `modify` changes `shelf_id` and moves the synopsis key; `delete` removes both records
   (section 5.10).

### 5.2 Hidden route

`/add/` is a real static page (`add/index.html`) and is not linked from the public UI. Because
GitHub Pages cannot rewrite `/add` to an SPA shell, a physical page is simpler and more reliable
than hash-routing tricks or a custom `404.html` redirect.

### 5.3 Authentication model

* The user pastes a **fine-grained GitHub PAT** into the add page.
* Token permissions: **Contents: Read and write**, limited to the single Films repository.
* The token is kept in `sessionStorage` only, so it disappears when the tab closes. A “Forget token”
  button clears it immediately.
* The token is never committed, logged, or sent anywhere except `api.github.com`.
* This is acceptable for a personal, single-user tool on a public static site, but it is **not** a
  multi-user auth system: any XSS on the origin could read the token. The app therefore ships no
  third-party scripts and avoids injecting untrusted HTML.

### 5.4 Add flow

```text
1. User enters PAT (sessionStorage).
2. User searches TMDB: GET /3/search/movie?query=...&language=el-GR
3. User selects a result.
4. Client builds:
     - lite entry (no synopsis):
         { shelf_id, original_title, director, actors, year, tags,
           imdb_id, tmdb_id, greek_title, duration_minutes, poster_url }
     - synopsis text for synopses.json
   - tags / shelf_id entered manually in the form (Excel colours are unavailable here)
   - IMDb ID can come from TMDB external IDs or user input
5. GET /repos/{owner}/{repo}/contents/data/movies_lite.json
   GET /repos/{owner}/{repo}/contents/data/synopses.json
     Accept: application/vnd.github+json
     Authorization: Bearer <PAT>
   → each response includes base64 `content` and `sha`
6. Decode base64 (UTF-8 safe) → JSON.parse for both files
7. Duplicate check by tmdb_id / imdb_id → abort with a clear message if found
8. Append the entry to the lite array; set synopses[shelf_id] = synopsis
   → JSON.stringify(...) without spacing → base64 encode both files
9. PUT both files to their Contents API paths with their own `sha` and `branch`
10. On 409/422 sha conflict: refetch the affected file, re-apply, retry (max 3)
11. On success: show commit URLs and refetch the library with cache-busting
```

### 5.5 Repository configuration

The add page needs the repository owner, name, and branch. These are non-secret constants in a small
`src/js/config.js` (or derived from `window.location` when hosted at
`https://<owner>.github.io/<repo>/`). Keeping them explicit avoids ambiguity when the site is served
from a custom domain.

### 5.6 Concurrency and consistency

The Contents API is not a transactional database. Two concurrent additions can race; each file's
`sha` precondition makes a conflicting write fail rather than silently overwrite. The retry loop
re-reads the affected latest file, re-applies the change, and retries. Duplicate checks are repeated
after each refetch. Because the two files are committed separately, a partial write is possible
(catalogue updated, synopsis write failed); the UI reports which file needs retrying and re-runs only
the failed PUT.

### 5.7 Post-commit propagation

A commit does not update GitHub Pages instantly. After a successful PUT:

1. poll the Contents API (or use the returned commit SHAs) until both remote blobs reflect the new
   content;
2. fetch `data/movies_lite.json?v=<commit-sha>` and `data/synopses.json?v=<commit-sha>` to bypass
   caches;
3. if Pages has not deployed yet, show “Saved to GitHub — deployment may take a moment” and retry.

### 5.8 Failure modes

| Condition | Handling |
| --- | --- |
| Missing/invalid PAT (`401`) | Prompt to re-enter token; do not clear the form data. |
| Insufficient scope (`403`) | Explain the required fine-grained `Contents: Read and write` permission. |
| File not found (`404`) | Check owner/repo/branch configuration. |
| SHA conflict (`409` / `422`) | Refetch, re-apply, retry up to 3 times. |
| GitHub rate limit (`403` with rate-limit headers) | Show reset time; authenticated limit is 5,000 req/hour. |
| TMDB rate limit (`429`) | Backoff and retry; debounce searches. |
| Duplicate film | Abort before writing and highlight the existing entry. |
| Network failure | Keep user input; offer retry. |

### 5.9 Browser vs GitHub Actions

The browser Contents API path is optimized for interactive, single-user use; it requires a PAT in
`sessionStorage` but avoids workflow latency. The GitHub Actions path moves credentials to repository
secrets and produces an auditable workflow run, at the cost of dispatch and runner latency. Both paths
write the same minified JSON files and preserve GitHub history; the Action is the recommended
"backend" ingestion path when the user does not want to expose a PAT to the browser.

### 5.10 GitHub Actions movie management pipeline

[`scripts/manage_movie.py`](../scripts/manage_movie.py) and
[`.github/workflows/manage_movie.yml`](../.github/workflows/manage_movie.yml) provide a serverless
management path with no browser credential exposure.

Workflow inputs:
- `action` — required choice: `add`, `modify`, or `delete`.
- `imdb_id` — required; one or more comma-separated IMDb IDs such as `tt0111161,tt0068646`.
- `list_no` — one or more comma-separated shelf IDs; the count must match `imdb_id` for
  `add`/`modify`, and the value is optional/ignored for `delete`.

Flow:
1. `workflow_dispatch` starts on `ubuntu-latest` with `permissions: contents: write`.
2. `actions/checkout@v4` and `actions/setup-python@v5` (Python 3.11) prepare the runner.
3. `pip install -r scripts/requirements.txt` installs the shared dependencies (`openpyxl`, `requests`,
   `python-dotenv`, and `openai`).
4. The script loads `TMDB_API_KEY`, `AI_API_KEY`, `AI_BASE_URL`, and `AI_MODEL` from repository
   secrets mapped into the step environment.

Batch processing:
- The script splits both inputs on commas and validates that `add`/`modify` receive one `list_no` per
  `imdb_id`.
- The catalogue and synopsis files are loaded **once at the start** and saved **once at the end**,
  even when several movies are processed. This avoids repeated writes and reduces Git push conflicts
  in a single Actions run.
- Items are processed sequentially in the supplied order.

Action behavior:
- **add:** resolve `tmdb_id`; fetch Greek (`el-GR`) and English (`en-US`) details plus `en-US`
  credits; translate a missing Greek overview through the BYOK client; build the object with
  `date_added` and `tags` from the English genre list; insert it at index 0; write its synopsis under
  `list_no`. `greek_title` comes from the Greek response, while `original_title` always comes from
  the English response, ensuring Latin titles such as "Mimino" instead of Cyrillic/native-script
  values.
- **modify:** find the movie by `imdb_id`, replace its `shelf_id` with `list_no`, and move the
  synopsis value from the old key to the new key (no-op when the keys match).
- **delete:** find the movie by `imdb_id`, remove it from the catalogue, and remove the synopsis entry
  for its `shelf_id`.

All actions rewrite both JSON files minified once at the end. Duplicate `imdb_id`, `tmdb_id`, or
`shelf_id` (`list_no`) records block `add` before writing (and the AppleScript launcher also checks
for duplicate `shelf_id` values before dispatching, notifying the user in Greek). The workflow
commit message is `<action> movie via UI: <imdb_id>`.

A macOS AppleScript helper ([`applescript/manage_films.applescript`](../applescript/manage_films.applescript))
reads `GITHUB_TOKEN` and `GITHUB_REPO` from `~/Documents/Github_projects/Films/.env` using a Python
`.env` parser that strips whitespace/CRLF and normalizes `GITHUB_REPO`. All logic lives inside
handlers (`on run` / `on logLine`) so variables stay local and AppleScript does not rewrite
`main.scpt` inside an exported `.app` bundle on exit (which would otherwise invalidate its code
signature, re-trigger macOS `Documents` permission prompts, and persist the token on disk). During
execution, the script displays a native macOS progress window with a Stop button, records the
previous run ID before dispatching `manage_movie.yml` via `workflow_dispatch`, polls run status and
active job step with bounded timeouts (failing fast on HTTP/API errors instead of spinning), sends
live step notifications, writes timestamped logs to `~/Library/Logs/Film-O-List.log`, and fetches
the job log summary on both success and failure from `/actions/jobs/{job_id}/logs` using a custom
`urllib.request.HTTPRedirectHandler` that strips `Authorization` and `Accept` headers before
following GitHub's 302 redirect to Azure Blob Storage.

---

## 6. Technology Decisions

| Layer | Choice | Rationale | Alternatives considered |
| --- | --- | --- | --- |
| Ingestion | **Python + `openpyxl` + `requests`** | `openpyxl` exposes cell fills and hyperlinks; Python is ideal for a one-off data pipeline. | Node.js + `exceljs`; manual CSV export loses colours. |
| Metadata | **TMDB API** | Good coverage, localised Greek titles/synopses, full cast credits, reliable poster CDN, generous free tier. | OMDb (weaker images), IMDb scraping (fragile, ToS issues). |
| Translation | **OpenAI-compatible AI endpoint (BYOK)** | `AI_API_KEY` / `AI_BASE_URL` / `AI_MODEL` support cloud models, gateways, or local interfaces; used only for missing synopses. | `deep-translator` / Google Translate; manual translation; English-only synopsis. |
| Database | **Two flat minified JSON files (`movies_lite.json` + `synopses.json`) committed to the repo** | Smaller initial payload because synopses are deferred, still readable and diffable, no DB hosting. | Single `movies.json` (large initial download), SQLite/WASM (overkill), Firebase/Supabase (backend dependency). |
| Frontend | **Vanilla HTML/CSS/JS** | Tiny dataset and simple interactions; no build step; fast first load; easy to audit. | React/Vue (unnecessary weight), Astro (build step). |
| Hosting | **GitHub Pages** | Free, HTTPS, same origin as the repository and API workflow, zero config for static files. | Netlify/Cloudflare Pages (extra account), S3 (cost/config). |
| Writes | **GitHub Contents API + fine-grained PAT; GitHub Actions `workflow_dispatch`** | Two serverless write paths: interactive browser commits and secret-backed Action ingestion, both with versioned history. | Serverless function with token (extra backend), manual local commits. |
| Images | **TMDB image CDN (`image.tmdb.org`)** | No image hosting or storage cost; responsive sizes available. | Repo-stored images (repo bloat), third-party image host. |

---

## 7. Repository Structure

```text
Film-O-List/
├── .github/
│   └── workflows/
│       └── manage_movie.yml     # add/modify/delete workflow_dispatch
├── applescript/
│   └── manage_films.applescript # macOS launcher for manage_movie.yml with failure log viewer
├── .gitignore
├── requirements.txt             # local dependencies
├── docs/
│   ├── architecture.md          # this document
│   └── TODO.md                  # phased implementation checklist
├── scripts/
│   ├── manage_movie.py          # add/modify/delete catalogue management
│   ├── excel_to_tmdb.py         # Phase 1 full migration script
│   ├── patch_credits.py         # actor/director credit repair
│   ├── patch_genres.py          # backfill TMDB genres into tags
│   ├── patch_synopses_ai.py     # BYOK AI synopsis translation
│   ├── backfill_imdb_ids.py     # TMDB title/year/director IMDb backfill
│   └── requirements.txt         # dependencies used by GitHub Actions
├── src/
│   ├── css/                     # frontend styles
│   ├── images/                  # frontend image assets (logo.png, favicon.png)
│   └── js/                      # frontend logic (app.js, export_xlsx.js)
├── data/
│   ├── all_movies.xlsx          # private source workbook (local)
│   ├── movies_lite.json         # generated catalogue, minified (committed)
│   ├── synopses.json            # generated synopsis map, minified (committed)
│   └── movies.json              # legacy combined export (superseded)
├── add/                         # Phase 3 hidden add page (planned)
├── index.html                   # Phase 2 app shell
└── .films/                      # Python virtual environment (gitignored)
```

---

## 8. Development Environment

* Windows 11, default shell `cmd.exe`.
* Python virtual environment: `.films/` at the repository root, gitignored.
  * Activate: `.films\Scripts\activate`
* Local dependencies are in [`requirements.txt`](../requirements.txt); the GitHub Action installs
  [`scripts/requirements.txt`](../scripts/requirements.txt).
* Install locally with `.films\Scripts\pip.exe install -r requirements.txt` (see
  [`commands.md`](commands.md)).
* Run targeted repairs with `.films\Scripts\python.exe scripts\patch_credits.py` and
  `.films\Scripts\python.exe scripts\patch_synopses_ai.py`.
* Manage movies locally with
  `.films\Scripts\python.exe scripts\manage_movie.py --action add --imdb_id tt0111161 --list_no A123`
  (use `modify` or `delete` for the other actions).
* Environment variables: `TMDB_API_KEY` for TMDB, plus `AI_API_KEY`, `AI_BASE_URL`, and `AI_MODEL`
  for the BYOK translation client. For GitHub Actions, store them as repository secrets;
  `AI_BASE_URL` is optional.

---

## 9. Security and Privacy Summary

* Private Excel workbooks stay out of version control; ensure `.gitignore` covers the exact source
  filename (`data/all_movies.xlsx` is the current input to the migration script).
* The TMDB API key must not be committed; use `.env` (also gitignored) locally and repository secrets
  in GitHub Actions.
* `patch_synopses_ai.py` and the `add` action in `manage_movie.py` send English synopsis text to the
  AI endpoint configured by `AI_BASE_URL`. Use a trusted provider or local interface, and keep
  `AI_API_KEY` out of version control.
* The Manage Movie workflow uses repository secrets and the built-in `GITHUB_TOKEN` with
  `contents: write`; no PAT is exposed to the browser for this path.
* The browser PAT path remains user-supplied at runtime, held only in `sessionStorage`, scoped to one
  repo, and never stored in the repository or sent to third parties.
* The app loads no third-party scripts, reducing XSS surface.
* All traffic uses HTTPS (GitHub Pages, TMDB, GitHub API).
* The published catalogue is public by design; private fields such as shelf locations are included
  intentionally.

---

## 10. Roadmap

| Phase | Deliverable | Definition of done |
| --- | --- | --- |
| **1** | Migration tool + `data/movies_lite.json` + `data/synopses.json` | Running the script on the real workbook produces valid, deduplicated, minified catalogue and synopsis files; unmatched films are reported, and the credit/AI patch scripts repair legacy names and missing synopses. |
| **2** | Static library on GitHub Pages | The grid loads, search and tag filters update instantly, synopses lazy-load on first modal open, and the site works on mobile. |
| **3** | Hidden `/add/` page + Manage Movie Action | A film can be added, modified, or deleted from the browser or through the `manage_movie` GitHub Action, committing both JSON files without a backend. |

See [`TODO.md`](TODO.md) for the actionable checklist.
