//! Schema versions, required tables and SQL for every notebook version, the migration steps
//! between them, and opening the store.

use super::*;

pub(super) const SCHEMA_VERSION_V1: i32 = 1;
pub(super) const SCHEMA_VERSION_V2: i32 = 2;
pub(super) const SCHEMA_VERSION_V3: i32 = 3;
pub(super) const SCHEMA_VERSION_V4: i32 = 4;
pub(super) const SCHEMA_VERSION_V5: i32 = 5;
pub(super) const SCHEMA_VERSION_V6: i32 = 6;
pub(super) const SCHEMA_VERSION_V7: i32 = 7;
pub(super) const SCHEMA_VERSION_V8: i32 = 8;
pub(super) const SCHEMA_VERSION_V9: i32 = 9;
pub(super) const SCHEMA_VERSION_V10: i32 = 10;
pub(super) const SCHEMA_VERSION_V11: i32 = 11;
pub(super) const SCHEMA_VERSION_V12: i32 = 12;
pub(super) const SCHEMA_VERSION_V13: i32 = 13;
pub(super) const SCHEMA_VERSION_V14: i32 = 14;
pub(super) const SCHEMA_VERSION_V15: i32 = 15;
pub(super) const SCHEMA_VERSION_V16: i32 = 16;
pub(super) const SCHEMA_VERSION_V17: i32 = 17;
pub(super) const SCHEMA_VERSION_V18: i32 = 18;
pub(super) const SCHEMA_VERSION_V19: i32 = 19;
pub(super) const SCHEMA_VERSION_V20: i32 = 20;
pub(super) const SCHEMA_VERSION_V21: i32 = 21;
pub(super) const SCHEMA_VERSION_V22: i32 = 22;
pub(super) const SCHEMA_VERSION_V23: i32 = 23;
pub(super) const SCHEMA_VERSION: i32 = SCHEMA_VERSION_V23;
pub(super) const NOTEBOOK_V1_REQUIRED_TABLES: &[&str] = &["Entries"];
pub(super) const NOTEBOOK_V2_REQUIRED_TABLES: &[&str] = &[
    "Entries",
    "NotebookMeta",
    "MistakeCategories",
    "GameNotes",
    "GameNoteTakeaways",
    "GameNotePrincipleMarks",
];
pub(super) const NOTEBOOK_V3_REQUIRED_TABLES: &[&str] = &[
    "Entries",
    "NotebookMeta",
    "MistakeCategories",
    "GameNotes",
    "GameNoteTakeaways",
    "GameNotePrincipleMarks",
    "TrainingPlan",
    "TrainingAreas",
    "TrainingReviewQuestions",
    "TrainingMaterials",
    "TrainingSessionNotes",
    "TrainingReviews",
];
pub(super) const NOTEBOOK_V4_REQUIRED_TABLES: &[&str] = &[
    "Entries",
    "NotebookMeta",
    "MistakeCategories",
    "GameNotes",
    "GameNoteTakeaways",
    "GameNotePrincipleMarks",
    "TrainingPlan",
    "TrainingAreas",
    "TrainingReviewQuestions",
    "TrainingMaterials",
    "TrainingSessionNotes",
    "TrainingReviews",
    "CoachChanges",
];
/// Schema 6 adds a column only, so version 5 requires the same tables.
pub(super) const NOTEBOOK_V5_REQUIRED_TABLES: &[&str] = NOTEBOOK_V7_REQUIRED_TABLES;
/// Schema 7 rebuilds a table under the same name, so version 6 requires the same tables.
pub(super) const NOTEBOOK_V6_REQUIRED_TABLES: &[&str] = NOTEBOOK_V7_REQUIRED_TABLES;
pub(super) const NOTEBOOK_V7_REQUIRED_TABLES: &[&str] = &[
    "Entries",
    "NotebookMeta",
    "MistakeCategories",
    "GameNotes",
    "GameNoteTakeaways",
    "GameNotePrincipleMarks",
    "TrainingPlan",
    "TrainingAreas",
    "TrainingReviewQuestions",
    "TrainingMaterials",
    "TrainingSessionNotes",
    "TrainingReviews",
    "CoachChanges",
    "PlayerProfile",
];
/// Schema 9 adds columns and rebuilds a table under the same name, so version 8 requires the
/// same tables.
pub(super) const NOTEBOOK_V8_REQUIRED_TABLES: &[&str] = NOTEBOOK_V15_REQUIRED_TABLES;
/// Schema 10 adds columns and rebuilds a table under the same name, so version 9 requires the
/// same tables.
pub(super) const NOTEBOOK_V9_REQUIRED_TABLES: &[&str] = NOTEBOOK_V15_REQUIRED_TABLES;
/// Schema 11 rebuilds a table under the same name, so version 10 requires the same tables.
pub(super) const NOTEBOOK_V10_REQUIRED_TABLES: &[&str] = NOTEBOOK_V15_REQUIRED_TABLES;
/// Schema 12 adds columns and rebuilds a table under the same name, so version 11 requires the
/// same tables.
pub(super) const NOTEBOOK_V11_REQUIRED_TABLES: &[&str] = NOTEBOOK_V15_REQUIRED_TABLES;
/// Schema 13 adds nullable origin columns on GameNotes, so version 12 requires the same tables.
pub(super) const NOTEBOOK_V12_REQUIRED_TABLES: &[&str] = NOTEBOOK_V15_REQUIRED_TABLES;
/// Schema 14 rebuilds Entries and CoachChanges under the same names, so version 13 requires the
/// same tables.
pub(super) const NOTEBOOK_V13_REQUIRED_TABLES: &[&str] = NOTEBOOK_V15_REQUIRED_TABLES;
/// Schema 15 rebuilds Entries and CoachChanges under the same names, so version 14 requires the
/// same tables.
pub(super) const NOTEBOOK_V14_REQUIRED_TABLES: &[&str] = NOTEBOOK_V15_REQUIRED_TABLES;
/// Schema 16 adds `LessonReviews`, so version 15 requires the tables before it.
pub(super) const NOTEBOOK_V15_REQUIRED_TABLES: &[&str] = &[
    "Entries",
    "NotebookMeta",
    "MistakeCategories",
    "GameNotes",
    "GameNoteTakeaways",
    "GameNotePrincipleMarks",
    "TrainingPlan",
    "TrainingAreas",
    "TrainingReviewQuestions",
    "TrainingMaterials",
    "TrainingSessionNotes",
    "TrainingReviews",
    "CoachChanges",
    "PlayerProfile",
    "TrainingTasks",
    "CalendarEvents",
];
/// Schema 17 changes `TrainingMaterials` only, so version 16 requires the same tables.
pub(super) const NOTEBOOK_V16_REQUIRED_TABLES: &[&str] = NOTEBOOK_V19_REQUIRED_TABLES;
/// Schemas 18 and 19 add no table; schema 20 adds `AutoLoggedSessions`, so version 19 requires the
/// tables before it.
pub(super) const NOTEBOOK_V19_REQUIRED_TABLES: &[&str] = &[
    "Entries",
    "NotebookMeta",
    "MistakeCategories",
    "GameNotes",
    "GameNoteTakeaways",
    "GameNotePrincipleMarks",
    "TrainingPlan",
    "TrainingAreas",
    "TrainingReviewQuestions",
    "TrainingMaterials",
    "TrainingSessionNotes",
    "TrainingReviews",
    "CoachChanges",
    "PlayerProfile",
    "TrainingTasks",
    "CalendarEvents",
    "LessonReviews",
];
pub(super) const NOTEBOOK_V20_REQUIRED_TABLES: &[&str] = &[
    "Entries",
    "NotebookMeta",
    "MistakeCategories",
    "GameNotes",
    "GameNoteTakeaways",
    "GameNotePrincipleMarks",
    "TrainingPlan",
    "TrainingAreas",
    "TrainingReviewQuestions",
    "TrainingMaterials",
    "TrainingSessionNotes",
    "TrainingReviews",
    "CoachChanges",
    "PlayerProfile",
    "TrainingTasks",
    "CalendarEvents",
    "LessonReviews",
    "AutoLoggedSessions",
];
/// Schema 22 adds a column only, so version 21 requires the same tables.
pub(super) const NOTEBOOK_V21_REQUIRED_TABLES: &[&str] = NOTEBOOK_REQUIRED_TABLES;
/// Schema 23 adds a column only, so version 22 requires the same tables.
pub(super) const NOTEBOOK_V22_REQUIRED_TABLES: &[&str] = NOTEBOOK_REQUIRED_TABLES;
pub(super) const NOTEBOOK_REQUIRED_TABLES: &[&str] = &[
    "Entries",
    "NotebookMeta",
    "MistakeCategories",
    "GameNotes",
    "GameNoteTakeaways",
    "GameNotePrincipleMarks",
    "TrainingPlan",
    "TrainingAreas",
    "TrainingReviewQuestions",
    "TrainingMaterials",
    "TrainingSessionNotes",
    "TrainingReviews",
    "CoachChanges",
    "PlayerProfile",
    "TrainingTasks",
    "CalendarEvents",
    "LessonReviews",
    "AutoLoggedSessions",
    "PuzzleNotes",
];
pub(super) const MIGRATION_V2_BACKUP_NAME: &str = "notebook-before-v2.db3";
pub(super) const MIGRATION_V2_TMP_NAME: &str = "notebook-before-v2.tmp";
pub(super) const MIGRATION_V3_BACKUP_NAME: &str = "notebook-before-v3.db3";
pub(super) const MIGRATION_V3_TMP_NAME: &str = "notebook-before-v3.tmp";
pub(super) const MIGRATION_V4_BACKUP_NAME: &str = "notebook-before-v4.db3";
pub(super) const MIGRATION_V4_TMP_NAME: &str = "notebook-before-v4.tmp";
pub(super) const MIGRATION_V5_BACKUP_NAME: &str = "notebook-before-v5.db3";
pub(super) const MIGRATION_V5_TMP_NAME: &str = "notebook-before-v5.tmp";
pub(super) const MIGRATION_V6_BACKUP_NAME: &str = "notebook-before-v6.db3";
pub(super) const MIGRATION_V6_TMP_NAME: &str = "notebook-before-v6.tmp";
pub(super) const MIGRATION_V7_BACKUP_NAME: &str = "notebook-before-v7.db3";
pub(super) const MIGRATION_V7_TMP_NAME: &str = "notebook-before-v7.tmp";
pub(super) const MIGRATION_V8_BACKUP_NAME: &str = "notebook-before-v8.db3";
pub(super) const MIGRATION_V8_TMP_NAME: &str = "notebook-before-v8.tmp";
pub(super) const MIGRATION_V9_BACKUP_NAME: &str = "notebook-before-v9.db3";
pub(super) const MIGRATION_V9_TMP_NAME: &str = "notebook-before-v9.tmp";
pub(super) const MIGRATION_V10_BACKUP_NAME: &str = "notebook-before-v10.db3";
pub(super) const MIGRATION_V10_TMP_NAME: &str = "notebook-before-v10.tmp";
pub(super) const MIGRATION_V11_BACKUP_NAME: &str = "notebook-before-v11.db3";
pub(super) const MIGRATION_V11_TMP_NAME: &str = "notebook-before-v11.tmp";
pub(super) const MIGRATION_V12_BACKUP_NAME: &str = "notebook-before-v12.db3";
pub(super) const MIGRATION_V12_TMP_NAME: &str = "notebook-before-v12.tmp";
pub(super) const MIGRATION_V13_BACKUP_NAME: &str = "notebook-before-v13.db3";
pub(super) const MIGRATION_V13_TMP_NAME: &str = "notebook-before-v13.tmp";
pub(super) const MIGRATION_V14_BACKUP_NAME: &str = "notebook-before-v14.db3";
pub(super) const MIGRATION_V14_TMP_NAME: &str = "notebook-before-v14.tmp";
pub(super) const MIGRATION_V15_BACKUP_NAME: &str = "notebook-before-v15.db3";
pub(super) const MIGRATION_V15_TMP_NAME: &str = "notebook-before-v15.tmp";
pub(super) const MIGRATION_V16_BACKUP_NAME: &str = "notebook-before-v16.db3";
pub(super) const MIGRATION_V16_TMP_NAME: &str = "notebook-before-v16.tmp";
pub(super) const MIGRATION_V17_BACKUP_NAME: &str = "notebook-before-v17.db3";
pub(super) const MIGRATION_V17_TMP_NAME: &str = "notebook-before-v17.tmp";
pub(super) const MIGRATION_V18_BACKUP_NAME: &str = "notebook-before-v18.db3";
pub(super) const MIGRATION_V18_TMP_NAME: &str = "notebook-before-v18.tmp";
pub(super) const MIGRATION_V19_BACKUP_NAME: &str = "notebook-before-v19.db3";
pub(super) const MIGRATION_V19_TMP_NAME: &str = "notebook-before-v19.tmp";
pub(super) const MIGRATION_V20_BACKUP_NAME: &str = "notebook-before-v20.db3";
pub(super) const MIGRATION_V20_TMP_NAME: &str = "notebook-before-v20.tmp";
pub(super) const MIGRATION_V21_BACKUP_NAME: &str = "notebook-before-v21.db3";
pub(super) const MIGRATION_V21_TMP_NAME: &str = "notebook-before-v21.tmp";
pub(super) const MIGRATION_V22_BACKUP_NAME: &str = "notebook-before-v22.db3";
pub(super) const MIGRATION_V22_TMP_NAME: &str = "notebook-before-v22.tmp";
pub(super) const MIGRATION_V23_BACKUP_NAME: &str = "notebook-before-v23.db3";
pub(super) const MIGRATION_V23_TMP_NAME: &str = "notebook-before-v23.tmp";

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

