//! The one running session of a kind (a reading, a voice input), addressed by the id the renderer
//! gave it.

use std::sync::{Arc, Mutex, MutexGuard};

/// The running session's id, its window and its controls. One at a time.
pub(crate) struct CurrentSession<C> {
    current: Mutex<Option<Running<C>>>,
}

struct Running<C> {
    id: String,
    window: String,
    controls: Arc<C>,
}

impl<C> Default for CurrentSession<C> {
    fn default() -> Self {
        Self {
            current: Mutex::new(None),
        }
    }
}

impl<C: Default> CurrentSession<C> {
    fn lock(&self) -> MutexGuard<'_, Option<Running<C>>> {
        self.current.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Makes `id` the running session; `replaced` gets the controls of the one it replaces.
    pub(crate) fn begin(&self, id: &str, window: &str, replaced: impl FnOnce(&C)) -> Arc<C> {
        let controls = Arc::new(C::default());
        let previous = self.lock().replace(Running {
            id: id.to_owned(),
            window: window.to_owned(),
            controls: controls.clone(),
        });
        if let Some(previous) = previous {
            replaced(&previous.controls);
        }
        controls
    }

    /// Applies `apply` if `id` is the running session; false otherwise (a stale request).
    pub(crate) fn with(&self, id: &str, apply: impl FnOnce(&C)) -> bool {
        self.apply_if(|running| running.id == id, apply)
    }

    /// Applies `apply` to the session a window started, if one runs.
    pub(crate) fn with_window(&self, window: &str, apply: impl FnOnce(&C)) {
        self.apply_if(|running| running.window == window, apply);
    }

    /// Applies `apply` to whatever runs.
    pub(crate) fn with_any(&self, apply: impl FnOnce(&C)) {
        self.apply_if(|_| true, apply);
    }

    fn apply_if(&self, wanted: impl Fn(&Running<C>) -> bool, apply: impl FnOnce(&C)) -> bool {
        match self.lock().as_ref() {
            Some(running) if wanted(running) => {
                apply(&running.controls);
                true
            }
            _ => false,
        }
    }

    /// Forgets `id` once it ended, unless another session already replaced it.
    pub(crate) fn finish(&self, id: &str) {
        let mut current = self.lock();
        if current.as_ref().is_some_and(|running| running.id == id) {
            *current = None;
        }
    }
}
