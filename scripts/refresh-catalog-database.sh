#!/usr/bin/env bash
# Builds one catalog database release after its download, as described in
# docs/catalog-databases.md: convert, finish and check, compress and gate the size, sign the
# catalog entry. Stops on the first failed check. It never publishes: it prints the
# `gh release create` command and the catalog entry, so a person starts each release.
#
#   bash scripts/refresh-catalog-database.sh <lumbra|lichess|tcec|ajcorr> <release YYYY-MM> <work dir>
#   bash scripts/refresh-catalog-database.sh sign-catalog
#
# Inputs in <work dir>/src (downloaded by hand where the source requires a browser):
#   lumbra  LumbrasGigabase_OTB_Complete.7z (browser download, see the docs)
#   ajcorr  AJ-CORR-PGN-000.7z, AJ-CORR-PGN-001.7z, … (base and every update)
#   lichess downloaded by this script from database.lichess.org/broadcast/list.txt
#   tcec    downloaded by this script from the latest TCEC-Chess/tcecgames release
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RELEASE_REPO="felixabeck/chessriddle-studio"
KEY="$HOME/.local/share/chessfable/release.minisign.key"
KEY_PASSWORD_FILE="$HOME/.local/share/chessfable/release.minisign.password"
PUBLIC_KEY="$REPO/src-tauri/keys/release.minisign.pub"
MAX_ASSET_BYTES=2147483648

die() {
  echo "refresh-catalog-database: $*" >&2
  exit 1
}

# Signs <file> with the fork key and prints the whole Minisign signature text.
sign() {
  local file="$1"
  [ -r "$KEY" ] && [ -r "$KEY_PASSWORD_FILE" ] || die "signing key missing under ~/.local/share/chessfable"
  rm -f "$file.sig"
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$(cat "$KEY_PASSWORD_FILE")" \
    pnpm --dir "$REPO" exec tauri signer sign -f "$KEY" "$file" >/dev/null
  base64 -d "$file.sig" > "$file.minisig"
  minisign -V -q -p "$PUBLIC_KEY" -m "$file" -x "$file.minisig" || die "signature of $file does not verify"
  cat "$file.minisig"
}

if [ "${1:-}" = "sign-catalog" ]; then
  catalog="$REPO/src/catalogs/databases.json"
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  cp "$catalog" "$work/databases.json"
  # Written beside the copy first: a failed signature leaves the committed one intact.
  sign "$work/databases.json" > "$work/databases.json.new-minisig"
  mv "$work/databases.json.new-minisig" "$catalog.minisig"
  echo "signed $catalog"
  exit 0
fi