pub(super) fn notebook_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         {V7_ADDITIONS_SQL} \
         {V8_ADDITIONS_SQL} \
         {V9_ADDITIONS_SQL} \
         {V10_ADDITIONS_SQL} \
         {V11_ADDITIONS_SQL} \
         {V12_ADDITIONS_SQL} \
         {V13_ADDITIONS_SQL} \
         {V14_ADDITIONS_SQL} \
         {V15_ADDITIONS_SQL} \
         {V16_ADDITIONS_SQL} \
         {V17_ADDITIONS_SQL} \
         {V18_ADDITIONS_SQL} \
         {V19_ADDITIONS_SQL} \
         {V20_ADDITIONS_SQL} \
         {V21_ADDITIONS_SQL} \
         {V22_ADDITIONS_SQL} \
         {V23_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION}; \
         COMMIT;"
    )
}

#[cfg(test)]
pub(super) fn notebook_v22_schema_sql() -> String {
    notebook_schema_sql()
        .replace(V23_ADDITIONS_SQL, "")
        .replace(
            &format!("user_version = {SCHEMA_VERSION}"),
            &format!("user_version = {SCHEMA_VERSION_V22}"),
        )
}

#[cfg(test)]
pub(super) fn notebook_v21_schema_sql() -> String {
    notebook_v22_schema_sql()
        .replace(V22_ADDITIONS_SQL, "")
        .replace(
            &format!("user_version = {SCHEMA_VERSION_V22}"),
            &format!("user_version = {SCHEMA_VERSION_V21}"),
        )
}

