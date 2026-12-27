//! Schema versions, required tables and SQL for every notebook version, the migration steps
//! between them, and opening the store.

use super::*;

/// One schema version: the SQL that leads to it from the version before, and the tables it adds.
pub(super) struct SchemaStep {
    pub(super) version: i32,
    pub(super) sql: &'static str,
    pub(super) new_tables: &'static [&'static str],
}

const fn step(version: i32, sql: &'static str, new_tables: &'static [&'static str]) -> SchemaStep {
    SchemaStep {
        version,
        sql,
        new_tables,
    }
}

/// Every schema version, oldest first. A new version is one more line here: the current version,
/// a fresh file, the migration, the tables a file must hold and the backup's name all follow from
/// it.
pub(super) const SCHEMA_STEPS: &[SchemaStep] = &[
    step(1, V1_ENTRIES_SCHEMA_SQL, &["Entries"]),
    step(
        2,
        V2_ADDITIONS_SQL,
        &[
            "NotebookMeta",
            "MistakeCategories",
            "GameNotes",
            "GameNoteTakeaways",
            "GameNotePrincipleMarks",
        ],
    ),
    step(
        3,
        V3_ADDITIONS_SQL,
        &[
            "TrainingPlan",
            "TrainingAreas",
            "TrainingReviewQuestions",
            "TrainingMaterials",
            "TrainingSessionNotes",
            "TrainingReviews",
        ],
    ),
    step(4, V4_ADDITIONS_SQL, &["CoachChanges"]),
    step(5, V5_ADDITIONS_SQL, &["PlayerProfile"]),
    step(6, V6_ADDITIONS_SQL, &[]),
    step(7, V7_ADDITIONS_SQL, &[]),
    step(8, V8_ADDITIONS_SQL, &["TrainingTasks", "CalendarEvents"]),
    step(9, V9_ADDITIONS_SQL, &[]),
    step(10, V10_ADDITIONS_SQL, &[]),
    step(11, V11_ADDITIONS_SQL, &[]),
    step(12, V12_ADDITIONS_SQL, &[]),
    step(13, V13_ADDITIONS_SQL, &[]),
    step(14, V14_ADDITIONS_SQL, &[]),
    step(15, V15_ADDITIONS_SQL, &[]),
    step(16, V16_ADDITIONS_SQL, &["LessonReviews"]),
    step(17, V17_ADDITIONS_SQL, &[]),
    step(18, V18_ADDITIONS_SQL, &[]),
    step(19, V19_ADDITIONS_SQL, &[]),
    step(20, V20_ADDITIONS_SQL, &["AutoLoggedSessions"]),
    step(21, V21_ADDITIONS_SQL, &["PuzzleNotes"]),
    step(22, V22_ADDITIONS_SQL, &[]),
    step(23, V23_ADDITIONS_SQL, &[]),
    step(24, V24_ADDITIONS_SQL, &["CombinedSessions", "AnalysisTime"]),
];

pub(super) const SCHEMA_VERSION: i32 = SCHEMA_STEPS[SCHEMA_STEPS.len() - 1].version;

/// A missing, doubled or misplaced step does not compile.
const _: () = {
    let mut index = 0;
    while index < SCHEMA_STEPS.len() {
        assert!(
            SCHEMA_STEPS[index].version == index as i32 + 1,
            "SCHEMA_STEPS must run from version 1 without a gap"
        );
        index += 1;
    }
};

/// The first version with `Entries.PictureId`.
pub(super) const LESSON_PICTURES_VERSION: i32 = 6;
/// The first version whose change log can hold a deleted lesson.
pub(super) const DELETED_LESSONS_VERSION: i32 = 19;

fn steps_up_to(version: i32) -> impl Iterator<Item = &'static SchemaStep> {
    SCHEMA_STEPS
        .iter()
        .take_while(move |step| step.version <= version)
}

/// The tables a notebook of `version` must hold.
pub(super) fn required_tables(version: i32) -> Vec<&'static str> {
    steps_up_to(version)
        .flat_map(|step| step.new_tables.iter().copied())
        .collect()
}

/// The name of the copy kept of a notebook before it moves to `version`.
pub(super) fn migration_backup_name(version: i32) -> String {
    format!("notebook-before-v{version}.db3")
}

pub(super) fn migration_tmp_name(version: i32) -> String {
    format!("notebook-before-v{version}.tmp")
}

pub(super) const V2_ADDITIONS_SQL: &str = "\
    CREATE TABLE NotebookMeta ( \
        Key TEXT PRIMARY KEY NOT NULL, \
        Value TEXT NOT NULL \
    ); \
    CREATE TABLE MistakeCategories ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        Name TEXT NOT NULL, \
        NameLower TEXT NOT NULL UNIQUE, \
        SortOrder INTEGER NOT NULL \
    ); \
    CREATE TABLE GameNotes ( \
        AnalysisKey TEXT PRIMARY KEY NOT NULL, \
        White TEXT NOT NULL, \
        Black TEXT NOT NULL, \
        Date TEXT NOT NULL, \
        DateKey TEXT, \
        Result TEXT NOT NULL, \
        Event TEXT NOT NULL, \
        MainlinePlies INTEGER NOT NULL, \
        StartFen TEXT NOT NULL, \
        Orientation TEXT NOT NULL CHECK (Orientation IN ('white', 'black')), \
        MainlineSan TEXT, \
        Conclusion TEXT NOT NULL, \
        SearchText TEXT NOT NULL, \
        CreatedAt INTEGER NOT NULL, \
        UpdatedAt INTEGER NOT NULL \
    ); \
    CREATE INDEX GameNotesOrder \
        ON GameNotes((DateKey IS NULL) ASC, DateKey DESC, UpdatedAt DESC, AnalysisKey ASC); \
    CREATE TABLE GameNoteTakeaways ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        AnalysisKey TEXT NOT NULL REFERENCES GameNotes(AnalysisKey) ON DELETE CASCADE, \
        MovesBefore INTEGER, \
        PositionFen TEXT, \
        MoveSan TEXT, \
        MoveLabel TEXT, \
        CategoryId TEXT REFERENCES MistakeCategories(Id) ON DELETE SET NULL, \
        Text TEXT NOT NULL, \
        SortIndex INTEGER NOT NULL \
    ); \
    CREATE INDEX GameNoteTakeawaysByNote \
        ON GameNoteTakeaways(AnalysisKey, (MovesBefore IS NULL) ASC, MovesBefore ASC, SortIndex ASC); \
    CREATE TABLE GameNotePrincipleMarks ( \
        AnalysisKey TEXT NOT NULL REFERENCES GameNotes(AnalysisKey) ON DELETE CASCADE, \
        PrincipleId TEXT NOT NULL, \
        PrincipleTitle TEXT NOT NULL, \
        Kept INTEGER NOT NULL CHECK (Kept IN (0, 1)), \
        SortIndex INTEGER NOT NULL, \
        PRIMARY KEY (AnalysisKey, PrincipleId) \
    ); \
    CREATE INDEX GameNotePrincipleMarksByPrinciple \
        ON GameNotePrincipleMarks(PrincipleId, AnalysisKey);";

