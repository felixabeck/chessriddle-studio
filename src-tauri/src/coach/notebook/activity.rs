//! What a training task, a log entry or an area of the plan can name as its activity: one of
//! Studio's trainers, the player's online games, or work on the player's own games.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::coach::practice_sessions::PracticeSurface;

/// An activity Studio logs by itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TrainingActivity {
    /// Repertoire Practice on an analysis board.
    Practice,
    /// ChessRiddle Training.
    Chessriddle,
    /// The coordinates trainer.
    Coordinates,
    /// The offline puzzle databases of the Puzzles tab.
    OfflinePuzzles,
    /// The endgame trainer.
    Endgames,
    /// Games the player played on a connected account.
    OnlineGames,
    /// Work on the player's own finished games on an analysis board.
    GameAnalysis,
}

/// The keys the Coach's tools take, in the order they list them.
pub(crate) const ACTIVITY_KEYS: [&str; 7] = [
    "practice",
    "chessriddle",
    "offline_puzzles",
    "endgames",
    "coordinates",
    "online_games",
    "game_analysis",
];

const KEY_SEPARATOR: &str = " ";

impl TrainingActivity {
    /// The activity's value in SQLite and in the Coach's tools; a trainer's is its surface's.
    pub(crate) fn key(self) -> &'static str {
        match self {
            Self::Practice => PracticeSurface::Practice.key(),
            Self::Chessriddle => PracticeSurface::Chessriddle.key(),
            Self::Coordinates => PracticeSurface::Coordinates.key(),
            Self::OfflinePuzzles => PracticeSurface::OfflinePuzzles.key(),
            Self::Endgames => PracticeSurface::Endgames.key(),
            // `TASK_SELECT` in `calendar.rs` spells it too.
            Self::OnlineGames => "online_games",
            Self::GameAnalysis => "game_analysis",
        }
    }

    /// The activity a stored value names; `None` for a value this version does not know.
    pub(crate) fn from_key(key: &str) -> Option<Self> {
        match key {
            "online_games" => Some(Self::OnlineGames),
            "game_analysis" => Some(Self::GameAnalysis),
            _ => PracticeSurface::from_key(key).map(Self::from),
        }
    }

    /// The activity's English name, as the Coach and the notebook's export read it.
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Practice => PracticeSurface::Practice.label(),
            Self::Chessriddle => PracticeSurface::Chessriddle.label(),
            Self::Coordinates => PracticeSurface::Coordinates.label(),
            Self::OfflinePuzzles => PracticeSurface::OfflinePuzzles.label(),
            Self::Endgames => PracticeSurface::Endgames.label(),
            Self::OnlineGames => "online game",
            Self::GameAnalysis => "work on an own game",
        }
    }
}

impl From<PracticeSurface> for TrainingActivity {
    fn from(surface: PracticeSurface) -> Self {
        match surface {
            PracticeSurface::Practice => Self::Practice,
            PracticeSurface::Chessriddle => Self::Chessriddle,
            PracticeSurface::Coordinates => Self::Coordinates,
            PracticeSurface::OfflinePuzzles => Self::OfflinePuzzles,
            PracticeSurface::Endgames => Self::Endgames,
        }
    }
}

/// An activity read from a nullable column; an unknown value reads as none, with one warning.
pub(super) fn activity_column(
    raw: Option<String>,
    table: &str,
    id: &str,
) -> Option<TrainingActivity> {
    let raw = raw?;
    let activity = TrainingActivity::from_key(&raw);
    if activity.is_none() {
        log::warn!("notebook: {table} {id} names an unknown activity {raw:?}; read as none");
    }
    activity
}

/// `TrainingAreas.Activities` of an area.
pub(super) fn activities_to_column(activities: &[TrainingActivity]) -> String {
    let keys: Vec<&str> = activities.iter().map(|activity| activity.key()).collect();
    keys.join(KEY_SEPARATOR)
}

/// The activities of `TrainingAreas.Activities`; an unknown one is left out with a warning.
pub(super) fn activities_from_column(raw: &str, area_id: &str) -> Vec<TrainingActivity> {
    raw.split_terminator(KEY_SEPARATOR)
        .filter_map(|key| activity_column(Some(key.to_owned()), "training area", area_id))
        .collect()
}

/// Whether two of `areas` name the same activity, or one names it twice.
pub(crate) fn names_an_activity_twice<'a>(
    areas: impl IntoIterator<Item = &'a [TrainingActivity]>,
) -> bool {
    let mut seen = std::collections::HashSet::new();
    areas
        .into_iter()
        .flatten()
        .any(|activity| !seen.insert(*activity))
}

/// SQL: the plan's area for the activity of the automatic entry `n`, where an entry goes that no
/// task gives one; NULL when the plan names none.
pub(super) const AREA_OF_ENTRY: &str = "(SELECT a.Id FROM TrainingAreas a \
     WHERE instr(' ' || a.Activities || ' ', ' ' || n.Source || ' ') > 0 \
     ORDER BY a.SortOrder ASC, a.Id ASC LIMIT 1)";