#[cfg(test)]
pub(super) fn notebook_v20_schema_sql() -> String {
    notebook_v21_schema_sql()
        .replace(V21_ADDITIONS_SQL, "")
        .replace(
            &format!("user_version = {SCHEMA_VERSION_V21}"),
            &format!("user_version = {SCHEMA_VERSION_V20}"),
        )
}

#[cfg(test)]
pub(super) fn notebook_v19_schema_sql() -> String {
    notebook_v20_schema_sql()
        .replace(V20_ADDITIONS_SQL, "")
        .replace(
            &format!("user_version = {SCHEMA_VERSION_V20}"),
            &format!("user_version = {SCHEMA_VERSION_V19}"),
        )
}

#[cfg(test)]
pub(super) fn notebook_v18_schema_sql() -> String {
    notebook_v19_schema_sql()
        .replace(V19_ADDITIONS_SQL, "")
        .replace(
            &format!("user_version = {SCHEMA_VERSION_V19}"),
            &format!("user_version = {SCHEMA_VERSION_V18}"),
        )
}

#[cfg(test)]
pub(super) fn notebook_v17_schema_sql() -> String {
    notebook_v18_schema_sql()
        .replace(V18_ADDITIONS_SQL, "")
        .replace(
            &format!("user_version = {SCHEMA_VERSION_V18}"),
            &format!("user_version = {SCHEMA_VERSION_V17}"),
        )
}