pub(super) const V1_ENTRIES_SCHEMA_SQL: &str = "\
    CREATE TABLE Entries ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        Kind TEXT NOT NULL CHECK (Kind IN ('principle', 'lesson', 'note')), \
        Title TEXT NOT NULL, \
        Body TEXT NOT NULL, \
        GroupName TEXT, \
        Source TEXT, \
        InFocus INTEGER NOT NULL DEFAULT 0 CHECK (InFocus IN (0, 1)), \
        Archived INTEGER NOT NULL DEFAULT 0 CHECK (Archived IN (0, 1)), \
        PositionFen TEXT, \
        Orientation TEXT CHECK (Orientation IS NULL OR Orientation IN ('white', 'black')), \
        LineSan TEXT, \
        SearchText TEXT NOT NULL, \
        CreatedAt INTEGER NOT NULL, \
        UpdatedAt INTEGER NOT NULL \
    ); \
    CREATE INDEX EntriesListOrder \
        ON Entries(Kind, Archived, InFocus DESC, GroupName, UpdatedAt DESC, Id ASC);";

pub(super) const V3_ADDITIONS_SQL: &str = "\
    CREATE TABLE TrainingPlan ( \
        Id INTEGER PRIMARY KEY NOT NULL CHECK (Id = 1), \
        Goal TEXT NOT NULL, \
        Note TEXT NOT NULL, \
        FirstWeekday INTEGER NOT NULL CHECK (FirstWeekday BETWEEN 1 AND 7), \
        CreatedAt INTEGER NOT NULL, \
        UpdatedAt INTEGER NOT NULL \
    ); \
    CREATE TABLE TrainingAreas ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        Name TEXT NOT NULL, \
        NameLower TEXT NOT NULL UNIQUE, \
        WeeklyTargetMinutes INTEGER CHECK (WeeklyTargetMinutes IS NULL OR WeeklyTargetMinutes BETWEEN 0 AND 10080), \
        SortOrder INTEGER NOT NULL \
    ); \
    CREATE TABLE TrainingReviewQuestions ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        PeriodKind TEXT NOT NULL CHECK (PeriodKind IN ('week', 'month')), \
        Text TEXT NOT NULL, \
        SortOrder INTEGER NOT NULL \
    ); \
    CREATE INDEX TrainingReviewQuestionsByPeriod \
        ON TrainingReviewQuestions(PeriodKind, SortOrder ASC, Id ASC); \
    CREATE TABLE TrainingMaterials ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        Title TEXT NOT NULL, \
        Kind TEXT, \
        AreaId TEXT REFERENCES TrainingAreas(Id) ON DELETE SET NULL, \
        Location TEXT, \
        Note TEXT NOT NULL, \
        Finished INTEGER NOT NULL DEFAULT 0 CHECK (Finished IN (0, 1)), \
        CreatedAt INTEGER NOT NULL, \
        UpdatedAt INTEGER NOT NULL \
    ); \
    CREATE INDEX TrainingMaterialsOrder \
        ON TrainingMaterials(Finished ASC, UpdatedAt DESC, Id ASC); \
    CREATE INDEX TrainingMaterialsByArea \
        ON TrainingMaterials(AreaId); \
    CREATE TABLE TrainingSessionNotes ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        Date TEXT NOT NULL, \
        Minutes INTEGER NOT NULL CHECK (Minutes BETWEEN 1 AND 1440), \
        AreaId TEXT REFERENCES TrainingAreas(Id) ON DELETE SET NULL, \
        MaterialId TEXT REFERENCES TrainingMaterials(Id) ON DELETE SET NULL, \
        Text TEXT NOT NULL, \
        CreatedAt INTEGER NOT NULL, \
        UpdatedAt INTEGER NOT NULL \
    ); \
    CREATE INDEX TrainingSessionNotesByDate \
        ON TrainingSessionNotes(Date DESC, CreatedAt DESC, Id ASC); \
    CREATE INDEX TrainingSessionNotesByArea \
        ON TrainingSessionNotes(AreaId); \
    CREATE INDEX TrainingSessionNotesByMaterial \
        ON TrainingSessionNotes(MaterialId); \
    CREATE TABLE TrainingReviews ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        PeriodKind TEXT NOT NULL CHECK (PeriodKind IN ('week', 'month')), \
        StartDate TEXT NOT NULL, \
        EndDate TEXT NOT NULL, \
        Skipped INTEGER NOT NULL DEFAULT 0 CHECK (Skipped IN (0, 1)), \
        AnswersJson TEXT NOT NULL, \
        RatingsJson TEXT NOT NULL, \
        FactsJson TEXT, \
        CreatedAt INTEGER NOT NULL, \
        UpdatedAt INTEGER NOT NULL, \
        UNIQUE (PeriodKind, StartDate) \
    ); \
    CREATE INDEX TrainingReviewsByKindDate \
        ON TrainingReviews(PeriodKind, StartDate DESC, EndDate DESC, Id ASC);";

pub(super) const V4_ADDITIONS_SQL: &str = "\
    CREATE TABLE Entries_v4 ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        Kind TEXT NOT NULL CHECK (Kind IN ('principle', 'lesson', 'note', 'coachNote')), \
        Writer TEXT NOT NULL DEFAULT 'user' CHECK (Writer IN ('user', 'coach')), \
        Title TEXT NOT NULL, \
        Body TEXT NOT NULL, \
        GroupName TEXT, \
        Source TEXT, \
        InFocus INTEGER NOT NULL DEFAULT 0 CHECK (InFocus IN (0, 1)), \
        Archived INTEGER NOT NULL DEFAULT 0 CHECK (Archived IN (0, 1)), \
        PositionFen TEXT, \
        Orientation TEXT CHECK (Orientation IS NULL OR Orientation IN ('white', 'black')), \
        LineSan TEXT, \
        SearchText TEXT NOT NULL, \
        CreatedAt INTEGER NOT NULL, \
        UpdatedAt INTEGER NOT NULL, \
        CHECK (Kind != 'lesson' OR Writer = 'user') \
    ); \
    INSERT INTO Entries_v4 ( \
        Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
        PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
    ) \
    SELECT \
        Id, Kind, 'user', Title, Body, GroupName, Source, InFocus, Archived, \
        PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt \
    FROM Entries; \
    DROP TABLE Entries; \
    ALTER TABLE Entries_v4 RENAME TO Entries; \
    CREATE INDEX EntriesListOrder \
        ON Entries(Kind, Archived, InFocus DESC, GroupName, UpdatedAt DESC, Id ASC); \
    CREATE TABLE CoachChanges ( \
        Seq INTEGER PRIMARY KEY AUTOINCREMENT, \
        Id TEXT NOT NULL UNIQUE, \
        ChangedAt INTEGER NOT NULL, \
        TurnId TEXT NOT NULL, \
        Action TEXT NOT NULL CHECK (Action IN ('written', 'changed', 'archived')), \
        EntryId TEXT NOT NULL, \
        EntryKind TEXT NOT NULL CHECK (EntryKind IN ('principle', 'note', 'coachNote')), \
        EntryTitle TEXT NOT NULL, \
        PreviousTitle TEXT, \
        PreviousBody TEXT, \
        PreviousGroup TEXT, \
        Undone INTEGER NOT NULL DEFAULT 0 CHECK (Undone IN (0, 1)) \
    ); \
    CREATE INDEX CoachChangesByTurn \
        ON CoachChanges(TurnId, Seq DESC); \
    CREATE INDEX CoachChangesByEntry \
        ON CoachChanges(EntryId, Seq DESC);";

