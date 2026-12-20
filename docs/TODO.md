# Film-O-List — TODO

Actionable checklist for the three-phase build. Items are ordered so that each phase unblocks the
next. Update this file as work lands; see [`architecture.md`](architecture.md) for design details.

---

## Phase 0 — Project Foundations

- [x] Create `docs/` documentation folder
- [x] Write [`architecture.md`](architecture.md) covering the 3-phase design
- [x] Write this `TODO.md` checklist
- [x] Create `scripts/`, `src/`, and `data/` directories
- [x] Add `.gitignore` for `.films/`, `__pycache__/`, and private Excel workbooks (`data/*.xlsx`)
- [x] Confirm `.gitignore` covers the current migration input (`data/all_movies.xlsx`)
- [ ] Create/verify the `.films/` virtual environment
- [x] Add [`requirements.txt`](../requirements.txt) (`openpyxl`, `requests`, `python-dotenv`, `openai`)
- [ ] Add `.env.example` with `TMDB_API_KEY=`, `AI_API_KEY=`, `AI_BASE_URL=`, and `AI_MODEL=`
- [ ] Add a root `README.md` (project summary, setup, run commands)
- [ ] Initialize the Git repository (`git init`) and confirm the remote/default branch (`main`)
- [ ] Decide and add a license

---

## Phase 1 — Data Migration (Python)

### Script setup
- [x] Migration script exists at [`scripts/excel_to_tmdb.py`](../scripts/excel_to_tmdb.py)
- [x] Move/refactor the prototype into `scripts/excel_to_tmdb.py`
- [ ] Load `TMDB_API_KEY` from the environment instead of hardcoding it
- [ ] Make paths configurable via CLI arguments (`--input`, `--output`)
- [ ] Keep module import side-effect free; expose a `main()` entry point

### Workbook parsing
- [ ] Inspect the real `data/all_movies.xlsx` and confirm columns, header row, and `Alphanumeric` sheet
- [ ] Read `shelf_id` (column A) without dropping leading zeros
- [ ] Read title (column C), director (D), actors (E), year (F)
- [ ] Skip empty/header rows reliably
- [ ] Extract hyperlink and parse IMDb ID with `tt\d{7,8}`
- [ ] Read cell fill colour robustly (ARGB normalisation; handle theme/indexed and `FFFFFFFF`/`00000000`)
- [ ] Finalise the colour → tag mapping and update the table in [`architecture.md`](architecture.md)
- [x] Remove the `VHS Rip` tag mapping from `COLOR_TO_TAGS`
- [x] Remove the 11 existing `VHS Rip` tags from `data/movies_lite.json`
- [ ] Support multiple tags per colour if the workbook requires it

### TMDB enrichment
- [x] Implement IMDb lookup via `/3/find/{imdb_id}` (`external_source=imdb_id`, `language=el-GR`)
- [x] Implement fallback search via `/3/search/movie` with title + `primary_release_year`
- [x] Request and store `greek_title`, `duration_minutes`, and `overview` (exported to `synopses.json`)
- [x] Build `poster_url` at `w500`
- [ ] Add retry with backoff for `429`/`5xx` and honour `Retry-After`
- [ ] Add a request timeout and clear error handling
- [x] Respect TMDB rate limits (keep the inter-request delay)
- [ ] Cache TMDB responses locally during development to avoid re-fetching
- [x] Fetch `append_to_response=credits` and use the first 4 TMDB cast full names, falling back to Excel only when cast is empty
- [x] Extract `en-US` genres into the `tags` array for newly managed movies
- [x] Leave missing Greek overviews empty in the exporter for the BYOK AI synopsis patcher

### Output quality
- [ ] Define and validate the JSON schema from [`architecture.md`](architecture.md) §3.6
- [ ] Deduplicate by `tmdb_id`, then `imdb_id`, then normalised title + year
- [ ] Handle films not found on TMDB without aborting the run
- [ ] Log a summary: processed, matched, unmatched, skipped, duplicates
- [x] Write `data/movies_lite.json` and `data/synopses.json` as UTF-8, minified output
- [ ] Add a small test workbook fixture and unit tests for colour mapping and IMDb parsing
- [ ] Run a full migration against the real workbook
- [ ] Manually spot-check 10–20 entries (posters, titles, tags, shelf IDs)
- [ ] Investigate duplicate `shelf_id` values in the workbook (24 collisions in the current export) so the synopsis map is lossless
- [x] Create [`scripts/backfill_imdb_ids.py`](../scripts/backfill_imdb_ids.py) with TMDB title/year/director validation
- [ ] Run the IMDb backfill for the 1,259 missing IDs and review [`imdb_backfill_report.md`](imdb_backfill_report.md) for unmatched titles
- [ ] Commit the generated `data/movies_lite.json` and `data/synopses.json`