#[cfg(test)]
pub(super) fn notebook_v16_schema_sql() -> String {
    notebook_v17_schema_sql()
        .replace(V17_ADDITIONS_SQL, "")
        .replace(
            &format!("user_version = {SCHEMA_VERSION_V17}"),
            &format!("user_version = {SCHEMA_VERSION_V16}"),
        )
}

#[cfg(test)]
pub(super) fn notebook_v1_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V1}; \
         COMMIT;"
    )
}

#[cfg(test)]
pub(super) fn notebook_v2_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V2}; \
         COMMIT;"
    )
}

#[cfg(test)]
pub(super) fn notebook_v4_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V4}; \
         COMMIT;"
    )
}

#[cfg(test)]
pub(super) fn notebook_v7_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         {V7_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V7}; \
         COMMIT;"
    )
}

#[cfg(test)]
pub(super) fn notebook_v10_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         {V7_ADDITIONS_SQL} \
         {V8_ADDITIONS_SQL} \
         {V9_ADDITIONS_SQL} \
         {V10_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V10}; \
         COMMIT;"
    )
}

#[cfg(test)]
pub(super) fn notebook_v11_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         {V7_ADDITIONS_SQL} \
         {V8_ADDITIONS_SQL} \
         {V9_ADDITIONS_SQL} \
         {V10_ADDITIONS_SQL} \
         {V11_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V11}; \
         COMMIT;"
    )
}