/// Schema 5 (step 18, A): the player's profile in their own words, and `CoachChanges` rebuilt so
/// that a Coach change of a profile field is recorded and undoable (kind `profile`, the entry id is
/// the field's name, the previous writer is kept). SQLite cannot widen a CHECK in place.
pub(super) const V5_ADDITIONS_SQL: &str = "\
    CREATE TABLE PlayerProfile ( \
        Field TEXT PRIMARY KEY NOT NULL CHECK (Field IN ( \
            'style', 'mentalGame', 'timeManagement', 'strengths', 'weaknesses', 'other' \
        )), \
        Text TEXT NOT NULL, \
        Writer TEXT NOT NULL CHECK (Writer IN ('user', 'coach')), \
        UpdatedAt INTEGER NOT NULL \
    ); \
    CREATE TABLE CoachChanges_v5 ( \
        Seq INTEGER PRIMARY KEY AUTOINCREMENT, \
        Id TEXT NOT NULL UNIQUE, \
        ChangedAt INTEGER NOT NULL, \
        TurnId TEXT NOT NULL, \
        Action TEXT NOT NULL CHECK (Action IN ('written', 'changed', 'archived')), \
        EntryId TEXT NOT NULL, \
        EntryKind TEXT NOT NULL CHECK (EntryKind IN ('principle', 'note', 'coachNote', 'profile')), \
        EntryTitle TEXT NOT NULL, \
        PreviousTitle TEXT, \
        PreviousBody TEXT, \
        PreviousGroup TEXT, \
        PreviousWriter TEXT CHECK (PreviousWriter IS NULL OR PreviousWriter IN ('user', 'coach')), \
        Undone INTEGER NOT NULL DEFAULT 0 CHECK (Undone IN (0, 1)) \
    ); \
    INSERT INTO CoachChanges_v5 ( \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, Undone \
    ) \
    SELECT \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, NULL, Undone \
    FROM CoachChanges; \
    DROP TABLE CoachChanges; \
    ALTER TABLE CoachChanges_v5 RENAME TO CoachChanges; \
    CREATE INDEX CoachChangesByTurn \
        ON CoachChanges(TurnId, Seq DESC); \
    CREATE INDEX CoachChangesByEntry \
        ON CoachChanges(EntryId, Seq DESC);";

/// Schema 6: a lesson's board picture, as the id of a photo in the content-addressed photo store
/// (`scoresheet_photo_store`). The photo sweep reads this column as a mark source.
pub(super) const V6_ADDITIONS_SQL: &str = "ALTER TABLE Entries ADD COLUMN PictureId TEXT;";

/// Schema 7 (step 19, E): the player's chess background, a seventh profile field. `PlayerProfile`
/// is rebuilt with the field's CHECK widened (SQLite cannot widen a CHECK in place); its rows are
/// kept as they are.
pub(super) const V7_ADDITIONS_SQL: &str = "\
    CREATE TABLE PlayerProfile_v7 ( \
        Field TEXT PRIMARY KEY NOT NULL CHECK (Field IN ( \
            'style', 'mentalGame', 'timeManagement', 'strengths', 'weaknesses', 'other', \
            'background' \
        )), \
        Text TEXT NOT NULL, \
        Writer TEXT NOT NULL CHECK (Writer IN ('user', 'coach')), \
        UpdatedAt INTEGER NOT NULL \
    ); \
    INSERT INTO PlayerProfile_v7 (Field, Text, Writer, UpdatedAt) \
        SELECT Field, Text, Writer, UpdatedAt FROM PlayerProfile; \
    DROP TABLE PlayerProfile; \
    ALTER TABLE PlayerProfile_v7 RENAME TO PlayerProfile;";

/// Schema 9 (Coach step 21): the mark of the newest Coach change on an entry the player wrote and
/// on a material the Coach created (`CoachChangeId`, cleared by any write of the player), and
/// `CoachChanges` rebuilt so that a Coach change of a lesson and a Coach-created material are
/// recorded, with the mark the change replaced (`PreviousCoachChangeId`). SQLite cannot widen a
/// CHECK in place.
pub(super) const V9_ADDITIONS_SQL: &str = "\
    ALTER TABLE Entries ADD COLUMN CoachChangeId TEXT; \
    ALTER TABLE TrainingMaterials ADD COLUMN CoachChangeId TEXT; \
    CREATE TABLE CoachChanges_v9 ( \
        Seq INTEGER PRIMARY KEY AUTOINCREMENT, \
        Id TEXT NOT NULL UNIQUE, \
        ChangedAt INTEGER NOT NULL, \
        TurnId TEXT NOT NULL, \
        Action TEXT NOT NULL CHECK (Action IN ('written', 'changed', 'archived')), \
        EntryId TEXT NOT NULL, \
        EntryKind TEXT NOT NULL CHECK (EntryKind IN ( \
            'principle', 'lesson', 'note', 'coachNote', 'profile', 'material' \
        )), \
        EntryTitle TEXT NOT NULL, \
        PreviousTitle TEXT, \
        PreviousBody TEXT, \
        PreviousGroup TEXT, \
        PreviousWriter TEXT CHECK (PreviousWriter IS NULL OR PreviousWriter IN ('user', 'coach')), \
        PreviousCoachChangeId TEXT, \
        Undone INTEGER NOT NULL DEFAULT 0 CHECK (Undone IN (0, 1)) \
    ); \
    INSERT INTO CoachChanges_v9 ( \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, Undone \
    ) \
    SELECT \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, NULL, Undone \
    FROM CoachChanges; \
    DROP TABLE CoachChanges; \
    ALTER TABLE CoachChanges_v9 RENAME TO CoachChanges; \
    CREATE INDEX CoachChangesByTurn \
        ON CoachChanges(TurnId, Seq DESC); \
    CREATE INDEX CoachChangesByEntry \
        ON CoachChanges(EntryId, Seq DESC);";

/// Schema 10 (Coach write access, area 1): who wrote a game note (`Writer`) and the mark of the
/// newest Coach change on it (`CoachChangeId`, cleared by any save of the player), and
/// `CoachChanges` rebuilt so that a Coach change of a game note is recorded with the complete note
/// it replaced (`PreviousGameNote`, JSON). SQLite cannot widen a CHECK in place.
pub(super) const V10_ADDITIONS_SQL: &str = "\
    ALTER TABLE GameNotes ADD COLUMN Writer TEXT NOT NULL DEFAULT 'user' \
        CHECK (Writer IN ('user', 'coach')); \
    ALTER TABLE GameNotes ADD COLUMN CoachChangeId TEXT; \
    CREATE TABLE CoachChanges_v10 ( \
        Seq INTEGER PRIMARY KEY AUTOINCREMENT, \
        Id TEXT NOT NULL UNIQUE, \
        ChangedAt INTEGER NOT NULL, \
        TurnId TEXT NOT NULL, \
        Action TEXT NOT NULL CHECK (Action IN ('written', 'changed', 'archived')), \
        EntryId TEXT NOT NULL, \
        EntryKind TEXT NOT NULL CHECK (EntryKind IN ( \
            'principle', 'lesson', 'note', 'coachNote', 'profile', 'material', 'gameNote' \
        )), \
        EntryTitle TEXT NOT NULL, \
        PreviousTitle TEXT, \
        PreviousBody TEXT, \
        PreviousGroup TEXT, \
        PreviousWriter TEXT CHECK (PreviousWriter IS NULL OR PreviousWriter IN ('user', 'coach')), \
        PreviousCoachChangeId TEXT, \
        PreviousGameNote TEXT, \
        Undone INTEGER NOT NULL DEFAULT 0 CHECK (Undone IN (0, 1)) \
    ); \
    INSERT INTO CoachChanges_v10 ( \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, Undone \
    ) \
    SELECT \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        NULL, Undone \
    FROM CoachChanges; \
    DROP TABLE CoachChanges; \
    ALTER TABLE CoachChanges_v10 RENAME TO CoachChanges; \
    CREATE INDEX CoachChangesByTurn \
        ON CoachChanges(TurnId, Seq DESC); \
    CREATE INDEX CoachChangesByEntry \
        ON CoachChanges(EntryId, Seq DESC);";

