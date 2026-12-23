//! What makes two online games the same: provider ids, headers and content fingerprints.
use super::*;

/// The headers `provider_game_id` reads. The account importer captures exactly these, so both
/// readers of a game's provider identity see the same input.
pub(crate) fn is_provider_identity_header(key: &[u8]) -> bool {
    matches!(key, b"Site" | b"Link" | b"GameId")
}

#[derive(Default)]
struct IdentityHeaders {
    site: Option<String>,
    link: Option<String>,
    game_id: Option<String>,
}

impl Visitor for IdentityHeaders {
    type Result = (Option<String>, Option<String>, Option<String>);
    fn header(&mut self, key: &[u8], value: RawHeader<'_>) {
        match key {
            b"Site" => self.site = Some(value.decode_utf8_lossy().into_owned()),
            b"Link" => self.link = Some(value.decode_utf8_lossy().into_owned()),
            b"GameId" => self.game_id = Some(value.decode_utf8_lossy().into_owned()),
            _ => {}
        }
    }
    fn end_headers(&mut self) -> Skip {
        Skip(true)
    }
    fn end_game(&mut self) -> Self::Result {
        (self.site.take(), self.link.take(), self.game_id.take())
    }
}

fn is_lichess_game_id(id: &str) -> bool {
    id.len() == 8 && id.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

// Oversized games still expose provider headers through a bounded 1 MiB prefix.
const MAX_IDENTITY_PREFIX_BYTES: u64 = 1024 * 1024;

/// Classify one bounded range for both identity processing and the search projection.
/// Parser errors concern in-memory PGN bytes. File read errors remain fatal.
pub(super) fn identity_range(
    source: &mut (impl Read + Seek),
    range: pgn::GameRange,
    account: Option<&AccountIdentity>,
    cancellation: &CancellationToken,
) -> Result<(Vec<u8>, Option<TempGame>), Error> {
    cancellation_check(cancellation)?;
    let bytes = match pgn::read_range_bytes(source, range, cancellation) {
        Ok(bytes) => bytes,
        Err(Error::ResourceLimit(_)) => {
            let prefix = pgn::GameRange {
                start: range.start,
                end: range
                    .end
                    .min(range.start.saturating_add(MAX_IDENTITY_PREFIX_BYTES)),
            };
            return Ok((pgn::read_range_bytes(source, prefix, cancellation)?, None));
        }
        Err(error) => return Err(error),
    };
    let game = match pgn::read_one_range_game(
        &mut BufferedReader::new(bytes.as_slice()),
        &mut Importer::for_identity(account),
    ) {
        Ok(pgn::RangeGame::One(Some(game))) => Some(game),
        _ => None,
    };
    cancellation_check(cancellation)?;
    Ok((bytes, game))
}

// A malformed header can make the in-memory header reader fail too. It supplies no ID.
pub(crate) fn readable_provider_game_id(
    bytes: &[u8],
    account: &AccountIdentity,
) -> Result<Option<String>, Error> {
    match provider_game_id(bytes, account) {
        Err(Error::Io(_)) => Ok(None),
        result => result,
    }
}

/// The game whose address a Site or Link value is: the provider as `AccountIdentity::provider`
/// spells it, and the provider's game id. Broadcast and study pages are not games of a provider.
pub(in crate::db) fn game_at_url(value: &str) -> Option<(&'static str, String)> {
    let url = reqwest::Url::parse(value).ok()?;
    if !matches!(url.scheme(), "https" | "http")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let parts: Vec<_> = url.path_segments().into_iter().flatten().collect();
    match (url.host_str(), parts.as_slice()) {
        // Older exports wrote `lichess.org/<id>`, current ones `lichess.org/game/<id>`. Lichess
        // once had an address per language.
        (
            Some("lichess.org" | "www.lichess.org" | "en.lichess.org"),
            [id] | [id, "white" | "black"] | ["game", id] | ["game", id, "white" | "black"],
        ) if is_lichess_game_id(id) => Some(("lichess", (*id).to_owned())),
        (Some("www.chess.com" | "chess.com"), ["game", "live" | "daily", id])
            if !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_digit()) =>
        {
            Some(("chesscom", (*id).to_owned()))
        }
        _ => None,
    }
}

pub(crate) fn provider_game_id(
    bytes: &[u8],
    account: &AccountIdentity,
) -> Result<Option<String>, Error> {
    let mut headers = IdentityHeaders::default();
    let Some((site, link, game_id)) = BufferedReader::new(bytes).read_game(&mut headers)? else {
        return Ok(None);
    };
    let mut found: Option<String> = None;
    let mut record = |id: String| -> Result<(), Error> {
        if found.as_ref().is_some_and(|prior| prior != &id) {
            return Err(Error::Conflict(
                "provider identity requires reconciliation".into(),
            ));
        }
        found = Some(id);
        Ok(())
    };
    // Lichess writes the bare id beside the Site URL; it names the same game.
    if account.provider == "lichess" {
        if let Some(id) = game_id.filter(|id| is_lichess_game_id(id)) {
            record(id)?;
        }
    }
    for value in [site, link].into_iter().flatten() {
        if let Some((provider, id)) = game_at_url(&value) {
            if provider == account.provider {
                record(id)?;
            }
        }
    }
    Ok(found)
}

pub(super) fn linked_semantic_fingerprint(
    game: &TempGame,
    account: &AccountIdentity,
) -> Result<String, Error> {
    let fields = [&game.white_name, &game.black_name, &game.date, &game.time];
    if fields
        .iter()
        .any(|field| field.as_ref().is_none_or(|value| value.is_empty()))
    {
        return Err(Error::Conflict(
            "game identity is incomplete and requires reconciliation".into(),
        ));
    }
    Ok(semantic_fingerprint(game, account))
}

pub(crate) fn semantic_fingerprint(game: &TempGame, account: &AccountIdentity) -> String {
    fingerprint_with_name_normalizer(game, account, super::super::name_identity::normalize_name)
}

// Retained to attest source games and match incoming games against durable legacy evidence.
pub(in crate::db) fn legacy_semantic_fingerprint(
    game: &TempGame,
    account: &AccountIdentity,
) -> String {
    fingerprint_with_name_normalizer(game, account, str::to_ascii_lowercase)
}

fn fingerprint_with_name_normalizer(
    game: &TempGame,
    account: &AccountIdentity,
    normalize_name: fn(&str) -> String,
) -> String {
    let mut digest = Sha256::new();
    for field in [
        Some(account.provider.to_ascii_lowercase()),
        Some(account.account.to_ascii_lowercase()),
        game.white_name.as_deref().map(normalize_name),
        game.black_name.as_deref().map(normalize_name),
        game.date.as_deref().map(str::to_ascii_lowercase),
        game.time.as_deref().map(str::to_ascii_lowercase),
    ] {
        if let Some(value) = field {
            digest.update((value.len() as u64).to_le_bytes());
            digest.update(value.as_bytes());
        } else {
            digest.update(u64::MAX.to_le_bytes());
        }
    }
    let fen = game
        .fen
        .as_deref()
        .unwrap_or("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
    digest.update(fen.as_bytes());
    digest.update(iter_mainline_move_bytes(&game.moves).collect::<Vec<_>>());
    format!("{:x}", digest.finalize())
}
