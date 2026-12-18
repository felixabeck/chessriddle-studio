diesel::table! {
    puzzles (id) {
        id -> Integer,
        fen -> Text,
        moves -> Text,
        rating -> Integer,
        rating_deviation -> Integer,
        popularity -> Integer,
        nb_plays -> Integer,
    }
}

diesel::table! {
    themes (id) {
        id -> Integer,
        name -> Text,
    }
}

diesel::table! {
    puzzle_themes (puzzle_id, theme_id) {
        puzzle_id -> Integer,
        theme_id -> Integer,
    }
}

diesel::joinable!(puzzle_themes -> puzzles (puzzle_id));
diesel::joinable!(puzzle_themes -> themes (theme_id));
diesel::allow_tables_to_appear_in_same_query!(puzzles, themes, puzzle_themes);

diesel::table! {
    #[sql_name = "Players"]
    players (id) {
        #[sql_name = "ID"]
        id -> Integer,
        #[sql_name = "Name"]
        name -> Nullable<Text>,
        #[sql_name = "Elo"]
        elo -> Nullable<Integer>,
        #[sql_name = "GameCount"]
        game_count -> Integer,
        #[sql_name = "SortName"]
        sort_name -> Nullable<Text>,
    }
}

diesel::table! {
    #[sql_name = "Games"]
    games (id) {
        #[sql_name = "ID"]
        id -> Integer,
        #[sql_name = "EventID"]
        event_id -> Integer,
        #[sql_name = "SiteID"]
        site_id -> Integer,
        #[sql_name = "Date"]
        date -> Nullable<Text>,
        #[sql_name = "UTCTime"]
        time -> Nullable<Text>,
        #[sql_name = "Round"]
        round -> Nullable<Text>,
        #[sql_name = "WhiteID"]
        white_id -> Integer,
        #[sql_name = "WhiteElo"]
        white_elo -> Nullable<Integer>,
        #[sql_name = "BlackID"]
        black_id -> Integer,
        #[sql_name = "BlackElo"]
        black_elo -> Nullable<Integer>,
        #[sql_name = "WhiteMaterial"]
        white_material -> Integer,
        #[sql_name = "BlackMaterial"]
        black_material -> Integer,
        #[sql_name = "Result"]
        result -> Nullable<Text>,
        #[sql_name = "TimeControl"]
        time_control -> Nullable<Text>,
        #[sql_name = "ECO"]
        eco -> Nullable<Text>,
        #[sql_name = "PlyCount"]
        ply_count -> Nullable<Integer>,
        #[sql_name = "FEN"]
        fen -> Nullable<Text>,
        #[sql_name = "Moves"]
        moves -> Binary,
        #[sql_name = "PawnHome"]
        pawn_home -> Integer,
        #[sql_name = "Orientation"]
        orientation -> Nullable<Text>,
        #[sql_name = "Patterns"]
        patterns -> Nullable<BigInt>,
        #[sql_name = "Annotator"]
        annotator -> Nullable<Text>,
        #[sql_name = "WhiteFideID"]
        white_fide_id -> Nullable<Integer>,
        #[sql_name = "BlackFideID"]
        black_fide_id -> Nullable<Integer>,
    }
}

diesel::table! {
    #[sql_name = "Comments"]
    comments (id) {
        #[sql_name = "ID"]
        id -> Integer,
        #[sql_name = "GameID"]
        game_id -> Integer,
        #[sql_name = "Ply"]
        ply -> Nullable<Integer>,
        #[sql_name = "Comment"]
        comment -> Nullable<Text>,
    }
}

diesel::table! {
    #[sql_name = "Events"]
    events (id) {
        #[sql_name = "ID"]
        id -> Integer,
        #[sql_name = "Name"]
        name -> Nullable<Text>,
        #[sql_name = "StartDate"]
        start_date -> Nullable<Text>,
        #[sql_name = "EndDate"]
        end_date -> Nullable<Text>,
        #[sql_name = "SiteID"]
        site_id -> Integer,
        #[sql_name = "GameCount"]
        game_count -> Integer,
        #[sql_name = "PlayerCount"]
        player_count -> Integer,
        #[sql_name = "AvgElo"]
        avg_elo -> Nullable<Integer>,
        #[sql_name = "Year"]
        year -> Integer,
    }
}

diesel::table! {
    #[sql_name = "Info"]
    info (name) {
        #[sql_name = "Name"]
        name -> Text,
        #[sql_name = "Value"]
        value -> Nullable<Text>,
    }
}

diesel::table! {
    #[sql_name = "Sites"]
    sites (id) {
        #[sql_name = "ID"]
        id -> Integer,
        #[sql_name = "Name"]
        name -> Nullable<Text>,
    }
}

diesel::table! {
    #[sql_name = "ScoresheetPhotos"]
    scoresheet_photos (game_id) {
        #[sql_name = "GameID"]
        game_id -> Integer,
        #[sql_name = "Photos"]
        photos -> Text,
    }
}

diesel::joinable!(games -> events (event_id));
diesel::joinable!(games -> sites (site_id));

diesel::allow_tables_to_appear_in_same_query!(
    comments,
    events,
    games,
    info,
    players,
    scoresheet_photos,
    sites,
);