/// `CoachChanges` rebuilt so that a Coach change of a stored game's comments (area 2) is recorded
/// with the game content its undo restores (`PreviousGame`, JSON).
pub(super) const V11_ADDITIONS_SQL: &str = "\
    CREATE TABLE CoachChanges_v11 ( \
        Seq INTEGER PRIMARY KEY AUTOINCREMENT, \
        Id TEXT NOT NULL UNIQUE, \
        ChangedAt INTEGER NOT NULL, \
        TurnId TEXT NOT NULL, \
        Action TEXT NOT NULL CHECK (Action IN ('written', 'changed', 'archived')), \
        EntryId TEXT NOT NULL, \
        EntryKind TEXT NOT NULL CHECK (EntryKind IN ( \
            'principle', 'lesson', 'note', 'coachNote', 'profile', 'material', 'gameNote', \
            'gameComment' \
        )), \
        EntryTitle TEXT NOT NULL, \
        PreviousTitle TEXT, \
        PreviousBody TEXT, \
        PreviousGroup TEXT, \
        PreviousWriter TEXT CHECK (PreviousWriter IS NULL OR PreviousWriter IN ('user', 'coach')), \
        PreviousCoachChangeId TEXT, \
        PreviousGameNote TEXT, \
        PreviousGame TEXT, \
        Undone INTEGER NOT NULL DEFAULT 0 CHECK (Undone IN (0, 1)) \
    ); \
    INSERT INTO CoachChanges_v11 ( \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, PreviousGame, Undone \
    ) \
    SELECT \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, NULL, Undone \
    FROM CoachChanges; \
    DROP TABLE CoachChanges; \
    ALTER TABLE CoachChanges_v11 RENAME TO CoachChanges; \
    CREATE INDEX CoachChangesByTurn \
        ON CoachChanges(TurnId, Seq DESC); \
    CREATE INDEX CoachChangesByEntry \
        ON CoachChanges(EntryId, Seq DESC);";

/// Coach write access, area 3 (the training side): `CoachChanges` rebuilt to admit the plan,
/// tasks, dates, session notes and reviews, the `deleted` action, and `PreviousRow` (the JSON
/// snapshot of the item before a change or delete); the training tables gain the Coach's mark
/// (`CoachChangeId`) and their writer (`Writer`: `user` for every existing row, except a material
/// the Coach created and the player has not touched since, which stays the Coach's).
pub(super) const V12_ADDITIONS_SQL: &str = "\
    CREATE TABLE CoachChanges_v12 ( \
        Seq INTEGER PRIMARY KEY AUTOINCREMENT, \
        Id TEXT NOT NULL UNIQUE, \
        ChangedAt INTEGER NOT NULL, \
        TurnId TEXT NOT NULL, \
        Action TEXT NOT NULL CHECK (Action IN ('written', 'changed', 'archived', 'deleted')), \
        EntryId TEXT NOT NULL, \
        EntryKind TEXT NOT NULL CHECK (EntryKind IN ( \
            'principle', 'lesson', 'note', 'coachNote', 'profile', 'material', 'gameNote', \
            'gameComment', 'plan', 'task', 'event', 'sessionNote', 'review' \
        )), \
        EntryTitle TEXT NOT NULL, \
        PreviousTitle TEXT, \
        PreviousBody TEXT, \
        PreviousGroup TEXT, \
        PreviousWriter TEXT CHECK (PreviousWriter IS NULL OR PreviousWriter IN ('user', 'coach')), \
        PreviousCoachChangeId TEXT, \
        PreviousGameNote TEXT, \
        PreviousGame TEXT, \
        PreviousRow TEXT, \
        Undone INTEGER NOT NULL DEFAULT 0 CHECK (Undone IN (0, 1)) \
    ); \
    INSERT INTO CoachChanges_v12 ( \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, PreviousGame, PreviousRow, Undone \
    ) \
    SELECT \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, PreviousGame, NULL, Undone \
    FROM CoachChanges; \
    DROP TABLE CoachChanges; \
    ALTER TABLE CoachChanges_v12 RENAME TO CoachChanges; \
    CREATE INDEX CoachChangesByTurn \
        ON CoachChanges(TurnId, Seq DESC); \
    CREATE INDEX CoachChangesByEntry \
        ON CoachChanges(EntryId, Seq DESC); \
    ALTER TABLE TrainingPlan ADD COLUMN CoachChangeId TEXT; \
    ALTER TABLE TrainingPlan ADD COLUMN Writer TEXT NOT NULL DEFAULT 'user' \
        CHECK (Writer IN ('user', 'coach')); \
    ALTER TABLE TrainingTasks ADD COLUMN CoachChangeId TEXT; \
    ALTER TABLE TrainingTasks ADD COLUMN Writer TEXT NOT NULL DEFAULT 'user' \
        CHECK (Writer IN ('user', 'coach')); \
    ALTER TABLE CalendarEvents ADD COLUMN CoachChangeId TEXT; \
    ALTER TABLE CalendarEvents ADD COLUMN Writer TEXT NOT NULL DEFAULT 'user' \
        CHECK (Writer IN ('user', 'coach')); \
    ALTER TABLE TrainingSessionNotes ADD COLUMN CoachChangeId TEXT; \
    ALTER TABLE TrainingSessionNotes ADD COLUMN Writer TEXT NOT NULL DEFAULT 'user' \
        CHECK (Writer IN ('user', 'coach')); \
    ALTER TABLE TrainingReviews ADD COLUMN CoachChangeId TEXT; \
    ALTER TABLE TrainingReviews ADD COLUMN Writer TEXT NOT NULL DEFAULT 'user' \
        CHECK (Writer IN ('user', 'coach')); \
    ALTER TABLE TrainingMaterials ADD COLUMN Writer TEXT NOT NULL DEFAULT 'user' \
        CHECK (Writer IN ('user', 'coach')); \
    UPDATE TrainingMaterials SET Writer = 'coach' WHERE CoachChangeId IS NOT NULL;";

/// Optional origin of the stored Library or database game on each game note (schema 13).
pub(super) const V13_ADDITIONS_SQL: &str = "\
    ALTER TABLE GameNotes ADD COLUMN OriginSourceId TEXT; \
    ALTER TABLE GameNotes ADD COLUMN OriginContentId TEXT; \
    ALTER TABLE GameNotes ADD COLUMN OriginRowNumberHint INTEGER;";

