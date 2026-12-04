"""Find duplicate movie entries in data/movies_lite.json and export them to temp/duplicates.csv.

Groups duplicates using Union-Find across three keys:
1. Non-empty `imdb_id`
2. Non-null `tmdb_id`
3. Normalized `original_title` + `year`
"""

import argparse
import csv
import json
import re
import sys
import unicodedata
from collections import defaultdict
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(errors="replace")

BASE_DIR = Path(__file__).resolve().parent.parent
MOVIES_FILE = BASE_DIR / "data" / "movies_lite.json"
DEFAULT_OUTPUT_FILE = BASE_DIR / "temp" / "duplicates.csv"


def normalize_title(text):
    if not isinstance(text, str):
        return ""
    decomposed = unicodedata.normalize("NFD", text)
    stripped = "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")
    return re.sub(r"[^a-z0-9\u0370-\u03ff\u0400-\u04ff]+", " ", stripped.lower()).strip()


def find_duplicate_groups(movies):
    n = len(movies)
    parent = list(range(n))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    by_imdb = defaultdict(list)
    by_tmdb = defaultdict(list)
    by_title_year = defaultdict(list)

    for idx, movie in enumerate(movies):
        imdb_id = (movie.get("imdb_id") or "").strip()
        if imdb_id:
            by_imdb[imdb_id].append(idx)

        tmdb_id = movie.get("tmdb_id")
        if tmdb_id is not None and tmdb_id != "":
            by_tmdb[tmdb_id].append(idx)

        norm_title = normalize_title(movie.get("original_title") or "")
        year = movie.get("year")
        if norm_title:
            by_title_year[(norm_title, year)].append(idx)

    for bucket in (by_imdb, by_tmdb, by_title_year):
        for indices in bucket.values():
            if len(indices) > 1:
                first = indices[0]
                for other in indices[1:]:
                    union(first, other)

    components = defaultdict(list)
    for idx in range(n):
        components[find(idx)].append(idx)

    groups = []
    for indices in components.values():
        if len(indices) < 2:
            continue

        reasons = []
        imdbs = {(movies[i].get("imdb_id") or "").strip() for i in indices if (movies[i].get("imdb_id") or "").strip()}
        tmdbs = {movies[i].get("tmdb_id") for i in indices if movies[i].get("tmdb_id") not in (None, "")}
        ty_keys = {(normalize_title(movies[i].get("original_title") or ""), movies[i].get("year")) for i in indices}

        if len(imdbs) == 1 and sum(1 for i in indices if (movies[i].get("imdb_id") or "").strip()) > 1:
            reasons.append("imdb_id")
        if len(tmdbs) == 1 and sum(1 for i in indices if movies[i].get("tmdb_id") not in (None, "")) > 1:
            reasons.append("tmdb_id")
        if len(ty_keys) == 1:
            reasons.append("title+year")

        groups.append({
            "match_on": reasons or ["related"],
            "count": len(indices),
            "movies": [
                {
                    "shelf_id": movies[i].get("shelf_id"),
                    "original_title": movies[i].get("original_title"),
                    "greek_title": movies[i].get("greek_title"),
                    "imdb_id": movies[i].get("imdb_id"),
                    "year": movies[i].get("year"),
                }
                for i in indices
            ],
        })

    return groups


def main():
    parser = argparse.ArgumentParser(
        description="Find duplicate movies in data/movies_lite.json and write them to temp/duplicates.csv."
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT_FILE,
        help="Output CSV path (default: temp/duplicates.csv).",
    )
    args = parser.parse_args()

    try:
        with MOVIES_FILE.open(encoding="utf-8") as handle:
            movies = json.load(handle)
    except (OSError, json.JSONDecodeError) as exc:
        sys.exit(f"Failed to load {MOVIES_FILE}: {exc}")

    if not isinstance(movies, list):
        sys.exit(f"{MOVIES_FILE} must contain a JSON array.")

    groups = find_duplicate_groups(movies)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["group_id", "match_on", "imdb_id", "title", "year", "shelf_id"])
        for group_id, group in enumerate(groups, start=1):
            match_on = "+".join(group["match_on"])
            for movie in group["movies"]:
                title = movie.get("original_title") or movie.get("greek_title") or ""
                writer.writerow([
                    group_id,
                    match_on,
                    movie.get("imdb_id") or "",
                    title,
                    movie.get("year") if movie.get("year") is not None else "",
                    movie.get("shelf_id") or "",
                ])

    total_entries = sum(group["count"] for group in groups)
    print(f"Scanned {len(movies)} movies.")
    print(f"Found {len(groups)} duplicate groups ({total_entries} total entries).")
    print(f"Saved to {args.output}")


if __name__ == "__main__":
    main()