#[cfg(test)]
pub(super) fn notebook_v12_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         {V7_ADDITIONS_SQL} \
         {V8_ADDITIONS_SQL} \
         {V9_ADDITIONS_SQL} \
         {V10_ADDITIONS_SQL} \
         {V11_ADDITIONS_SQL} \
         {V12_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V12}; \
         COMMIT;"
    )
}

#[cfg(test)]
pub(super) fn notebook_v13_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         {V7_ADDITIONS_SQL} \
         {V8_ADDITIONS_SQL} \
         {V9_ADDITIONS_SQL} \
         {V10_ADDITIONS_SQL} \
         {V11_ADDITIONS_SQL} \
         {V12_ADDITIONS_SQL} \
         {V13_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V13}; \
         COMMIT;"
    )
}

#[cfg(test)]
pub(super) fn notebook_v15_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         {V7_ADDITIONS_SQL} \
         {V8_ADDITIONS_SQL} \
         {V9_ADDITIONS_SQL} \
         {V10_ADDITIONS_SQL} \
         {V11_ADDITIONS_SQL} \
         {V12_ADDITIONS_SQL} \
         {V13_ADDITIONS_SQL} \
         {V14_ADDITIONS_SQL} \
         {V15_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V15}; \
         COMMIT;"
    )
}

#[cfg(test)]
pub(super) fn notebook_v14_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         {V7_ADDITIONS_SQL} \
         {V8_ADDITIONS_SQL} \
         {V9_ADDITIONS_SQL} \
         {V10_ADDITIONS_SQL} \
         {V11_ADDITIONS_SQL} \
         {V12_ADDITIONS_SQL} \
         {V13_ADDITIONS_SQL} \
         {V14_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V14}; \
         COMMIT;"
    )
}

#[cfg(test)]
pub(super) fn notebook_v9_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         {V7_ADDITIONS_SQL} \
         {V8_ADDITIONS_SQL} \
         {V9_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V9}; \
         COMMIT;"
    )
}