/// Schema 14: procedure kind, WhenToUse on Entries, PreviousWhenToUse on CoachChanges. SQLite
/// cannot widen a CHECK in place, so both tables are rebuilt.
pub(super) const V14_ADDITIONS_SQL: &str = "\
    CREATE TABLE Entries_v14 ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        Kind TEXT NOT NULL CHECK (Kind IN ('principle', 'lesson', 'note', 'coachNote', 'procedure')), \
        Writer TEXT NOT NULL DEFAULT 'user' CHECK (Writer IN ('user', 'coach')), \
        Title TEXT NOT NULL, \
        Body TEXT NOT NULL, \
        GroupName TEXT, \
        Source TEXT, \
        InFocus INTEGER NOT NULL DEFAULT 0 CHECK (InFocus IN (0, 1)), \
        Archived INTEGER NOT NULL DEFAULT 0 CHECK (Archived IN (0, 1)), \
        PositionFen TEXT, \
        Orientation TEXT CHECK (Orientation IS NULL OR Orientation IN ('white', 'black')), \
        LineSan TEXT, \
        SearchText TEXT NOT NULL, \
        CreatedAt INTEGER NOT NULL, \
        UpdatedAt INTEGER NOT NULL, \
        PictureId TEXT, \
        CoachChangeId TEXT, \
        WhenToUse TEXT, \
        CHECK (Kind != 'lesson' OR Writer = 'user'), \
        CHECK ((Kind = 'procedure' AND WhenToUse IS NOT NULL) \
            OR (Kind != 'procedure' AND WhenToUse IS NULL)) \
    ); \
    INSERT INTO Entries_v14 ( \
        Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
        PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt, \
        PictureId, CoachChangeId, WhenToUse \
    ) \
    SELECT \
        Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
        PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt, \
        PictureId, CoachChangeId, NULL \
    FROM Entries; \
    DROP TABLE Entries; \
    ALTER TABLE Entries_v14 RENAME TO Entries; \
    CREATE INDEX EntriesListOrder \
        ON Entries(Kind, Archived, InFocus DESC, GroupName, UpdatedAt DESC, Id ASC); \
    CREATE TABLE CoachChanges_v14 ( \
        Seq INTEGER PRIMARY KEY AUTOINCREMENT, \
        Id TEXT NOT NULL UNIQUE, \
        ChangedAt INTEGER NOT NULL, \
        TurnId TEXT NOT NULL, \
        Action TEXT NOT NULL CHECK (Action IN ('written', 'changed', 'archived', 'deleted')), \
        EntryId TEXT NOT NULL, \
        EntryKind TEXT NOT NULL CHECK (EntryKind IN ( \
            'principle', 'lesson', 'note', 'coachNote', 'profile', 'material', 'gameNote', \
            'gameComment', 'plan', 'task', 'event', 'sessionNote', 'review', 'procedure' \
        )), \
        EntryTitle TEXT NOT NULL, \
        PreviousTitle TEXT, \
        PreviousBody TEXT, \
        PreviousGroup TEXT, \
        PreviousWriter TEXT CHECK (PreviousWriter IS NULL OR PreviousWriter IN ('user', 'coach')), \
        PreviousCoachChangeId TEXT, \
        PreviousGameNote TEXT, \
        PreviousGame TEXT, \
        PreviousRow TEXT, \
        PreviousWhenToUse TEXT, \
        Undone INTEGER NOT NULL DEFAULT 0 CHECK (Undone IN (0, 1)) \
    ); \
    INSERT INTO CoachChanges_v14 ( \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, PreviousGame, PreviousRow, PreviousWhenToUse, Undone \
    ) \
    SELECT \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, PreviousGame, PreviousRow, NULL, Undone \
    FROM CoachChanges; \
    DROP TABLE CoachChanges; \
    ALTER TABLE CoachChanges_v14 RENAME TO CoachChanges; \
    CREATE INDEX CoachChangesByTurn \
        ON CoachChanges(TurnId, Seq DESC); \
    CREATE INDEX CoachChangesByEntry \
        ON CoachChanges(EntryId, Seq DESC);";

/// Schema 15: drop the lesson-writer CHECK, add lesson origin columns, PreviousLesson snapshot.
pub(super) const V15_ADDITIONS_SQL: &str = "\
    CREATE TABLE Entries_v15 ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        Kind TEXT NOT NULL CHECK (Kind IN ('principle', 'lesson', 'note', 'coachNote', 'procedure')), \
        Writer TEXT NOT NULL DEFAULT 'user' CHECK (Writer IN ('user', 'coach')), \
        Title TEXT NOT NULL, \
        Body TEXT NOT NULL, \
        GroupName TEXT, \
        Source TEXT, \
        InFocus INTEGER NOT NULL DEFAULT 0 CHECK (InFocus IN (0, 1)), \
        Archived INTEGER NOT NULL DEFAULT 0 CHECK (Archived IN (0, 1)), \
        PositionFen TEXT, \
        Orientation TEXT CHECK (Orientation IS NULL OR Orientation IN ('white', 'black')), \
        LineSan TEXT, \
        SearchText TEXT NOT NULL, \
        CreatedAt INTEGER NOT NULL, \
        UpdatedAt INTEGER NOT NULL, \
        PictureId TEXT, \
        CoachChangeId TEXT, \
        WhenToUse TEXT, \
        OriginSourceId TEXT, \
        OriginContentId TEXT, \
        OriginRowNumberHint INTEGER, \
        OriginLabel TEXT, \
        OriginWhite TEXT, \
        CHECK ((Kind = 'procedure' AND WhenToUse IS NOT NULL) \
            OR (Kind != 'procedure' AND WhenToUse IS NULL)) \
    ); \
    INSERT INTO Entries_v15 ( \
        Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
        PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt, \
        PictureId, CoachChangeId, WhenToUse, OriginSourceId, OriginContentId, \
        OriginRowNumberHint, OriginLabel, OriginWhite \
    ) \
    SELECT \
        Id, Kind, Writer, Title, Body, GroupName, Source, InFocus, Archived, \
        PositionFen, Orientation, LineSan, SearchText, CreatedAt, UpdatedAt, \
        PictureId, CoachChangeId, WhenToUse, NULL, NULL, NULL, NULL, NULL \
    FROM Entries; \
    DROP TABLE Entries; \
    ALTER TABLE Entries_v15 RENAME TO Entries; \
    CREATE INDEX EntriesListOrder \
        ON Entries(Kind, Archived, InFocus DESC, GroupName, UpdatedAt DESC, Id ASC); \
    CREATE TABLE CoachChanges_v15 ( \
        Seq INTEGER PRIMARY KEY AUTOINCREMENT, \
        Id TEXT NOT NULL UNIQUE, \
        ChangedAt INTEGER NOT NULL, \
        TurnId TEXT NOT NULL, \
        Action TEXT NOT NULL CHECK (Action IN ('written', 'changed', 'archived', 'deleted')), \
        EntryId TEXT NOT NULL, \
        EntryKind TEXT NOT NULL CHECK (EntryKind IN ( \
            'principle', 'lesson', 'note', 'coachNote', 'profile', 'material', 'gameNote', \
            'gameComment', 'plan', 'task', 'event', 'sessionNote', 'review', 'procedure' \
        )), \
        EntryTitle TEXT NOT NULL, \
        PreviousTitle TEXT, \
        PreviousBody TEXT, \
        PreviousGroup TEXT, \
        PreviousWriter TEXT CHECK (PreviousWriter IS NULL OR PreviousWriter IN ('user', 'coach')), \
        PreviousCoachChangeId TEXT, \
        PreviousGameNote TEXT, \
        PreviousGame TEXT, \
        PreviousRow TEXT, \
        PreviousWhenToUse TEXT, \
        PreviousLesson TEXT, \
        Undone INTEGER NOT NULL DEFAULT 0 CHECK (Undone IN (0, 1)) \
    ); \
    INSERT INTO CoachChanges_v15 ( \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, PreviousGame, PreviousRow, PreviousWhenToUse, PreviousLesson, Undone \
    ) \
    SELECT \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, PreviousGame, PreviousRow, PreviousWhenToUse, NULL, Undone \
    FROM CoachChanges; \
    DROP TABLE CoachChanges; \
    ALTER TABLE CoachChanges_v15 RENAME TO CoachChanges; \
    CREATE INDEX CoachChangesByTurn \
        ON CoachChanges(TurnId, Seq DESC); \
    CREATE INDEX CoachChangesByEntry \
        ON CoachChanges(EntryId, Seq DESC);";

