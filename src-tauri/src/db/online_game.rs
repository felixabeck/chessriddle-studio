//! Whether a game was played online, from its `Site` and `Event` headers. The player card keeps
//! online games out of the official rating curve, and "Replace ratings with FIDE" skips them.

/// Online servers by how their `Site` header starts, lowercase and without scheme and `www.`.
/// Chess24 is missing on purpose: databases name it as the broadcaster of over-the-board
/// tournaments, and write its online events as `chess24.com INT`.
const SERVER_SITES: [&str; 8] = [
    "lichess",
    "chess.com",
    "playchess",
    "play.chessbase.com",
    "tornelo",
    "freechess.org",
    "chessassistantclub.com",
    "fide online arena",
];

/// Pages of a server that relay a tournament or hold games from anywhere. The headers there are
/// the tournament's own, with over-the-board ratings.
const RELAY_PAGES: [&str; 3] = [
    "lichess.org/broadcast/",
    "lichess.org/study/",
    "chess.com/events/",
];

fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split(|character: char| !character.is_alphanumeric())
}

fn is_online_site(site: &str) -> bool {
    let site = site.trim();
    // The country code databases give the internet, as in "lichess.org INT".
    if site.ends_with(" INT") {
        return true;
    }
    let lower = site.to_lowercase();
    let without_scheme = lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("http://"));
    let address = without_scheme.unwrap_or(&lower);
    let address = address.strip_prefix("www.").unwrap_or(address);
    // Lichess once had an address per language.
    let address = address.strip_prefix("en.").unwrap_or(address);
    if RELAY_PAGES.iter().any(|page| address.starts_with(page)) {
        return false;
    }
    // Lichess's bare address is how relayed tournaments without a page of their own are stored;
    // a game played there carries the game's address.
    if without_scheme.is_some() && address.trim_end_matches('/') == "lichess.org" {
        return false;
    }
    SERVER_SITES
        .iter()
        .any(|server| address.starts_with(server))
        || address == "icc"
        || words(&lower).any(|word| matches!(word, "internet" | "online"))
}

/// An event whose name says it is online, such as "FIDE Online Olympiad" or Chess.com's "Titled
/// Tuesday", is online wherever its site points.
fn is_online_event(event: &str) -> bool {
    let event = event.to_lowercase();
    event.contains("titled tue") || words(&event).any(|word| word == "online")
}

pub(super) fn is_online_game(site: Option<&str>, event: Option<&str>) -> bool {
    // A hybrid event is played on a server from an arbiter's hall and rated like a
    // tournament over the board.
    let hybrid = [site, event]
        .into_iter()
        .flatten()
        .any(|header| words(&header.to_lowercase()).any(|word| word == "hybrid"));
    !hybrid && (site.is_some_and(is_online_site) || event.is_some_and(is_online_event))
}

#[cfg(test)]
mod tests {
    use super::is_online_game;

    #[derive(serde::Deserialize)]
    struct ContractSite {
        site: String,
        platform: Option<String>,
    }

    #[derive(serde::Deserialize)]
    struct Contract {
        sites: Vec<ContractSite>,
    }

    /// The renderer's `onlinePlatformOfSite` reads the same file, so the Coach's platform and the
    /// player card's online flag cannot drift apart on these sites.
    #[test]
    fn the_renderer_contract_sites_are_online_exactly_when_they_name_a_platform() {
        let contract: Contract =
            serde_json::from_str(include_str!("../../../src/utils/onlineSite.contract.json"))
                .expect("the online-site contract is valid JSON in the documented shape");
        assert!(contract.sites.len() >= 20);
        for entry in contract.sites {
            assert_eq!(
                is_online_game(Some(&entry.site), None),
                entry.platform.is_some(),
                "{:?}",
                entry.site
            );
        }
    }

    #[test]
    fn servers_and_the_internet_country_code_are_online() {
        for site in [
            "https://lichess.org/AbCdEfGh",
            "https://en.lichess.org/AbCdEfGh",
            "lichess.org INT",
            "lichess.org",
            "Lichess",
            "Chess.com",
            " Chess.com INT blitz ",
            "https://www.chess.com/game/live/123",
            "https://www.chess.com",
            "chess24.com INT",
            "Playchess.com INT",
            "play.chessbase.com",
            "Tornelo.com (Online Chess Platform)",
            "Europe Echecs INT",
            "ICC",
            "ICC INT",
            "Internet",
            "Online",
        ] {
            assert!(is_online_game(Some(site), None), "{site:?}");
        }
    }

    #[test]
    fn places_and_relayed_tournaments_are_over_the_board() {
        for site in [
            "https://lichess.org/broadcast/norway-chess/round-2/e9EUk35H/Hr1e4YLg",
            "https://lichess.org/study/AbCdEfGh/HgFeDcBa",
            "https://lichess.org",
            "https://www.chess.com/events/2026-esports-world-cup-playoffs/03-02-04/A-B",
            "chess24.com",
            "Hybrid - Tornelo.com",
            "https://austin-chess.com/tournaments/norm_tournament/",
            "asianchess.com",
            "ICCF",
            "Saint Louis USA",
            "Porticcio",
            "Bad Wiessee",
            "?",
            "",
        ] {
            assert!(!is_online_game(Some(site), None), "{site:?}");
        }
        assert!(!is_online_game(None, None));
    }

    #[test]
    fn an_event_named_online_is_online_wherever_its_site_points() {
        for event in [
            "FIDE Online Steinitz Memorial",
            "Online_Olympiad_Div1_PoolA",
            "Titled Tue 18th Aug",
        ] {
            assert!(
                is_online_game(Some("chess24.com"), Some(event)),
                "{event:?}"
            );
        }
        assert!(!is_online_game(
            Some("chess24.com"),
            Some("World Junior Championship")
        ));
        assert!(!is_online_game(
            Some("Tornelo INT"),
            Some("European Hybrid Qualifier")
        ));
    }
}