#[cfg(test)]
pub(super) fn notebook_v8_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         {V7_ADDITIONS_SQL} \
         {V8_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V8}; \
         COMMIT;"
    )
}

#[cfg(test)]
pub(super) fn notebook_v6_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         {V6_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V6}; \
         COMMIT;"
    )
}

#[cfg(test)]
pub(super) fn notebook_v5_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         {V4_ADDITIONS_SQL} \
         {V5_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V5}; \
         COMMIT;"
    )
}

#[cfg(test)]
pub(super) fn notebook_v3_schema_sql() -> String {
    format!(
        "PRAGMA journal_mode=DELETE; \
         PRAGMA synchronous=NORMAL; \
         PRAGMA temp_store=FILE; \
         BEGIN IMMEDIATE; \
         {V1_ENTRIES_SCHEMA_SQL} \
         {V2_ADDITIONS_SQL} \
         {V3_ADDITIONS_SQL} \
         PRAGMA user_version = {SCHEMA_VERSION_V3}; \
         COMMIT;"
    )
}

pub(super) struct MigrationStep {
    pub(super) from_version: i32,
    pub(super) to_version: i32,
    pub(super) from_required_tables: &'static [&'static str],
    pub(super) additions_sql: &'static str,
    pub(super) backup_name: &'static str,
    pub(super) tmp_name: &'static str,
}