/// Schema 24: the minutes a ticked task took, what an automatic entry was about, the short sessions
/// counted together, the time spent on own games, and which activities belong to an area.
///
/// A plan made from Studio's template gets the template's activities: its areas are known by the
/// names the template gives them in each language. An area with a name of the player's own starts
/// without any.
pub(super) const V24_ADDITIONS_SQL: &str = "\
    ALTER TABLE TrainingTasks ADD COLUMN DoneMinutes INTEGER \
        CHECK (DoneMinutes IS NULL OR (DoneMinutes >= 1 AND DoneMinutes <= 1440)); \
    ALTER TABLE TrainingSessionNotes ADD COLUMN Subject TEXT; \
    CREATE TABLE CombinedSessions ( \
        PracticeSessionId TEXT PRIMARY KEY NOT NULL, \
        CombinedId TEXT NOT NULL \
    ); \
    CREATE TABLE AnalysisTime ( \
        Segment TEXT PRIMARY KEY NOT NULL, \
        Date TEXT NOT NULL, \
        GameKey TEXT NOT NULL, \
        Subject TEXT NOT NULL, \
        ActiveMs INTEGER NOT NULL CHECK (ActiveMs >= 0), \
        LastAt INTEGER NOT NULL \
    ); \
    CREATE INDEX AnalysisTimeByGame ON AnalysisTime(Date, GameKey); \
    DROP VIEW TrainingLoggedMinutes; \
    CREATE VIEW TrainingLoggedMinutes AS \
        SELECT Date, Minutes, AreaId, MaterialId FROM TrainingSessionNotes \
        UNION ALL \
        SELECT t.Date, COALESCE(t.DoneMinutes, t.Minutes), t.AreaId, t.MaterialId \
            FROM TrainingTasks t \
            WHERE t.Done = 1 AND COALESCE(t.DoneMinutes, t.Minutes) IS NOT NULL \
            AND NOT EXISTS (SELECT 1 FROM TrainingSessionNotes n WHERE n.TaskId = t.Id); \
    ALTER TABLE TrainingAreas ADD COLUMN Activities TEXT NOT NULL DEFAULT ''; \
    UPDATE TrainingAreas SET Activities = 'chessriddle offline_puzzles coordinates' WHERE Id = ( \
        SELECT Id FROM TrainingAreas WHERE NameLower IN ( \
            'calculation', 'разлік', 'rechnen', 'cálculo', 'calcul', 'गणना', 'kalkulasi', \
            'calcolo', '読み', '수읽기', 'beregning', 'rekenen', 'liczenie', 'расчёт', \
            'hesaplama', 'розрахунок', '计算', '計算' \
        ) ORDER BY SortOrder LIMIT 1); \
    UPDATE TrainingAreas SET Activities = 'practice endgames' WHERE Id = ( \
        SELECT Id FROM TrainingAreas WHERE Activities = '' AND NameLower IN ( \
            'study', 'вывучэнне', 'lernen', 'estudio', 'étude', 'अध्ययन', 'belajar', 'studio', \
            '学習', '공부', 'studier', 'studie', 'nauka', 'estudo', 'изучение', 'çalışma', \
            'вивчення', '学习', '學習' \
        ) ORDER BY SortOrder LIMIT 1); \
    UPDATE TrainingAreas SET Activities = 'online_games' WHERE Id = ( \
        SELECT Id FROM TrainingAreas WHERE Activities = '' AND NameLower IN ( \
            'play', 'гульня', 'spielen', 'juego', 'jeu', 'खेल', 'bermain', 'gioco', '対局', \
            '실전', 'spill', 'spelen', 'gra', 'jogo', 'игра', 'oyun', 'гра', '实战', '實戰' \
        ) ORDER BY SortOrder LIMIT 1); \
    UPDATE TrainingAreas SET Activities = 'game_analysis' WHERE Id = ( \
        SELECT Id FROM TrainingAreas WHERE Activities = '' AND NameLower IN ( \
            'fix', 'праца над памылкамі', 'aufarbeiten', 'corrección', 'correction', 'सुधार', \
            'perbaikan', 'correzione', '振り返り', '복기', 'forbedring', 'verbeteren', \
            'poprawa', 'correção', 'работа над ошибками', 'düzeltme', \
            'робота над помилками', '复盘', '復盤' \
        ) ORDER BY SortOrder LIMIT 1);";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_activity_has_its_own_key_and_reads_back() {
        for key in ACTIVITY_KEYS {
            let activity = TrainingActivity::from_key(key).expect(key);
            assert_eq!(activity.key(), key);
        }
        assert_eq!(TrainingActivity::from_key("books"), None);
    }

    #[test]
    fn a_stored_list_keeps_what_it_knows() {
        let activities = [TrainingActivity::Practice, TrainingActivity::OfflinePuzzles];
        let raw = activities_to_column(&activities);
        assert_eq!(raw, "practice offline_puzzles");
        assert_eq!(activities_from_column(&raw, "a"), activities);
        assert_eq!(
            activities_from_column("practice books", "a"),
            [TrainingActivity::Practice]
        );
        assert!(activities_from_column("", "a").is_empty());
    }

    #[test]
    fn an_activity_belongs_to_one_area() {
        let practice = [TrainingActivity::Practice];
        let games = [TrainingActivity::OnlineGames];
        assert!(!names_an_activity_twice([&practice[..], &games[..]]));
        assert!(names_an_activity_twice([&practice[..], &practice[..]]));
    }

    /// The migration knows the areas of a template plan in every language Studio has.
    #[test]
    fn the_migration_names_the_templates_areas_of_every_language() {
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../src/translation");
        let mut catalogues = 0;
        for file in std::fs::read_dir(dir).unwrap() {
            let path = file.unwrap().path();
            if path.extension().is_none_or(|ext| ext != "json") {
                continue;
            }
            let catalogue: serde_json::Value =
                serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
            for area in ["Calculation", "Study", "Play", "Fix"] {
                let key = format!("Coach.Training.Suggestion.Area.{area}");
                let name = catalogue
                    .get("translation")
                    .and_then(|strings| strings.get(&key))
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or_else(|| panic!("{path:?} has no {key}"));
                assert!(
                    V24_ADDITIONS_SQL.contains(&format!("'{}'", name.to_lowercase())),
                    "{path:?}: {name}"
                );
            }
            catalogues += 1;
        }
        assert_eq!(catalogues, 20);
    }
}