[ "$#" -eq 3 ] || die "usage: $0 <lumbra|lichess|tcec|ajcorr> <build YYYY-MM or YYYY-MM.N> <work dir> | sign-catalog"
SOURCE="$1"
# The build id: the source's release month, or `YYYY-MM.N` (N >= 2) for a re-issue of that month
# (plan 2026-12-18-catalog-same-game-cleanup). The month is what upstream calls the release and
# what the credit shows; the build id names the tag, the asset and Info.CatalogRelease.
RELEASE="$2"
WORK="$3"
[[ "$RELEASE" =~ ^[0-9]{4}-(0[1-9]|1[0-2])(\.([2-9]|[1-9][0-9]+))?$ ]] || die "build must be YYYY-MM or YYYY-MM.N (N >= 2), got $RELEASE"
MONTH="${RELEASE%%.*}"
EDITION=""
[ "$MONTH" = "$RELEASE" ] || EDITION="${RELEASE#*.}"
case "$WORK" in /*) ;; *) die "work dir must be an absolute path" ;; esac
for tool in curl zstd sqlite3 minisign jq; do
  command -v "$tool" >/dev/null || die "$tool is required"
done
mkdir -p "$WORK/src" "$WORK/pgn"

# Downloads <url> to <file> with up to five attempts (back-off 10, 20, 40, 80 s) through a
# .part file; an existing complete file is kept.
fetch() {
  local url="$1" file="$2" attempt delay=10
  [ -s "$file" ] && return 0
  for attempt in 1 2 3 4 5; do
    if curl --fail --location --silent --show-error -o "$file.part" "$url"; then
      mv "$file.part" "$file"
      return 0
    fi
    [ "$attempt" -eq 5 ] && break
    echo "download of $url failed (attempt $attempt), retrying in ${delay}s" >&2
    sleep "$delay"
    delay=$((delay * 2))
  done
  rm -f "$file.part"
  die "could not download $url"
}

KEEP_EVENTS=""
STRIP_COMMANDS=""
case "$SOURCE" in
  lumbra)
    TITLE="Lumbra's Gigabase"
    STEM="LumbrasGigabase"
    TAG="data-lumbra-$RELEASE"
    DESCRIPTION="Lumbra's Gigabase OTB, release $MONTH, by Michael Jansen (lumbrasgigabase.com), licensed CC BY-NC 4.0. Converted and cleaned by ChessRiddle Studio (duplicates and unusable games removed)."
    command -v 7z >/dev/null || die "7z is required"
    archive="$WORK/src/LumbrasGigabase_OTB_Complete.7z"
    [ -s "$archive" ] || die "download $archive in a browser first (docs/catalog-databases.md)"
    # Always again: a stopped 7z leaves a partly written PGN that looks like a finished one.
    7z x -y "$archive" -o"$WORK/pgn" >/dev/null
    mapfile -t PGNS < <(find "$WORK/pgn" -maxdepth 1 -type f -name '*.pgn' | LC_ALL=C sort)
    ;;
  lichess)
    TITLE="Lichess Broadcasts"
    STEM="LichessBroadcasts"
    TAG="data-lichess-broadcast-$RELEASE"
    DESCRIPTION="Lichess broadcast archive (database.lichess.org), every month up to $MONTH, licensed CC BY-SA 4.0. Converted and cleaned by ChessRiddle Studio (duplicates and unusable games removed), without the clock and eval annotations."
    # The [%clk]/[%eval] on every move would make the file three times its size.
    STRIP_COMMANDS=1
    fetch https://database.lichess.org/broadcast/list.txt "$WORK/src/list.txt.new"
    mv "$WORK/src/list.txt.new" "$WORK/src/list.txt"
    newest="$(head -n 1 "$WORK/src/list.txt" | sed -n 's/.*lichess_db_broadcast_\([0-9-]*\)\.pgn\.zst$/\1/p')"
    [ "$newest" = "$MONTH" ] || die "newest month in list.txt is $newest, not $MONTH"
    PGNS=()
    # list.txt is newest first; import oldest first. Upstream ends it without a newline, and tac
    # would then join the last two lines and drop the oldest month (f-20261218-07).
    [ -z "$(tail -c 1 "$WORK/src/list.txt")" ] || echo >> "$WORK/src/list.txt"
    while read -r url; do
      file="$WORK/src/$(basename "$url")"
      fetch "$url" "$file"
      zstd -t -q "$file" || { rm -f "$file"; die "$file is not a valid zstd file; deleted, run again"; }
      PGNS+=("$file")
      sleep 2
    done < <(tac "$WORK/src/list.txt")
    months="$(grep -c . "$WORK/src/list.txt")"
    [ "${#PGNS[@]}" -eq "$months" ] || die "list.txt names $months months, got ${#PGNS[@]} files"
    ;;
  tcec)
    TITLE="TCEC Engine Games"
    STEM="TCECEngineGames"
    TAG="data-tcec-$RELEASE"
    command -v unzip >/dev/null || die "unzip is required"
    meta="$(curl --fail --silent --show-error https://api.github.com/repos/TCEC-Chess/tcecgames/releases/latest)"
    tcec_tag="$(jq -r .tag_name <<<"$meta")"
    published="$(jq -r .published_at <<<"$meta" | cut -c1-7)"
    [ "$published" = "$MONTH" ] || die "latest TCEC release $tcec_tag was published in $published, not $MONTH"
    url="$(jq -r '.assets[] | select(.name == "TCEC-everything-compact.zip") | .browser_download_url' <<<"$meta")"
    [ -n "$url" ] || die "TCEC-everything-compact.zip is missing from release $tcec_tag"
    # Named after the release: every season's asset has the same name, and fetch keeps a file it has.
    zip="$WORK/src/TCEC-everything-compact-$tcec_tag.zip"
    fetch "$url" "$zip"
    unzip -o -q "$zip" TCEC-everything-compet-traditional.pgn -d "$WORK/pgn"
    PGNS=("$WORK/pgn/TCEC-everything-compet-traditional.pgn")
    KEEP_EVENTS=$'Superfinal\nDivision P'
    DESCRIPTION="TCEC Superfinal and Premier Division games, standard chess, release $tcec_tag (github.com/TCEC-Chess/tcecgames), licensed CC BY-SA 3.0. Converted and cleaned by ChessRiddle Studio (duplicates and unusable games removed)."
    ;;
  ajcorr)
    TITLE="Ajedrez Data Correspondence"
    STEM="AjedrezDataCorrespondence"
    TAG="data-ajcorr-$RELEASE"
    command -v 7z >/dev/null || die "7z is required"
    mapfile -t archives < <(find "$WORK/src" -maxdepth 1 -type f -name 'AJ-CORR-PGN-*.7z' | LC_ALL=C sort)
    [ "${#archives[@]}" -gt 0 ] || die "put AJ-CORR-PGN-000.7z and every update into $WORK/src first"
    case "$(basename "${archives[0]}")" in AJ-CORR-PGN-000.7z) ;; *) die "the base AJ-CORR-PGN-000.7z is missing" ;; esac
    for archive in "${archives[@]}"; do
      7z t "$archive" >/dev/null || die "$archive is incomplete"
      7z x -y "$archive" -o"$WORK/pgn" >/dev/null
    done
    mapfile -t PGNS < <(find "$WORK/pgn" -maxdepth 1 -type f -name 'AJ-CORR-PGN-*.pgn' | LC_ALL=C sort)
    last="$(basename "${archives[-1]}" .7z)"
    DESCRIPTION="Ajedrez Data correspondence database AJ-CORR-PGN-000 to ${last#AJ-CORR-PGN-} by Mario Lacunza (ajedrezdata.com), used with the author's permission. Converted and cleaned by ChessRiddle Studio (duplicates and unusable games removed)."
    ;;
  *) die "unknown source $SOURCE" ;;
esac
[ "${#PGNS[@]}" -gt 0 ] || die "no PGN input found"

DB="$WORK/$STEM-$RELEASE.db3"
ASSET="$STEM-$RELEASE.db3.zst"
URL="https://github.com/$RELEASE_REPO/releases/download/$TAG/$ASSET"
[ -e "$DB" ] && die "$DB exists; delete it or pick a new work dir"
[ -e "$WORK/$ASSET" ] && die "$WORK/$ASSET exists; delete it or pick a new work dir"
if command -v gh >/dev/null && gh release view "$TAG" -R "$RELEASE_REPO" >/dev/null 2>&1; then
  die "release $TAG already exists"
fi

echo "== convert ${#PGNS[@]} file(s) into $DB"
export CARGO_PROFILE_TEST_DEBUG=line-tables-only CARGO_PROFILE_TEST_OPT_LEVEL=3
(
  cd "$REPO/src-tauri"
  agent-gate cargo test --lib catalog_conversion --no-run
  CATALOG_PGN="$(printf '%s\n' "${PGNS[@]}")" CATALOG_DB="$DB" CATALOG_TITLE="$TITLE" \
    CATALOG_RELEASE="$RELEASE" CATALOG_DESCRIPTION="$DESCRIPTION" CATALOG_KEEP_EVENTS="$KEEP_EVENTS" CATALOG_STRIP_COMMANDS="$STRIP_COMMANDS" \
    agent-gate cargo test --lib catalog_conversion -- --ignored --exact db::catalog_conversion::catalog_conversion --nocapture
) | tee "$WORK/conversion.log"
# What the import skipped and the same-game cleanup removed (one JSON line printed by the conversion).
CLEANUP="$(sed -n 's/^CATALOG_CLEANUP //p' "$WORK/conversion.log" | tail -n 1)"
[ -n "$CLEANUP" ] || die "the conversion printed no CATALOG_CLEANUP report"

echo "== finish and check"
rm -f "$DB.integrity"
sqlite3 "$DB" "PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;" >/dev/null
for leftover in "$DB-wal" "$DB-journal" "$DB-shm"; do
  [ ! -e "$leftover" ] || die "$leftover is left beside the database"
done
[ "$(sqlite3 "$DB" 'PRAGMA integrity_check;')" = "ok" ] || die "integrity_check failed"
games="$(sqlite3 "$DB" 'SELECT COUNT(*) FROM Games;')"
players="$(sqlite3 "$DB" 'SELECT COUNT(*) FROM Players;')"
# Counting header blocks that hold an `[Event ` line is a cross-check of the importer's game
# boundaries, not a proof (pgn-scanning.md); a difference the importer's skipped games do not
# explain stops the run for investigation. A block counts once even when it repeats its Event tag
# (seen in the Lichess archive).
count_games() {
  LC_ALL=C awk -v pattern="$1" '
    NR == 1 { sub(/^\357\273\277/, "") }
    /^\[/ { if (!in_header) { in_header = 1; counted = 0 } }
    !/^\[/ { in_header = 0 }
    in_header && !counted && $0 ~ pattern { games++; counted = 1 }
    END { print games + 0 }'
}
expected=0
event_pattern='^\[Event '
if [ -n "$KEEP_EVENTS" ]; then
  # The same substrings the converter keeps, as one alternation (they are plain words).
  event_pattern="^\\[Event \".*($(paste -sd'|' <<<"$KEEP_EVENTS")).*\"\\]"
fi
for pgn in "${PGNS[@]}"; do
  case "$pgn" in
    *.zst) n="$(zstd -dcq "$pgn" | count_games "$event_pattern")" ;;
    *) n="$(count_games "$event_pattern" < "$pgn")" ;;
  esac
  expected=$((expected + n))
done
# The importer skips games it cannot store (variants Studio cannot replay, unreadable start
# positions) and counts them, so only that many may be missing. That count covers the whole file, so
# with an event selection it cannot explain a missing selected game: none may be missing. The cleanup
# then removes copies and unusable games. Its report must account for the final count.
imported="$(jq -r .games_before <<<"$CLEANUP")"
skipped="$(jq -r .skipped <<<"$CLEANUP")"
may_miss="$skipped"
[ -z "$KEEP_EVENTS" ] || may_miss=0
[ "$imported" -le "$expected" ] || die "the importer kept $imported games, the PGN cross-check counts only $expected"
[ "$((expected - imported))" -le "$may_miss" ] || die "the importer kept $imported of $expected PGN games; at most $may_miss may be missing"
[ "$games" = "$(jq -r .games_after <<<"$CLEANUP")" ] || die "the database has $games games, the cleanup report says $(jq -r .games_after <<<"$CLEANUP")"
echo "imported $imported of $expected PGN games ($skipped skipped); the cleanup kept $games"
jq . <<<"$CLEANUP"
sqlite3 "$DB" 'SELECT Name, Value FROM Info;'
storage="$(stat -c %s "$DB")"

echo "== compress"
zstd -19 --long=27 -T0 -q "$DB" -o "$WORK/$ASSET"
size="$(stat -c %s "$WORK/$ASSET")"
[ "$size" -lt "$MAX_ASSET_BYTES" ] || die "$ASSET is $size bytes, over GitHub's 2 GiB asset limit (fallback: R2, see the docs)"
sha="$(sha256sum "$WORK/$ASSET" | cut -d' ' -f1)"

echo "== sign the entry"
printf '%s\n%s' "$URL" "$sha" > "$WORK/payload-$sha.txt"
# Command substitution drops the signature's final newline; the catalog keeps the whole text.
signature="$(sign "$WORK/payload-$sha.txt")"$'\n'
jq -n --arg title "$TITLE" --argjson players "$players" --argjson games "$games" \
  --argjson storage "$storage" --arg link "$URL" --arg sha "$sha" --arg signature "$signature" \
  --arg month "$MONTH" --arg edition "$EDITION" \
  '{title: $title, description: "", player_count: $players, game_count: $games,
    storage_size: $storage, downloadLink: $link, sha256: $sha, signature: $signature,
    credit: ({release: $month, cleaned: true}
      + (if $edition == "" then {} else {edition: ($edition | tonumber)} end))}' \
  > "$WORK/catalog-entry.json"
cat > "$WORK/release-notes.md" <<EOF
$DESCRIPTION

Asset: $ASSET, sha256 $sha. Data release for ChessRiddle Studio's Add database → Web card
"$TITLE"; not an app release.

Games skipped by the import, then the cleanup (same-game rule; counts of games):

$(jq -r 'to_entries[] | "- \(.key): \(.value)"' <<<"$CLEANUP")
EOF

cat <<EOF

Built $DB: $games games, $players players, $storage bytes; $ASSET $size bytes.
Next steps (docs/catalog-databases.md):
  1. gh release create "$TAG" "$WORK/$ASSET" -R $RELEASE_REPO --prerelease --latest=false --title "Data: $TITLE $RELEASE (for ChessRiddle Studio)" --notes-file "$WORK/release-notes.md"
  2. Merge $WORK/catalog-entry.json into src/catalogs/databases.json (keep author, website, licence and convertedBy; take release, edition and cleaned from the file).
  3. bash scripts/refresh-catalog-database.sh sign-catalog
  4. Run the tests named in the docs and install from the card in the real app.
EOF
