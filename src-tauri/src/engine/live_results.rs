//! The newest result of every running interactive search, until the window takes it.

use std::sync::{Arc, Mutex, MutexGuard};

use tokio::sync::Notify;

use crate::chess::BestMovesPayload;

/// Searches whose result may wait at once: each of a tab's engines has one search. The oldest
/// result makes way, and its search soon publishes a newer one.
const MAX_WAITING: usize = 64;

/// The window asks for results instead of being sent an event. An event runs a script in the page,
/// and in WebKitGTK that starts full garbage collections, each holding the window up for 25 to
/// 50 ms: a piece on its way stopped at every second result of the engine. The answer to a command
/// does not.
#[derive(Clone, Default)]
pub struct LiveResults(Arc<Inner>);

#[derive(Default)]
struct Inner {
    waiting: Mutex<Waiting>,
    changed: Notify,
    #[cfg(any(test, feature = "test-support"))]
    published: Arc<Mutex<Vec<serde_json::Value>>>,
}

#[derive(Default)]
struct Waiting {
    /// The page that asked last. A reloaded page leaves its predecessor's request behind, which
    /// must not take a result away from it.
    reader: Option<String>,
    /// Oldest first, at most one per engine and tab.
    results: Vec<BestMovesPayload>,
}

impl LiveResults {
    fn waiting(&self) -> MutexGuard<'_, Waiting> {
        self.0
            .waiting
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Replaces the engine's result nobody has taken yet. Never waits.
    pub fn publish(&self, result: BestMovesPayload) {
        #[cfg(any(test, feature = "test-support"))]
        self.0
            .published
            .lock()
            .unwrap()
            .push(serde_json::to_value(&result).unwrap());
        {
            let mut waiting = self.waiting();
            waiting
                .results
                .retain(|older| (&older.engine, &older.tab) != (&result.engine, &result.tab));
            if waiting.results.len() == MAX_WAITING {
                waiting.results.remove(0);
            }
            waiting.results.push(result);
        }
        self.0.changed.notify_waiters();
    }

    /// Ends the waiting request: its page is gone and must not take a result of the next page.
    pub fn end_reader(&self) {
        self.waiting().reader = None;
        self.0.changed.notify_waiters();
    }

    /// Waits for results and takes all of them, or returns `None` once another reader has asked or
    /// this one was ended.
    pub async fn next(&self, reader: String) -> Option<Vec<BestMovesPayload>> {
        self.waiting().reader = Some(reader.clone());
        self.0.changed.notify_waiters();
        loop {
            // Registered before the look, so a result published in between is not missed.
            let changed = self.0.changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            {
                let mut waiting = self.waiting();
                if waiting.reader.as_ref() != Some(&reader) {
                    return None;
                }
                if !waiting.results.is_empty() {
                    return Some(std::mem::take(&mut waiting.results));
                }
            }
            changed.await;
        }
    }

    /// Everything ever published, also what was replaced before the window took it, in the form
    /// the window receives.
    #[cfg(any(test, feature = "test-support"))]
    pub fn published_for_test(&self) -> Arc<Mutex<Vec<serde_json::Value>>> {
        self.0.published.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn result(engine: &str, tab: &str, progress: f64) -> BestMovesPayload {
        BestMovesPayload {
            best_lines: Vec::new(),
            engine: engine.into(),
            tab: tab.into(),
            fen: String::new(),
            moves: Vec::new(),
            progress,
            generation: "1".into(),
        }
    }

    fn taken(results: Option<Vec<BestMovesPayload>>) -> Vec<(String, String, f64)> {
        results
            .expect("still the reader")
            .into_iter()
            .map(|result| (result.engine, result.tab, result.progress))
            .collect()
    }

    #[tokio::test]
    async fn a_reader_gets_the_newest_result_of_every_engine_and_tab_once() {
        let live = LiveResults::default();
        live.publish(result("a", "1", 10.0));
        live.publish(result("b", "1", 20.0));
        live.publish(result("a", "2", 30.0));
        live.publish(result("a", "1", 40.0));
        assert_eq!(
            taken(live.next("page".into()).await),
            [
                ("b".into(), "1".into(), 20.0),
                ("a".into(), "2".into(), 30.0),
                ("a".into(), "1".into(), 40.0),
            ]
        );
        assert!(
            tokio::time::timeout(Duration::from_millis(20), live.next("page".into()))
                .await
                .is_err(),
            "a taken result is not handed out again"
        );
    }

    #[tokio::test]
    async fn a_waiting_reader_wakes_for_a_result() {
        let live = LiveResults::default();
        let reader = tokio::spawn({
            let live = live.clone();
            async move { live.next("page".into()).await }
        });
        tokio::task::yield_now().await;
        live.publish(result("a", "1", 10.0));
        let results = tokio::time::timeout(Duration::from_secs(5), reader)
            .await
            .expect("the reader wakes")
            .unwrap();
        assert_eq!(taken(results), [("a".into(), "1".into(), 10.0)]);
    }

    #[tokio::test]
    async fn a_reloaded_page_ends_its_predecessors_request_and_keeps_the_result() {
        let live = LiveResults::default();
        let old = tokio::spawn({
            let live = live.clone();
            async move { live.next("old page".into()).await }
        });
        tokio::task::yield_now().await;
        let new = tokio::spawn({
            let live = live.clone();
            async move { live.next("new page".into()).await }
        });
        let old = tokio::time::timeout(Duration::from_secs(5), old)
            .await
            .expect("the old request ends")
            .unwrap();
        assert!(old.is_none());
        live.publish(result("a", "1", 10.0));
        let results = tokio::time::timeout(Duration::from_secs(5), new)
            .await
            .expect("the new page gets the result")
            .unwrap();
        assert_eq!(taken(results), [("a".into(), "1".into(), 10.0)]);
    }

    /// The waiting request has not run again when the result arrives, so both are there when it
    /// looks: it must see its end first.
    #[tokio::test]
    async fn an_ended_request_leaves_a_result_that_is_already_there_to_the_next_page() {
        let live = LiveResults::default();
        let old = tokio::spawn({
            let live = live.clone();
            async move { live.next("old page".into()).await }
        });
        tokio::task::yield_now().await;
        live.end_reader();
        live.publish(result("a", "1", 10.0));
        let old = tokio::time::timeout(Duration::from_secs(5), old)
            .await
            .expect("the old request ends")
            .unwrap();
        assert!(old.is_none());
        assert_eq!(
            taken(live.next("new page".into()).await),
            [("a".into(), "1".into(), 10.0)]
        );
    }

    #[tokio::test]
    async fn results_nobody_takes_stay_bounded() {
        let live = LiveResults::default();
        for tab in 0..MAX_WAITING {
            live.publish(result("a", &tab.to_string(), 0.0));
        }
        live.publish(result("a", "5", 1.0));
        {
            let waiting = live.waiting();
            assert_eq!(waiting.results.len(), MAX_WAITING);
            assert_eq!(waiting.results[0].tab, "0", "a replacement needs no room");
        }
        live.publish(result("a", "new", 0.0));
        let results = taken(live.next("page".into()).await);
        assert_eq!(results.len(), MAX_WAITING);
        assert_eq!(results[0].1, "1", "the oldest made way for a new search");
    }
}
