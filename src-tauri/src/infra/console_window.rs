//! Child processes that run without a window of their own (Windows only).

/// The process creation flag that keeps a console child (an engine, a helper) from opening a
/// console window.
pub(crate) const CREATE_NO_WINDOW: u32 = 0x0800_0000;