pub(super) const MIGRATION_STEPS: &[MigrationStep] = &[
    MigrationStep {
        from_version: SCHEMA_VERSION_V1,
        to_version: SCHEMA_VERSION_V2,
        from_required_tables: NOTEBOOK_V1_REQUIRED_TABLES,
        additions_sql: V2_ADDITIONS_SQL,
        backup_name: MIGRATION_V2_BACKUP_NAME,
        tmp_name: MIGRATION_V2_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V2,
        to_version: SCHEMA_VERSION_V3,
        from_required_tables: NOTEBOOK_V2_REQUIRED_TABLES,
        additions_sql: V3_ADDITIONS_SQL,
        backup_name: MIGRATION_V3_BACKUP_NAME,
        tmp_name: MIGRATION_V3_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V3,
        to_version: SCHEMA_VERSION_V4,
        from_required_tables: NOTEBOOK_V3_REQUIRED_TABLES,
        additions_sql: V4_ADDITIONS_SQL,
        backup_name: MIGRATION_V4_BACKUP_NAME,
        tmp_name: MIGRATION_V4_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V4,
        to_version: SCHEMA_VERSION_V5,
        from_required_tables: NOTEBOOK_V4_REQUIRED_TABLES,
        additions_sql: V5_ADDITIONS_SQL,
        backup_name: MIGRATION_V5_BACKUP_NAME,
        tmp_name: MIGRATION_V5_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V5,
        to_version: SCHEMA_VERSION_V6,
        from_required_tables: NOTEBOOK_V5_REQUIRED_TABLES,
        additions_sql: V6_ADDITIONS_SQL,
        backup_name: MIGRATION_V6_BACKUP_NAME,
        tmp_name: MIGRATION_V6_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V6,
        to_version: SCHEMA_VERSION_V7,
        from_required_tables: NOTEBOOK_V6_REQUIRED_TABLES,
        additions_sql: V7_ADDITIONS_SQL,
        backup_name: MIGRATION_V7_BACKUP_NAME,
        tmp_name: MIGRATION_V7_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V7,
        to_version: SCHEMA_VERSION_V8,
        from_required_tables: NOTEBOOK_V7_REQUIRED_TABLES,
        additions_sql: V8_ADDITIONS_SQL,
        backup_name: MIGRATION_V8_BACKUP_NAME,
        tmp_name: MIGRATION_V8_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V8,
        to_version: SCHEMA_VERSION_V9,
        from_required_tables: NOTEBOOK_V8_REQUIRED_TABLES,
        additions_sql: V9_ADDITIONS_SQL,
        backup_name: MIGRATION_V9_BACKUP_NAME,
        tmp_name: MIGRATION_V9_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V9,
        to_version: SCHEMA_VERSION_V10,
        from_required_tables: NOTEBOOK_V9_REQUIRED_TABLES,
        additions_sql: V10_ADDITIONS_SQL,
        backup_name: MIGRATION_V10_BACKUP_NAME,
        tmp_name: MIGRATION_V10_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V10,
        to_version: SCHEMA_VERSION_V11,
        from_required_tables: NOTEBOOK_V10_REQUIRED_TABLES,
        additions_sql: V11_ADDITIONS_SQL,
        backup_name: MIGRATION_V11_BACKUP_NAME,
        tmp_name: MIGRATION_V11_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V11,
        to_version: SCHEMA_VERSION_V12,
        from_required_tables: NOTEBOOK_V11_REQUIRED_TABLES,
        additions_sql: V12_ADDITIONS_SQL,
        backup_name: MIGRATION_V12_BACKUP_NAME,
        tmp_name: MIGRATION_V12_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V12,
        to_version: SCHEMA_VERSION_V13,
        from_required_tables: NOTEBOOK_V12_REQUIRED_TABLES,
        additions_sql: V13_ADDITIONS_SQL,
        backup_name: MIGRATION_V13_BACKUP_NAME,
        tmp_name: MIGRATION_V13_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V13,
        to_version: SCHEMA_VERSION_V14,
        from_required_tables: NOTEBOOK_V13_REQUIRED_TABLES,
        additions_sql: V14_ADDITIONS_SQL,
        backup_name: MIGRATION_V14_BACKUP_NAME,
        tmp_name: MIGRATION_V14_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V14,
        to_version: SCHEMA_VERSION_V15,
        from_required_tables: NOTEBOOK_V14_REQUIRED_TABLES,
        additions_sql: V15_ADDITIONS_SQL,
        backup_name: MIGRATION_V15_BACKUP_NAME,
        tmp_name: MIGRATION_V15_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V15,
        to_version: SCHEMA_VERSION_V16,
        from_required_tables: NOTEBOOK_V15_REQUIRED_TABLES,
        additions_sql: V16_ADDITIONS_SQL,
        backup_name: MIGRATION_V16_BACKUP_NAME,
        tmp_name: MIGRATION_V16_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V16,
        to_version: SCHEMA_VERSION_V17,
        from_required_tables: NOTEBOOK_V16_REQUIRED_TABLES,
        additions_sql: V17_ADDITIONS_SQL,
        backup_name: MIGRATION_V17_BACKUP_NAME,
        tmp_name: MIGRATION_V17_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V17,
        to_version: SCHEMA_VERSION_V18,
        from_required_tables: NOTEBOOK_V19_REQUIRED_TABLES,
        additions_sql: V18_ADDITIONS_SQL,
        backup_name: MIGRATION_V18_BACKUP_NAME,
        tmp_name: MIGRATION_V18_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V18,
        to_version: SCHEMA_VERSION_V19,
        from_required_tables: NOTEBOOK_V19_REQUIRED_TABLES,
        additions_sql: V19_ADDITIONS_SQL,
        backup_name: MIGRATION_V19_BACKUP_NAME,
        tmp_name: MIGRATION_V19_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V19,
        to_version: SCHEMA_VERSION_V20,
        from_required_tables: NOTEBOOK_V19_REQUIRED_TABLES,
        additions_sql: V20_ADDITIONS_SQL,
        backup_name: MIGRATION_V20_BACKUP_NAME,
        tmp_name: MIGRATION_V20_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V20,
        to_version: SCHEMA_VERSION_V21,
        from_required_tables: NOTEBOOK_V20_REQUIRED_TABLES,
        additions_sql: V21_ADDITIONS_SQL,
        backup_name: MIGRATION_V21_BACKUP_NAME,
        tmp_name: MIGRATION_V21_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V21,
        to_version: SCHEMA_VERSION_V22,
        from_required_tables: NOTEBOOK_V21_REQUIRED_TABLES,
        additions_sql: V22_ADDITIONS_SQL,
        backup_name: MIGRATION_V22_BACKUP_NAME,
        tmp_name: MIGRATION_V22_TMP_NAME,
    },
    MigrationStep {
        from_version: SCHEMA_VERSION_V22,
        to_version: SCHEMA_VERSION,
        from_required_tables: NOTEBOOK_V22_REQUIRED_TABLES,
        additions_sql: V23_ADDITIONS_SQL,
        backup_name: MIGRATION_V23_BACKUP_NAME,
        tmp_name: MIGRATION_V23_TMP_NAME,
    },
];