/// Schema 16: each lesson's spaced-repetition schedule for lesson training. No foreign key to
/// `Entries`, because migrations rebuild `Entries` under the same name; `delete_entry_row` removes
/// an entry's schedule together with the entry.
pub(super) const V16_ADDITIONS_SQL: &str = "\
    CREATE TABLE LessonReviews ( \
        EntryId TEXT PRIMARY KEY NOT NULL, \
        Due REAL NOT NULL CHECK (Due >= 0), \
        Stability REAL NOT NULL CHECK (Stability >= 0), \
        Difficulty REAL NOT NULL CHECK (Difficulty >= 0), \
        ElapsedDays INTEGER NOT NULL CHECK (ElapsedDays >= 0), \
        ScheduledDays INTEGER NOT NULL CHECK (ScheduledDays >= 0), \
        Reps INTEGER NOT NULL CHECK (Reps >= 0), \
        Lapses INTEGER NOT NULL CHECK (Lapses >= 0), \
        State TEXT NOT NULL CHECK (State IN ('new', 'learning', 'review', 'relearning')), \
        LastReview REAL CHECK (LastReview IS NULL OR LastReview >= 0), \
        UpdatedAt REAL NOT NULL \
    );";

/// Schema 17: a training material's source, series and status. `Status` replaces `Finished` (a
/// finished material is completed, every other one starts without a status). The snapshots an undo
/// puts back name columns, so a material snapshot's `Finished` becomes `Status` too; a record whose
/// snapshot is unreadable or has no `Finished` stays as it is.
pub(super) const V17_ADDITIONS_SQL: &str = "\
    ALTER TABLE TrainingMaterials ADD COLUMN Source TEXT; \
    ALTER TABLE TrainingMaterials ADD COLUMN Series TEXT; \
    ALTER TABLE TrainingMaterials ADD COLUMN Status TEXT \
        CHECK (Status IS NULL OR Status IN ('active', 'library', 'completed')); \
    UPDATE TrainingMaterials SET Status = 'completed' WHERE Finished = 1; \
    DROP INDEX TrainingMaterialsOrder; \
    ALTER TABLE TrainingMaterials DROP COLUMN Finished; \
    UPDATE CoachChanges \
        SET PreviousRow = json_set( \
            json_remove(PreviousRow, '$.Finished'), \
            '$.Status', \
            CASE json_extract(PreviousRow, '$.Finished') WHEN 1 THEN 'completed' END) \
        WHERE EntryKind = 'material' \
          AND CASE WHEN json_valid(PreviousRow) \
              THEN json_type(PreviousRow, '$.Finished') IS NOT NULL ELSE 0 END;";

/// Schema 18: the time class of a game note's game, from its time control. `NULL` while the note's
/// game states none the app has read: [`NotebookStore::fill_note_time_classes`] takes it from the
/// game's review, and until then the event's name decides ([`known_time_class_mask`]).
pub(super) const V18_ADDITIONS_SQL: &str = "\
    ALTER TABLE GameNotes ADD COLUMN TimeClass TEXT \
        CHECK (TimeClass IS NULL OR TimeClass IN ('bullet', 'blitz', 'rapid', 'classical'));";

/// Schema 19: `CoachChanges` rebuilt to admit the focus and restore actions, changes of the kinds of
/// mistake, and changes of games and repertoire chapters in their own stores.
pub(super) const V19_ADDITIONS_SQL: &str = "\
    CREATE TABLE CoachChanges_v19 ( \
        Seq INTEGER PRIMARY KEY AUTOINCREMENT, \
        Id TEXT NOT NULL UNIQUE, \
        ChangedAt INTEGER NOT NULL, \
        TurnId TEXT NOT NULL, \
        Action TEXT NOT NULL CHECK (Action IN ( \
            'written', 'changed', 'archived', 'deleted', 'focused', 'unfocused', 'restored' \
        )), \
        EntryId TEXT NOT NULL, \
        EntryKind TEXT NOT NULL CHECK (EntryKind IN ( \
            'principle', 'lesson', 'note', 'coachNote', 'profile', 'material', 'gameNote', \
            'gameComment', 'plan', 'task', 'event', 'sessionNote', 'review', 'procedure', \
            'mistakeKind', 'game', 'repertoire' \
        )), \
        EntryTitle TEXT NOT NULL, \
        PreviousTitle TEXT, \
        PreviousBody TEXT, \
        PreviousGroup TEXT, \
        PreviousWriter TEXT CHECK (PreviousWriter IS NULL OR PreviousWriter IN ('user', 'coach')), \
        PreviousCoachChangeId TEXT, \
        PreviousGameNote TEXT, \
        PreviousGame TEXT, \
        PreviousRow TEXT, \
        PreviousWhenToUse TEXT, \
        PreviousLesson TEXT, \
        Undone INTEGER NOT NULL DEFAULT 0 CHECK (Undone IN (0, 1)) \
    ); \
    INSERT INTO CoachChanges_v19 ( \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, PreviousGame, PreviousRow, PreviousWhenToUse, PreviousLesson, Undone \
    ) \
    SELECT \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, PreviousGame, PreviousRow, PreviousWhenToUse, PreviousLesson, Undone \
    FROM CoachChanges; \
    DROP TABLE CoachChanges; \
    ALTER TABLE CoachChanges_v19 RENAME TO CoachChanges; \
    CREATE INDEX CoachChangesByTurn \
        ON CoachChanges(TurnId, Seq DESC); \
    CREATE INDEX CoachChangesByEntry \
        ON CoachChanges(EntryId, Seq DESC);";