### Payload optimization
- [x] Split the export into `data/movies_lite.json` (catalogue, no synopsis) and `data/synopses.json` (`shelf_id` → synopsis)
- [x] Minify both files with `json.dump(..., separators=(',', ':'))`
- [x] Generate the initial split from the existing `data/movies.json` (3.45 MB → 1.13 MB catalogue + 1.75 MB deferred synopses)
- [x] Switch the initial frontend fetch to `data/movies_lite.json`
- [x] Lazy-load `data/synopses.json` on first modal open, showing “Φόρτωση σύνοψης...” while it loads
- [x] Document the split data model and lazy-loading strategy in [`architecture.md`](architecture.md)

### Incremental patching
- [x] Remove the obsolete `scripts/patch_existing_json.py`
- [x] Create [`scripts/patch_credits.py`](../scripts/patch_credits.py) for actor/director credit repair
- [x] Flag movies with periods, commas, or Greek characters in `actors`/`director`
- [x] Request credits with `language=en-US` so cast and crew names stay in Latin characters
- [x] Update actors from the first 4 TMDB cast names and director from the first `Director` crew member
- [x] Progressively save `movies_lite.json` every 25 flagged records
- [x] Create [`scripts/patch_synopses_ai.py`](../scripts/patch_synopses_ai.py) for missing synopses
- [x] Configure the BYOK client with `AI_API_KEY`, `AI_BASE_URL`, and `AI_MODEL`
- [x] Translate English TMDB overviews with the required Greek-translation system prompt
- [x] Progressively save `synopses.json` every 25 records
- [x] Create [`scripts/patch_genres.py`](../scripts/patch_genres.py) to backfill empty `tags`
- [x] Create [`scripts/patch_posters.py`](../scripts/patch_posters.py) to backfill missing `poster_url` values for movies with an `imdb_id`
- [x] Create [`scripts/patch_durations.py`](../scripts/patch_durations.py) to backfill missing `duration_minutes` for movies with an `imdb_id`
- [x] Create [`scripts/patch_incomplete_credits.py`](../scripts/patch_incomplete_credits.py) to fix incomplete actor/director credits listed in `temp/incomplete_credits.json`
- [x] Create [`scripts/enrich_genres_subgenres.py`](../scripts/enrich_genres_subgenres.py) to enrich movies with official TMDB `genres` and curated `subgenres` into `movies_enriched.json`
- [x] Create [`scripts/find_duplicates.py`](../scripts/find_duplicates.py) to detect duplicate movies and export them to `temp/duplicates.csv`
- [x] Document both workflows in [`architecture.md`](architecture.md) §3.8–3.9 and genre/poster/duration/credit/duplicate scripts in §3.10–3.16
- [ ] Run the credit, AI synopsis, and genre patchers against the real data and spot-check updated records

---

## Phase 2 — Frontend Application (Vanilla JS on GitHub Pages)

### Structure and data loading
- [ ] Create the root `index.html` app shell
- [ ] Create `src/css/styles.css`
- [ ] Create `src/js/app.js` (bootstrap and state)
- [ ] Create `src/js/data.js` (fetch + validation)
- [ ] Create `src/js/filters.js` (search + tag predicates)
- [ ] Create `src/js/render.js` (card rendering)
- [ ] Fetch `data/movies_lite.json` relative to the page and lazy-load `data/synopses.json` in the modal
- [ ] Show loading, error, and retry states
- [ ] Validate that the payload is a JSON array

### UI and behaviour
- [ ] Responsive movie grid (auto-fill cards)
- [ ] Movie cards: poster, title, year, director, tags, shelf ID
- [ ] Poster placeholder for missing/failed images
- [ ] Instant search with 300 ms debounce across title/director/actors
- [x] Accent-insensitive search normalization (NFD accent stripping + lowercase)
- [x] Fisher-Yates randomized default order when the search query is empty
- [ ] Tag filter chips with multi-select AND semantics
- [ ] Sort controls: title, year (newest/oldest), shelf
- [ ] Live result count (“X of Y films”)
- [ ] Empty state with “clear filters”
- [ ] Keyboard accessibility, visible focus, `aria-pressed` toggles, `alt` text
- [ ] Mirror tag filters to URL (`?tags=`) with `history.replaceState`
- [ ] Lazy-load posters (`loading="lazy"`, `decoding="async"`)