pub(super) enum MigrationStepOutcome {
    Migrated(BoundConnection<Connection>),
    Damaged(String),
    Unavailable(String),
    Cancelled,
}

pub(super) fn run_migration_step(
    dir: &AuthorizedDir,
    step: &MigrationStep,
    cancel: &CancellationToken,
    #[cfg(test)] fault: Option<MigrationFault>,
) -> MigrationStepOutcome {
    if cancel.is_cancelled() {
        return MigrationStepOutcome::Cancelled;
    }

    // Validate the old version's integrity and required tables before copying or migrating;
    // a corrupt old file stays Damaged, untouched and not copied.
    if let Err(error) = validate_existing_readonly(
        dir,
        NOTEBOOK_FILE_NAME,
        step.from_version,
        step.from_required_tables,
    ) {
        return MigrationStepOutcome::Damaged(format!(
            "version {} notebook validation failed: {error}",
            step.from_version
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

    let backup_exists = match entry_exists(&backups_dir, step.backup_name) {
        Ok(exists) => exists,
        Err(reason) => {
            return MigrationStepOutcome::Unavailable(format!(
                "migration backup check failed: {reason}"
            ));
        }
    };

    if !backup_exists {
        let tmp_os = OsStr::new(step.tmp_name);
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

        if let Err(error) = validate_existing_readonly(
            &backups_dir,
            step.tmp_name,
            step.from_version,
            step.from_required_tables,
        ) {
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
                rename_identified_regular_file(&backups_dir, tmp_os, OsStr::new(step.backup_name))
            }
            #[cfg(not(test))]
            rename_identified_regular_file(&backups_dir, tmp_os, OsStr::new(step.backup_name))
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
        step.from_version,
        step.from_required_tables,
    ) {
        Ok(connection) => connection,
        Err(error) => {
            return MigrationStepOutcome::Unavailable(format!(
                "migration open v{} notebook failed: {error}",
                step.from_version
            ));
        }
    };

    let migration_result: Result<(), Error> =
        sqlite_cancellation::with_sqlite_cancellation(cancel, || {
            let tx = connection
                .unchecked_transaction()
                .map_err(|error| Error::Conflict(format!("migration tx begin failed: {error}")))?;
            tx.execute_batch(step.additions_sql).map_err(|error| {
                Error::Conflict(format!("migration schema batch failed: {error}"))
            })?;
            #[cfg(test)]
            if matches!(fault, Some(MigrationFault::FailMigrationSql)) {
                return Err(Error::Conflict("injected migration SQL failure".into()));
            }
            tx.execute_batch(&format!("PRAGMA user_version = {};", step.to_version))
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
            step.from_version, step.to_version
        )),
    }
}

pub(super) fn migrate_notebook_from(
    dir: AuthorizedDir,
    start_version: i32,
    cancel: &CancellationToken,
    #[cfg(test)] mut fault: Option<TargetedMigrationFault>,
) -> OpenOutcome<OpenNotebook> {
    let steps: Vec<&MigrationStep> = MIGRATION_STEPS
        .iter()
        .filter(|step| step.from_version >= start_version)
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
                if targeted.to_version.is_none()
                    || targeted.to_version == Some(step.to_version) =>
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
            NOTEBOOK_REQUIRED_TABLES,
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
                // Every older version has its step in `MIGRATION_STEPS`.
                found: found @ SCHEMA_VERSION_V1..SCHEMA_VERSION,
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

    let schema_sql = notebook_schema_sql();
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
