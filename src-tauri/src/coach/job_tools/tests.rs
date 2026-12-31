//! The chat's job tools against a real repertoire file.

use std::sync::Arc;

use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::*;
use crate::coach::{
    game_comment_tools,
    game_note_tools::{NoteWriteTools, UNDO_CHANGES},
    jobs::tests::{bench, tool, Bench, COMMENTS},
    notebook::JobStepEnd,
};

fn desk(bench: &Bench) -> JobDesk {
    JobDesk {
        control: bench.control.clone(),
        connection: "conn-1".into(),
        model: "gpt-test".into(),
        effort: Some("high".into()),
        language: "de-DE".into(),
        workspace: Some("library".into()),
    }
}

async fn call(bench: &Bench, writes: bool, name: &str, arguments: Value) -> Value {
    let tools = CommentWriteTools::new(
        Arc::clone(&bench.notebook),
        Some(Arc::clone(&bench.store)),
        Arc::clone(&bench.reviews),
        1,
        "chat".into(),
        writes,
        &bench.context.lookup,
        &bench.context.review_sources,
        None,
        None,
        None,
        CancellationToken::new(),
    )
    .with_repertoire(&bench.context.repertoire_files)
    .with_jobs(Some(desk(bench)));
    let answer = tools
        .execute(&tool(name, arguments), &mut |_| {})
        .await
        .expect("a tool of these")
        .unwrap();
    serde_json::from_str(&answer).unwrap()
}

fn job(items: Value) -> Value {
    json!({
        "title": "Translate", "instruction": "Translate the comments into English.",
        "items": items, "may_change": ["comments"], "notes": "Springer = knight",
    })
}

#[test]
fn the_tools_are_offered_only_while_the_coach_may_write() {
    let offered = |writes| {
        let specs = game_comment_tools::tool_specs(writes);
        [START_JOB, JOB_STATUS, CONTROL_JOB].map(|name| specs.iter().any(|spec| spec.name == name))
    };
    assert_eq!(offered(true), [true; 3]);
    assert_eq!(offered(false), [false; 3]);
}

#[tokio::test]
async fn a_request_becomes_a_job_over_every_chapter_with_the_turns_connection() {
    let bench = bench().await;
    let alias = bench.context.repertoire_files[0].alias.clone();
    // A chapter named beside its file is worked on once.
    let items = json!([format!("{alias}:2"), alias]);
    let answer = call(&bench, true, START_JOB, job(items)).await;
    assert_eq!(answer["started"]["items"], 3, "{answer}");
    assert_eq!(answer["started"]["state"], "running");
    let stored = bench.notebook.coach_job().await.unwrap().unwrap();
    assert_eq!(stored.connection, "conn-1");
    let step = bench
        .notebook
        .begin_job_step(stored.id.clone(), 0, "step".into())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(step.item.label, "Repertoire 2: Closed games");
    assert_eq!(step.terms.allowed, COMMENTS);
    assert_eq!(step.terms.notes, "Springer = knight");
    assert_eq!(
        (step.terms.effort.as_deref(), step.terms.language.as_str()),
        (Some("high"), "de-DE")
    );
    assert_eq!(step.terms.workspace.as_deref(), Some("library"));
    // One job at a time; the refusal says which one is there.
    let second = call(&bench, true, START_JOB, job(json!([alias]))).await;
    assert!(
        second["error"].as_str().unwrap().contains("not finished") && second["left"] == 3,
        "{second}"
    );
}

#[tokio::test]
async fn nothing_is_started_when_an_item_cannot_be_worked_on() {
    let bench = bench().await;
    let alias = bench.context.repertoire_files[0].alias.clone();
    let items = json!([alias, format!("{alias}:9"), "nowhere:3", "nothing"]);
    let answer = call(&bench, true, START_JOB, job(items)).await;
    let named = answer["items"].as_array().unwrap();
    assert_eq!(named.len(), 3, "{answer}");
    assert!(named[0].as_str().unwrap().contains("no such chapter"));
    for wrong in [
        json!({ "title": "T", "instruction": "I", "items": [alias], "may_change": [] }),
        json!({ "title": "T", "instruction": "I", "items": [alias], "may_change": ["moves"] }),
        json!({ "title": "T", "instruction": " ", "items": [alias], "may_change": ["comments"] }),
        json!({ "title": " ", "instruction": "I", "items": [alias], "may_change": ["comments"] }),
        json!({ "title": "T", "instruction": "I", "items": [], "may_change": ["comments"] }),
    ] {
        let answer = call(&bench, true, START_JOB, wrong.clone()).await;
        let error = answer["error"].as_str().unwrap();
        assert!(error.contains("nvalid arguments"), "{wrong}: {answer}");
    }
    let off = call(&bench, false, START_JOB, job(json!([alias]))).await;
    assert!(off["error"].as_str().unwrap().contains("switched off"));
    assert_eq!(bench.notebook.newest_coach_job().await.unwrap(), None);
    assert!(call(&bench, true, JOB_STATUS, json!({})).await["error"].is_string());
}