/// Schema 21: the notes on puzzles ([`super::puzzle_notes`]), and `CoachChanges` rebuilt to admit
/// the Coach's changes of them. `Id` is `<session>:<attempt>:<at>`. No foreign key to
/// `MistakeCategories`: a note keeps the kind's name it was written with.
///
/// The next version that rebuilds `CoachChanges` leaves out the CHECKs of `Action` and `EntryKind`:
/// reading a change already tests both words, and each new word cost a rebuild of the table.
pub(super) const V21_ADDITIONS_SQL: &str = "\
    CREATE TABLE PuzzleNotes ( \
        Id TEXT PRIMARY KEY NOT NULL, \
        SessionId TEXT NOT NULL, \
        Attempt INTEGER NOT NULL CHECK (Attempt > 0), \
        At INTEGER NOT NULL, \
        Exercise TEXT NOT NULL, \
        Fen TEXT NOT NULL, \
        Result TEXT NOT NULL CHECK (Result IN ('right', 'wrong')), \
        Hint INTEGER NOT NULL CHECK (Hint IN (0, 1)), \
        SolutionShown INTEGER NOT NULL CHECK (SolutionShown IN (0, 1)), \
        ResponseMs INTEGER NOT NULL, \
        Verdict TEXT, \
        Puzzle TEXT NOT NULL, \
        Category TEXT, \
        Text TEXT NOT NULL, \
        Writer TEXT NOT NULL DEFAULT 'user' CHECK (Writer IN ('user', 'coach')), \
        CoachChangeId TEXT, \
        CreatedAt INTEGER NOT NULL, \
        UpdatedAt INTEGER NOT NULL \
    ); \
    CREATE INDEX PuzzleNotesByAttempt ON PuzzleNotes(SessionId, Attempt, At DESC); \
    CREATE INDEX PuzzleNotesByTime ON PuzzleNotes(At); \
    CREATE TABLE CoachChanges_v21 ( \
        Seq INTEGER PRIMARY KEY AUTOINCREMENT, \
        Id TEXT NOT NULL UNIQUE, \
        ChangedAt INTEGER NOT NULL, \
        TurnId TEXT NOT NULL, \
        Action TEXT NOT NULL CHECK (Action IN ( \
            'written', 'changed', 'archived', 'deleted', 'focused', 'unfocused', 'restored' \
        )), \
        EntryId TEXT NOT NULL, \
        EntryKind TEXT NOT NULL CHECK (EntryKind IN ( \
            'principle', 'lesson', 'note', 'coachNote', 'profile', 'material', 'gameNote', \
            'gameComment', 'plan', 'task', 'event', 'sessionNote', 'review', 'procedure', \
            'mistakeKind', 'game', 'repertoire', 'puzzleNote' \
        )), \
        EntryTitle TEXT NOT NULL, \
        PreviousTitle TEXT, \
        PreviousBody TEXT, \
        PreviousGroup TEXT, \
        PreviousWriter TEXT CHECK (PreviousWriter IS NULL OR PreviousWriter IN ('user', 'coach')), \
        PreviousCoachChangeId TEXT, \
        PreviousGameNote TEXT, \
        PreviousGame TEXT, \
        PreviousRow TEXT, \
        PreviousWhenToUse TEXT, \
        PreviousLesson TEXT, \
        Undone INTEGER NOT NULL DEFAULT 0 CHECK (Undone IN (0, 1)) \
    ); \
    INSERT INTO CoachChanges_v21 ( \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, PreviousGame, PreviousRow, PreviousWhenToUse, PreviousLesson, Undone \
    ) \
    SELECT \
        Seq, Id, ChangedAt, TurnId, Action, EntryId, EntryKind, EntryTitle, \
        PreviousTitle, PreviousBody, PreviousGroup, PreviousWriter, PreviousCoachChangeId, \
        PreviousGameNote, PreviousGame, PreviousRow, PreviousWhenToUse, PreviousLesson, Undone \
    FROM CoachChanges; \
    DROP TABLE CoachChanges; \
    ALTER TABLE CoachChanges_v21 RENAME TO CoachChanges; \
    CREATE INDEX CoachChangesByTurn \
        ON CoachChanges(TurnId, Seq DESC); \
    CREATE INDEX CoachChangesByEntry \
        ON CoachChanges(EntryId, Seq DESC);";

/// The SQL of a new, empty notebook of `version`: every step up to it.
pub(super) fn notebook_schema_sql(version: i32) -> String {
    let steps: String = steps_up_to(version).map(|step| step.sql).collect();
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {steps} \
         PRAGMA user_version = {version}; \
         COMMIT;"
    )
}

pub(super) enum MigrationStepOutcome {
    Migrated(BoundConnection<Connection>),
    Damaged(String),
    Unavailable(String),
    Cancelled,
}

pub(super) fn run_migration_step(
    dir: &AuthorizedDir,
    step: &SchemaStep,
    cancel: &CancellationToken,
    #[cfg(test)] fault: Option<MigrationFault>,
) -> MigrationStepOutcome {
    if cancel.is_cancelled() {
        return MigrationStepOutcome::Cancelled;
    }

    let from_version = step.version - 1;
    let from_required_tables = required_tables(from_version);
    let backup_name = migration_backup_name(step.version);
    let tmp_name = migration_tmp_name(step.version);

    // Validate the old version's integrity and required tables before copying or migrating;
    // a corrupt old file stays Damaged, untouched and not copied.
    if let Err(error) =
        validate_existing_readonly(dir, NOTEBOOK_FILE_NAME, from_version, &from_required_tables)
    {
        return MigrationStepOutcome::Damaged(format!(
            "version {} notebook validation failed: {error}",
            from_version
        ));
    }

    #[cfg(test)]
    if matches!(fault, Some(MigrationFault::CancelBeforeBackup)) {
        cancel.cancel();
    }
    if cancel.is_cancelled() {
        return MigrationStepOutcome::Cancelled;
    }

    // Copy to backups/<tmp>, validate, then rename to backups/<backup> unless it already exists.
    let backups_dir = match dir.ensure_child(OsStr::new(BACKUPS_DIR_NAME)) {
        Ok(backups_dir) => backups_dir,
        Err(error) => {
            return MigrationStepOutcome::Unavailable(format!(
                "migration backup directory failed: {error}"
            ));
        }
    };

    let backup_exists = match entry_exists(&backups_dir, &backup_name) {
        Ok(exists) => exists,
        Err(reason) => {
            return MigrationStepOutcome::Unavailable(format!(
                "migration backup check failed: {reason}"
            ));
        }
    };

    if !backup_exists {
        let tmp_os = OsStr::new(&tmp_name);
        // Overwrite any leftover .tmp file.
        remove_file_if_present(&backups_dir, tmp_os);

        let created = create_and_sync_regular_file(&backups_dir, tmp_os);
        if let Err(error) = created {
            remove_file_if_present(&backups_dir, tmp_os);
            return MigrationStepOutcome::Unavailable(format!(
                "migration backup temp file creation failed: {error}"
            ));
        }

        let source_target = match dir.database_target(OsStr::new(NOTEBOOK_FILE_NAME)) {
            Ok(target) => target,
            Err(error) => {
                remove_file_if_present(&backups_dir, tmp_os);
                return MigrationStepOutcome::Unavailable(format!(
                    "migration backup source target failed: {error}"
                ));
            }
        };
        let dest_target = match backups_dir.database_target(tmp_os) {
            Ok(target) => target,
            Err(error) => {
                remove_file_if_present(&backups_dir, tmp_os);
                return MigrationStepOutcome::Unavailable(format!(
                    "migration backup dest target failed: {error}"
                ));
            }
        };

        let copy_result = {
            #[cfg(test)]
            if matches!(fault, Some(MigrationFault::FailBackupCopy)) {
                Err(Error::Conflict(
                    "injected migration backup copy failure".into(),
                ))
            } else {
                backup_bound_database(&source_target, &dest_target, cancel)
            }
            #[cfg(not(test))]
            backup_bound_database(&source_target, &dest_target, cancel)
        };
        if let Err(error) = copy_result {
            remove_file_if_present(&backups_dir, tmp_os);
            if matches!(error, Error::Cancellation) || cancel.is_cancelled() {
                return MigrationStepOutcome::Cancelled;
            }
            return MigrationStepOutcome::Unavailable(format!(
                "migration backup copy failed: {error}"
            ));
        }

        if cancel.is_cancelled() {
            remove_file_if_present(&backups_dir, tmp_os);
            return MigrationStepOutcome::Cancelled;
        }

        if let Err(error) =
            validate_existing_readonly(&backups_dir, &tmp_name, from_version, &from_required_tables)
        {
            remove_file_if_present(&backups_dir, tmp_os);
            return MigrationStepOutcome::Unavailable(format!(
                "migration backup integrity check failed: {error}"
            ));
        }

        let rename_result = {
            #[cfg(test)]
            if matches!(fault, Some(MigrationFault::FailBackupRename)) {
                Err(Error::Io(Box::new(std::io::Error::other(
                    "injected migration backup rename failure",
                ))))
            } else {
                rename_identified_regular_file(&backups_dir, tmp_os, OsStr::new(&backup_name))
            }
            #[cfg(not(test))]
            rename_identified_regular_file(&backups_dir, tmp_os, OsStr::new(&backup_name))
        };
        match rename_result {
            Ok(AtomicFileOutcome::DurableCommit) => {}
            Ok(AtomicFileOutcome::CommittedDurabilityUncertain(error)) => {
                log::warn!(
                    "notebook: migration backup durability uncertain (category=migration_backup_durability): {error}"
                );
            }
            Err(error) => {
                remove_file_if_present(&backups_dir, tmp_os);
                return MigrationStepOutcome::Unavailable(format!(
                    "migration backup rename failed: {error}"
                ));
            }
        }
    }

    #[cfg(test)]
    if matches!(fault, Some(MigrationFault::CancelBeforeMigration)) {
        cancel.cancel();
    }
    if cancel.is_cancelled() {
        return MigrationStepOutcome::Cancelled;
    }

    let connection = match open_existing_and_validate(
        dir,
        NOTEBOOK_FILE_NAME,
        from_version,
        &from_required_tables,
    ) {
        Ok(connection) => connection,
        Err(error) => {
            return MigrationStepOutcome::Unavailable(format!(
                "migration open v{} notebook failed: {error}",
                from_version
            ));
        }
    };

    let migration_result: Result<(), Error> =
        sqlite_cancellation::with_sqlite_cancellation(cancel, || {
            let tx = connection
                .unchecked_transaction()
                .map_err(|error| Error::Conflict(format!("migration tx begin failed: {error}")))?;
            tx.execute_batch(step.sql).map_err(|error| {
                Error::Conflict(format!("migration schema batch failed: {error}"))
            })?;
            #[cfg(test)]
            if matches!(fault, Some(MigrationFault::FailMigrationSql)) {
                return Err(Error::Conflict("injected migration SQL failure".into()));
            }
            tx.execute_batch(&format!("PRAGMA user_version = {};", step.version))
                .map_err(|error| {
                    Error::Conflict(format!("migration user_version update failed: {error}"))
                })?;
            tx.commit()
                .map_err(|error| Error::Conflict(format!("migration tx commit failed: {error}")))?;
            Ok::<(), Error>(())
        });

    match migration_result {
        Ok(()) => MigrationStepOutcome::Migrated(connection),
        Err(Error::Cancellation) => MigrationStepOutcome::Cancelled,
        Err(error) if cancel.is_cancelled() => {
            let _ = error;
            MigrationStepOutcome::Cancelled
        }
        Err(error) => MigrationStepOutcome::Unavailable(format!(
            "migration v{}->v{} failed: {error}",
            from_version, step.version
        )),
    }
}