### UI enhancements
- [x] Render clickable tag badges and a genre dropdown; include tags in normalized search
- [x] Include List No. (`shelf_id`) and IMDb ID (`imdb_id`) in normalized search
- [x] Replace the header text logo with `src/images/logo.png` and link it to a query-free page reload
- [x] Move `logo.png` and `favicon.png` into `src/images/`, optimize `favicon.png` (192×192), and wire up the page favicon in `index.html`
- [x] Persist the search query as `?search=` and restore it on page load
- [x] Remove `?search=` when the search input is cleared while preserving other parameters
- [x] Rename the application to Film-O-List in the page title and header
- [x] Align the modal poster to the top and add an independently scrolling details/synopsis area (70vh desktop, 55vh mobile)
- [x] Enable `.small-grid` by default and synchronise the toggle’s `aria-pressed` state on load
- [x] Change the modal shelf label to “List No.” and add an IMDb link when `imdb_id` exists
- [x] Display `IMDb ID` (`movie.imdb_id || '-'`) in the movie details modal
- [x] Display clickable `genres` and `subgenres` pill badges in the movie details modal and include them in search/filtering
- [x] Add the header “Μικρές / Μεγάλες Αφίσες” toggle and `.small-grid` styles

### Hosting and verification
- [ ] Configure GitHub Pages to serve from `main` / root
- [ ] Verify `/`, `/add/`, `/data/movies_lite.json`, and `/data/synopses.json` resolve correctly
- [ ] Cache-busting strategy for updated JSON (e.g. `?v=`)
- [ ] Test on mobile viewport and a narrow desktop window
- [ ] Test with missing posters and an empty filter result
- [ ] Document the deployment steps in [`architecture.md`](architecture.md)

---

## Phase 3 — Serverless Movie Addition

### GitHub Actions movie management
- [x] Rename `scripts/add_movie.py` to [`scripts/manage_movie.py`](../scripts/manage_movie.py)
- [x] Add required `--action` choice (`add`, `modify`, `delete`) and make `--list_no` optional
- [x] Accept comma-separated `--imdb_id`/`--list_no` values and process them sequentially
- [x] Load both JSON files once at batch start and save once at the end
- [x] Preserve the full TMDB/AI add flow with insertion at index 0 and `date_added`
- [x] Always fetch `en-US` details and use the English `title` for `original_title`
- [x] Keep `greek_title` sourced from the `el-GR` details response
- [x] Implement `modify` to update `shelf_id` and move the synopsis key
- [x] Implement `delete` to remove the movie and its synopsis entry
- [x] Rename the workflow to [`.github/workflows/manage_movie.yml`](../.github/workflows/manage_movie.yml)
- [x] Add the required `action` dispatch input and optional `list_no`
- [x] Update the commit message to `<action> movie via UI: <imdb_id>`
- [x] Document all three actions and batch behavior in [`architecture.md`](architecture.md) §5.10
- [x] Fix GitHub Actions failure log retrieval in [`applescript/manage_films.applescript`](../applescript/manage_films.applescript) by stripping `Authorization` and `Accept` headers on the 302 redirect to Azure Blob Storage
- [x] Wrap [`applescript/manage_films.applescript`](../applescript/manage_films.applescript) in `on run ... end run` so exported `.app` bundles stay stateless (preserving macOS Documents permission and not persisting `GITHUB_TOKEN` in `main.scpt`), and parse `~/Documents/Github_projects/Films/.env` safely via Python to strip whitespace/CRLF and normalize `GITHUB_REPO`
- [x] Add a cancellable macOS progress window (`progress total steps`), live workflow/step notifications, fail-fast HTTP/network error reporting, success+failure job log summaries, and local logging (`~/Library/Logs/Film-O-List.log`) to [`applescript/manage_films.applescript`](../applescript/manage_films.applescript)
- [x] Prevent adding a movie with an already-used List No. (`shelf_id`) in both [`applescript/manage_films.applescript`](../applescript/manage_films.applescript) (with Greek notification/alert before dispatch) and [`scripts/manage_movie.py`](../scripts/manage_movie.py)
- [ ] Configure repository secrets `TMDB_API_KEY`, `AI_API_KEY`, `AI_BASE_URL`, and `AI_MODEL`
- [ ] Test add, modify, and delete through the workflow and verify each commit