#[tokio::test]
async fn the_chat_steers_a_job_tells_how_it_stands_and_undoes_it() {
    let bench = bench().await;
    let id = bench.start(2, COMMENTS).await;
    let token = CancellationToken::new();
    let slot = bench.control.steps().take(&id, token.clone()).ok().unwrap();
    let control = |action: &str| call(&bench, true, CONTROL_JOB, json!({ "action": action }));
    let paused = control("pause").await;
    assert_eq!(paused["state"], "paused", "{paused}");
    assert!(token.is_cancelled(), "the running step ends");
    drop(slot);
    assert_eq!(control("resume").await["state"], "running");
    let refused = control("retry_exceptions").await;
    assert!(refused["error"].is_string(), "{refused}");

    let undo = || undo_with(&bench, json!({ "job": true }));
    assert!(undo().await.contains("still running"));
    for position in 0..2 {
        let turn = format!("step-{position}");
        bench
            .notebook
            .begin_job_step(id.clone(), position, turn.clone())
            .await
            .unwrap();
        let end = JobStepEnd::Refused("The comments are English already.".into());
        bench
            .notebook
            .end_job_step(id.clone(), position, turn, end, None)
            .await
            .unwrap();
    }
    let status = call(&bench, true, JOB_STATUS, json!({})).await;
    assert_eq!(status["state"], "finished", "{status}");
    assert_eq!(
        status["could_not_do"][1]["reason"],
        "The comments are English already."
    );
    assert!(undo().await.contains("nothing left to undo"));
    for both in [
        json!({ "job": true, "last_answer": true }),
        json!({ "job": true, "change_ids": ["one"] }),
    ] {
        let answer = undo_with(&bench, both).await;
        assert!(answer.contains("exactly one"), "{answer}");
    }
    // Also after the player took it off the page.
    bench.control.act(id, JobAction::Dismiss).await.unwrap();
    assert_eq!(control("retry_exceptions").await["state"], "running");
}

async fn undo_with(bench: &Bench, arguments: Value) -> String {
    let tools = NoteWriteTools::new(
        Arc::clone(&bench.notebook),
        Arc::clone(&bench.materials),
        Arc::clone(&bench.reviews),
        1,
        "chat".into(),
        false,
        &bench.context.lookup,
        &[],
        None,
        None,
        CancellationToken::new(),
    )
    .with_game_store(Some(Arc::clone(&bench.store)))
    .with_jobs(Some(bench.control.clone()));
    tools
        .execute(&tool(UNDO_CHANGES, arguments), &mut |_| {})
        .await
        .unwrap()
        .unwrap()
}

#[tokio::test]
async fn the_chat_undoes_what_a_job_changed() {
    let bench = bench().await;
    let nothing = undo_with(&bench, json!({ "job": true })).await;
    assert!(nothing.contains("no job"), "{nothing}");
    let original = bench.stored();
    let id = bench.start(1, COMMENTS).await;
    bench.comment_and_finish(&id).await;
    assert_ne!(bench.stored(), original);
    let answer = undo_with(&bench, json!({ "job": true })).await;
    assert!(
        answer.contains("\"undone\": 1") && answer.contains("\"skipped\": 0"),
        "{answer}"
    );
    assert_eq!(bench.stored(), original);
}

/// A game of a database becomes an item under the handle and the source its undo needs; without
/// such a source its changes could not be undone.
#[tokio::test]
async fn a_game_of_a_database_becomes_an_item_only_with_its_source() {
    use crate::coach::{
        game_comments_tests::{database, e4_e5, MemoryGames},
        game_note_tools::ReviewSourceInput,
        personal_databases::{
            validate_lookup, LookupDatabaseInput, LookupList, PersonalLookupInput,
        },
    };
    let mut bench = bench().await;
    bench.store = MemoryGames::new(e4_e5());
    bench.context.lookup = validate_lookup(Some(PersonalLookupInput::List {
        databases: vec![LookupDatabaseInput {
            handle: database(),
            title: "My games".into(),
            source_key: None,
            games: None,
            reference: false,
            own_games: true,
        }],
    }))
    .unwrap();
    let LookupList::Listed(listed) = &bench.context.lookup else {
        panic!("one database is listed");
    };
    let name = format!("{}:7", listed[0].alias);
    let refused = call(&bench, true, START_JOB, job(json!([name]))).await;
    let reason = refused["items"][0].as_str().unwrap();
    assert!(
        reason.contains("not available for Coach writes"),
        "{refused}"
    );
    assert_eq!(bench.notebook.newest_coach_job().await.unwrap(), None);

    bench.context.review_sources = vec![ReviewSourceInput {
        source_id: "database:games.db3".into(),
        database: database(),
    }];
    let started = call(&bench, true, START_JOB, job(json!([name]))).await;
    assert_eq!(started["started"]["items"], 1, "{started}");
    let id = bench.notebook.newest_coach_job().await.unwrap().unwrap().id;
    let step = bench
        .notebook
        .begin_job_step(id, 0, "step".into())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        step.item.game,
        JobGame::Stored {
            database: database(),
            source_key: "database:games.db3".into(),
            game_id: 7,
        }
    );
}
