CREATE TABLE Info (
    Name TEXT UNIQUE NOT NULL,
    Value TEXT
);

CREATE TABLE Events (
    ID INTEGER PRIMARY KEY AUTOINCREMENT,
    Name TEXT,
    StartDate TEXT,
    EndDate TEXT,
    SiteID INTEGER NOT NULL DEFAULT 0,
    GameCount INTEGER NOT NULL DEFAULT 0,
    PlayerCount INTEGER NOT NULL DEFAULT 0,
    AvgElo INTEGER,
    Year INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX events_name_year_idx ON Events(Name, Year);

CREATE TABLE Sites (
    ID INTEGER PRIMARY KEY AUTOINCREMENT,
    Name TEXT UNIQUE
);

CREATE TABLE Players (
    ID INTEGER PRIMARY KEY,
    Name TEXT UNIQUE,
    Elo INTEGER,
    GameCount INTEGER NOT NULL DEFAULT 0,
    SortName TEXT
);

CREATE TABLE Games (
    ID INTEGER PRIMARY KEY AUTOINCREMENT,
    EventID INTEGER NOT NULL DEFAULT 0,
    SiteID INTEGER NOT NULL DEFAULT 0,
    Date TEXT,
    UTCTime TEXT,
    Round TEXT,
    WhiteID INTEGER NOT NULL DEFAULT 0,
    WhiteElo INTEGER,
    BlackID INTEGER NOT NULL DEFAULT 0,
    BlackElo INTEGER,
    WhiteMaterial INTEGER,
    BlackMaterial INTEGER,
    Result TEXT CHECK(Result IN ('1-0', '0-1', '1/2-1/2', '*') OR Result IS NULL),
    TimeControl TEXT,
    ECO TEXT,
    PlyCount INTEGER,
    FEN TEXT,
    Moves BLOB,
    PawnHome INTEGER NOT NULL DEFAULT 0,
    Orientation TEXT CHECK(Orientation IN ('white', 'black') OR Orientation IS NULL),
    Patterns INTEGER,
    Annotator TEXT,
    WhiteFideID INTEGER,
    BlackFideID INTEGER,
    FOREIGN KEY(EventID) REFERENCES Events(ID),
    FOREIGN KEY(SiteID) REFERENCES Sites(ID),
    FOREIGN KEY(WhiteID) REFERENCES Players(ID),
    FOREIGN KEY(BlackID) REFERENCES Players(ID)
);

INSERT INTO Players (ID, Name, Elo) VALUES (0, 'Unknown', NULL);
INSERT INTO Events (ID, Name) VALUES (0, 'Unknown');
INSERT INTO Sites (ID, Name) VALUES (0, 'Unknown');

CREATE TRIGGER protect_unknown_player_delete
BEFORE DELETE ON Players WHEN OLD.ID = 0
BEGIN SELECT RAISE(ABORT, 'cannot delete the Unknown player'); END;
CREATE TRIGGER protect_unknown_player_update
BEFORE UPDATE ON Players WHEN OLD.ID = 0
  AND (NEW.ID != 0 OR NEW.Name IS NOT 'Unknown' OR NEW.Elo IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'cannot modify the Unknown player'); END;
CREATE TRIGGER protect_unknown_event_delete
BEFORE DELETE ON Events WHEN OLD.ID = 0
BEGIN SELECT RAISE(ABORT, 'cannot delete the Unknown event'); END;
CREATE TRIGGER protect_unknown_event_update
BEFORE UPDATE ON Events WHEN OLD.ID = 0
  AND (NEW.ID != 0 OR NEW.Name IS NOT 'Unknown' OR NEW.Year != 0)
BEGIN SELECT RAISE(ABORT, 'cannot modify the Unknown event'); END;
CREATE TRIGGER protect_unknown_site_delete
BEFORE DELETE ON Sites WHEN OLD.ID = 0
BEGIN SELECT RAISE(ABORT, 'cannot delete the Unknown site'); END;
CREATE TRIGGER protect_unknown_site_update
BEFORE UPDATE ON Sites WHEN OLD.ID = 0
  AND (NEW.ID != 0 OR NEW.Name IS NOT 'Unknown')
BEGIN SELECT RAISE(ABORT, 'cannot modify the Unknown site'); END;

-- Player game counts
CREATE INDEX players_game_count_idx ON Players(GameCount DESC, Name ASC, ID ASC);
CREATE TRIGGER player_game_count_insert AFTER INSERT ON Games
BEGIN
    UPDATE Players SET GameCount = GameCount + 1
    WHERE ID != 0 AND ID IN (NEW.WhiteID, NEW.BlackID);
END;

CREATE TRIGGER player_game_count_delete AFTER DELETE ON Games
BEGIN
    UPDATE Players SET GameCount = GameCount - 1
    WHERE ID != 0 AND ID IN (OLD.WhiteID, OLD.BlackID);
END;
CREATE TRIGGER player_game_count_update AFTER UPDATE OF WhiteID, BlackID ON Games
BEGIN
    UPDATE Players SET GameCount = GameCount - 1
    WHERE ID != 0 AND ID IN (OLD.WhiteID, OLD.BlackID)
      AND ID NOT IN (NEW.WhiteID, NEW.BlackID);
    UPDATE Players SET GameCount = GameCount + 1
    WHERE ID != 0 AND ID IN (NEW.WhiteID, NEW.BlackID)
      AND ID NOT IN (OLD.WhiteID, OLD.BlackID);
END;

-- Event summaries
CREATE INDEX games_event_idx ON Games(EventID);
CREATE TABLE EventSummaryDirty (ID INTEGER PRIMARY KEY);
CREATE TRIGGER event_summary_insert AFTER INSERT ON Games
BEGIN
    INSERT OR IGNORE INTO EventSummaryDirty SELECT NEW.EventID WHERE NEW.EventID != 0;
END;
CREATE TRIGGER event_summary_delete AFTER DELETE ON Games
BEGIN
    INSERT OR IGNORE INTO EventSummaryDirty SELECT OLD.EventID WHERE OLD.EventID != 0;
END;
CREATE TRIGGER event_summary_update
AFTER UPDATE OF EventID, SiteID, Date, WhiteID, BlackID, WhiteElo, BlackElo ON Games
BEGIN
    INSERT OR IGNORE INTO EventSummaryDirty SELECT OLD.EventID WHERE OLD.EventID != 0;
    INSERT OR IGNORE INTO EventSummaryDirty SELECT NEW.EventID WHERE NEW.EventID != 0;
END;

-- Game patterns
CREATE TABLE PatternDirty (GameID INTEGER PRIMARY KEY);
CREATE INDEX games_patterns_idx ON Games(Patterns);
CREATE TRIGGER game_pattern_insert AFTER INSERT ON Games
BEGIN
    INSERT OR IGNORE INTO PatternDirty (GameID) VALUES (NEW.ID);
END;
CREATE TRIGGER game_pattern_update AFTER UPDATE OF Moves, FEN ON Games
BEGIN
    INSERT OR IGNORE INTO PatternDirty (GameID) VALUES (NEW.ID);
    UPDATE Games SET Patterns = NULL WHERE ID = NEW.ID;
END;

-- Game annotators
CREATE INDEX games_annotator_idx ON Games(Annotator) WHERE Annotator IS NOT NULL;

-- Player sort names and ratings
CREATE INDEX players_sort_name_idx ON Players(SortName, ID);
CREATE TABLE PlayerEloDirty (ID INTEGER PRIMARY KEY);
CREATE TRIGGER player_elo_insert AFTER INSERT ON Games
BEGIN
    INSERT OR IGNORE INTO PlayerEloDirty SELECT NEW.WhiteID WHERE NEW.WhiteID != 0;
    INSERT OR IGNORE INTO PlayerEloDirty SELECT NEW.BlackID WHERE NEW.BlackID != 0;
END;
CREATE TRIGGER player_elo_delete AFTER DELETE ON Games
BEGIN
    INSERT OR IGNORE INTO PlayerEloDirty SELECT OLD.WhiteID WHERE OLD.WhiteID != 0;
    INSERT OR IGNORE INTO PlayerEloDirty SELECT OLD.BlackID WHERE OLD.BlackID != 0;
END;
CREATE TRIGGER player_elo_update
AFTER UPDATE OF WhiteID, BlackID, WhiteElo, BlackElo, Date ON Games
BEGIN
    INSERT OR IGNORE INTO PlayerEloDirty SELECT OLD.WhiteID WHERE OLD.WhiteID != 0;
    INSERT OR IGNORE INTO PlayerEloDirty SELECT OLD.BlackID WHERE OLD.BlackID != 0;
    INSERT OR IGNORE INTO PlayerEloDirty SELECT NEW.WhiteID WHERE NEW.WhiteID != 0;
    INSERT OR IGNORE INTO PlayerEloDirty SELECT NEW.BlackID WHERE NEW.BlackID != 0;
END;