pub(super) fn migrate_notebook_from(
    dir: AuthorizedDir,
    start_version: i32,
    cancel: &CancellationToken,
    #[cfg(test)] mut fault: Option<TargetedMigrationFault>,
) -> OpenOutcome<OpenNotebook> {
    let steps: Vec<&SchemaStep> = SCHEMA_STEPS
        .iter()
        .filter(|step| step.version > start_version)
        .collect();
    if steps.is_empty() {
        return OpenOutcome::Damaged(format!(
            "unsupported notebook schema version {start_version}"
        ));
    }

    let mut final_connection: Option<BoundConnection<Connection>> = None;
    for (idx, step) in steps.iter().enumerate() {
        #[cfg(test)]
        let step_fault = match fault {
            Some(targeted)
                if targeted.to_version.is_none() || targeted.to_version == Some(step.version) =>
            {
                fault = None;
                Some(targeted.fault)
            }
            _ => None,
        };

        match run_migration_step(
            &dir,
            step,
            cancel,
            #[cfg(test)]
            step_fault,
        ) {
            MigrationStepOutcome::Migrated(conn) => {
                if idx + 1 == steps.len() {
                    final_connection = Some(conn);
                }
            }
            MigrationStepOutcome::Damaged(reason) => return OpenOutcome::Damaged(reason),
            MigrationStepOutcome::Unavailable(reason) => return OpenOutcome::Unavailable(reason),
            MigrationStepOutcome::Cancelled => return OpenOutcome::Cancelled,
        }
    }

    match final_connection {
        Some(connection) => OpenOutcome::Opened(OpenNotebook {
            connection,
            coach_dir: dir,
            last_backup_attempt_date: None,
            backups_inspect_error_logged: false,
        }),
        None => OpenOutcome::Unavailable("migration produced no open connection".into()),
    }
}

pub(super) fn open_notebook_store(
    app_data: &AppDataDir,
    cancel: &CancellationToken,
    #[cfg(test)] fault: Option<TargetedMigrationFault>,
) -> OpenOutcome<OpenNotebook> {
    if cancel.is_cancelled() {
        return OpenOutcome::Cancelled;
    }

    let dir = match open_coach_dir(app_data) {
        Ok(dir) => dir,
        Err(reason) => return OpenOutcome::Unavailable(reason),
    };

    let existing = match entry_exists(&dir, NOTEBOOK_FILE_NAME) {
        Ok(exists) => exists,
        Err(reason) => return OpenOutcome::Damaged(reason),
    };

    if existing {
        return match open_existing_and_validate(
            &dir,
            NOTEBOOK_FILE_NAME,
            SCHEMA_VERSION,
            &required_tables(SCHEMA_VERSION),
        ) {
            Ok(connection) => OpenOutcome::Opened(OpenNotebook {
                connection,
                coach_dir: dir,
                last_backup_attempt_date: None,
                backups_inspect_error_logged: false,
            }),
            Err(OpenExistingError::TooNew { found, expected }) => OpenOutcome::TooNew(format!(
                "notebook schema version {found} is newer than supported {expected}"
            )),
            Err(OpenExistingError::WrongVersion {
                found: found @ 1..SCHEMA_VERSION,
                ..
            }) => migrate_notebook_from(
                dir,
                found,
                cancel,
                #[cfg(test)]
                fault,
            ),
            Err(error) => OpenOutcome::Damaged(error.to_string()),
        };
    }

    let schema_sql = notebook_schema_sql(SCHEMA_VERSION);
    match create_fresh_database(&dir, NOTEBOOK_FILE_NAME, &schema_sql) {
        Ok(connection) => OpenOutcome::Opened(OpenNotebook {
            connection,
            coach_dir: dir,
            last_backup_attempt_date: None,
            backups_inspect_error_logged: false,
        }),
        Err(reason) => OpenOutcome::Unavailable(reason),
    }
}