### Hidden add page
- [ ] Create `add/index.html` (not linked from the public UI)
- [ ] Reuse `src/` styles and modules where practical
- [ ] Resolve data paths relative to the page (`../data/movies_lite.json`, `../data/synopses.json`)
- [ ] Add `src/js/config.js` with repo owner, name, and branch

### Authentication
- [ ] PAT input form with clear scope instructions
- [ ] Persist the token in `sessionStorage` only
- [ ] “Forget token” button
- [ ] Never log or display the token after entry

### TMDB search and entry form
- [ ] Search input calling `/3/search/movie?language=el-GR`
- [ ] Debounce searches and show loading/empty/error states
- [ ] Display result list with poster, title, year, overview
- [ ] Select a result and preview it
- [ ] Fetch external IDs to populate `imdb_id` when available
- [ ] Manual fields: `shelf_id`, tags, director, actors, year
- [ ] Build an entry matching the Phase 1 schema exactly

### GitHub Contents API write
- [ ] GET `data/movies_lite.json` and `data/synopses.json` with `Accept: application/vnd.github+json` and bearer token
- [ ] Decode both base64 payloads safely as UTF-8
- [ ] Parse both JSON files and check for duplicates (`tmdb_id`, `imdb_id`)
- [ ] Append the catalogue entry and set `synopses[shelf_id]`, then re-encode both as minified base64
- [ ] PUT both files with their own `message`, `content`, `sha`, and `branch`
- [ ] Handle `409`/`422` SHA conflicts with refetch + retry (max 3)
- [ ] Handle `401`, `403`, `404`, and rate-limit responses with actionable messages
- [ ] Show the resulting commit URL on success
- [ ] Refetch the library with cache-busting after the commit
- [ ] Handle GitHub Pages deployment delay (poll/retry messaging)

### Security and validation
- [ ] Confirm the PAT requires only fine-grained `Contents: Read and write`
- [ ] Verify no secrets are committed; re-check `.gitignore`
- [ ] Sanitise all user/TMDB text before inserting into the DOM (`textContent`, no `innerHTML`)
- [ ] Add a confirmation step before committing
- [ ] End-to-end test: add one film, verify the commit, verify it appears in the grid
- [ ] Document the browser add flow and its limitations in [`architecture.md`](architecture.md)

---

## Cross-Cutting

- [ ] Keep [`TODO.md`](TODO.md) and [`architecture.md`](architecture.md) in sync with every feature/refactor
- [ ] Review the repo for accidental secrets (TMDB key, PAT) before each push
- [ ] Confirm `data/movies_lite.json` and `data/synopses.json` remain committed while private workbooks stay ignored
- [ ] Occasional dependency update review for Phase 1

---

## Backlog & Feature Requests

### Frontend UI & UX
- [ ] Show detailed error messages in the error/dialogue box (instead of a generic failure message) to make debugging easier
- [x] Add a "Recently Added" button/view to display recently added movies sorted from newest to oldest (`date_added`, with full `YYYY-MM-DDTHH:MM:SS` timestamp in `manage_movie.py`)
- [ ] Evaluate whether to keep `date_added` in a separate JSON file or continue storing it on entries in `data/movies_lite.json`
- [x] When a genre is selected from `#genreSelect`, show a removable chip/button next to it with the genre name and an `×` button to clear that genre filter
- [x] Add an "Export to Excel" (`.xlsx`) feature for the movie list (header button + zero-dependency Vanilla JS OOXML generator in `src/js/export_xlsx.js`)

### Data Cleanup & Enrichment Scripts
- [ ] Audit all existing movies and generate a per-movie report of missing fields (`imdb_id`, `poster_url`, `synopsis`, genres, subgenres), then backfill missing posters and synopses (e.g., *Mission: Impossible*, *Gorillas in the Mist*)
- [ ] Find and remove or merge duplicate entries in `data/movies_lite.json` (εύρεση διπλοεγγραφών)
- [ ] Fetch/enrich movie subgenres (e.g., `dark comedy`) from TMDB keywords or community-given tags, and support subgenres for newly added movies
- [ ] Write a script to clean up existing non-Latin titles and store three distinct title fields: TMDB original title (e.g., `Amici miei`, `Мимино`), international English title, and `greek_title`; apply the same convention for new additions

### Infrastructure & Hosting
- [ ] Evaluate hosting/storing the catalogue or exports on Google Drive instead of (or alongside) GitHub
