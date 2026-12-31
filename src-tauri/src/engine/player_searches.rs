//! How many engine searches of the player run right now, so work in the background can give way.
//!
//! Interactive analysis, a report the player started, an engine game and a question to the Coach
//! each hold a [`PlayerSearch`] for as long as they use the engine. The background review and the
//! steps of a Coach job hold none. The supervisor cannot tell this: an engine that has finished its
//! search stays there, warm and idle.

use std::sync::Arc;

use tokio::sync::watch;

/// The `tab` a report of the background review names; must match `BACKGROUND_REVIEW_TAB` in
/// `backgroundReviewer.ts`.
pub const BACKGROUND_REVIEW_TAB: &str = "background-review";

#[derive(Clone)]
pub struct PlayerSearches {
    running: Arc<watch::Sender<usize>>,
    #[cfg(any(test, feature = "test-support"))]
    begun: Arc<std::sync::atomic::AtomicUsize>,
}

impl Default for PlayerSearches {
    fn default() -> Self {
        Self {
            running: Arc::new(watch::Sender::new(0)),
            #[cfg(any(test, feature = "test-support"))]
            begun: Arc::default(),
        }
    }
}

/// One search of the player; it ends when this is dropped, on every way out.
pub struct PlayerSearch(PlayerSearches);

impl PlayerSearches {
    pub fn begin(&self) -> PlayerSearch {
        self.running.send_modify(|running| *running += 1);
        #[cfg(any(test, feature = "test-support"))]
        self.begun.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        PlayerSearch(self.clone())
    }

    /// The search of a report made for `tab`, unless it is the background review's.
    pub fn begin_report(&self, tab: &str) -> Option<PlayerSearch> {
        (tab != BACKGROUND_REVIEW_TAB).then(|| self.begin())
    }

    /// How many searches have begun so far.
    #[cfg(any(test, feature = "test-support"))]
    pub fn begun_for_test(&self) -> usize {
        self.begun.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Returns once no search of the player runs.
    pub async fn none_running(&self) {
        // The sender lives in `self`, so waiting cannot fail.
        let _ = self
            .running
            .subscribe()
            .wait_for(|running| *running == 0)
            .await;
    }
}

impl Drop for PlayerSearch {
    fn drop(&mut self) {
        self.0
            .running
            .send_modify(|running| *running = running.saturating_sub(1));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn waits_until_the_last_search_ended() {
        let searches = PlayerSearches::default();
        searches.none_running().await;
        let (first, second) = (searches.begin(), searches.begin());
        let idle =
            || tokio::time::timeout(std::time::Duration::from_secs(1), searches.none_running());
        assert!(idle().await.is_err());
        drop(first);
        assert!(idle().await.is_err());
        drop(second);
        assert!(idle().await.is_ok());
    }

    #[test]
    fn the_background_review_names_the_same_tab() {
        let searches = PlayerSearches::default();
        assert!(searches.begin_report(BACKGROUND_REVIEW_TAB).is_none());
        assert!(searches.begin_report("report-tab").is_some());
        let source = include_str!("../../../src/utils/coach/backgroundReviewer.ts");
        assert!(source.contains(&format!(
            "export const BACKGROUND_REVIEW_TAB = \"{BACKGROUND_REVIEW_TAB}\";"
        )));
    }
}
