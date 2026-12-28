//! Chess books in PDF beside the board (feedback sheet row 2).
//!
//! A player opens a PDF; Studio keeps a persistent `PdfBook` capability for it (no path reaches the
//! renderer), renders its pages one at a time and finds the printed diagrams on them, recognising
//! each diagram's position on the device ([`detect`], [`recognize`]). Every byte of the book is
//! parsed and every pixel of a page analysed only in the isolated helper child ([`helper`]); the
//! commands here resolve the capability, read the file bounded, run the child under a native-read
//! lease and validate its answer.
//!
//! Units on the wire: pages are 1-based; boxes are 0..=1000 of the page's width and height.

pub(crate) mod detect;
pub(crate) mod helper;
pub(crate) mod recognize;
pub(crate) mod search;
#[cfg(test)]
mod tests;

use crate::infra::path_authority::Place;
use std::{path::PathBuf, sync::Arc, time::Duration};

use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

use crate::{
    coach::scoresheet_pdf::{HelperCommandSpec, HelperFailure, HELPER_DEADLINE},
    error::Error,
    infra::{
        blocking::BLOCKING_GATEWAY,
        path_authority::{PathClass, PathOperation, PathRef, PdfBookHandle, SharedPathAuthority},
    },
};
use helper::Request;

/// Largest book file read (bytes). Scanned books stay well below it.
pub(crate) const MAX_BOOK_BYTES: usize = 256 * 1024 * 1024;
/// Most pages a book may have.
pub(crate) const MAX_BOOK_PAGES: usize = 5_000;
/// Upper end of box coordinates: 0..=1000 of the page's width or height.
pub(crate) const PAGE_UNITS: u16 = 1_000;
/// Book helper children running at the same time over the whole process.
const MAX_BOOK_HELPERS: usize = 2;
/// How long a picked book's dialog grant stays valid before it is promoted.
const BOOK_GRANT_TTL: Duration = Duration::from_secs(120);

/// A box on a page in page units (0..=1000 of the page's width and height), `x0 < x1`, `y0 < y1`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PageBox {
    pub x0: u16,
    pub y0: u16,
    pub x1: u16,
    pub y1: u16,
}

/// A position along a page edge of `size` in page units, clamped to the page.
pub(crate) fn page_units(value: f64, size: f64) -> u16 {
    let units = (value / size * f64::from(PAGE_UNITS)).round();
    units.clamp(0.0, f64::from(PAGE_UNITS)) as u16
}

impl PageBox {
    pub(crate) fn is_valid(&self) -> bool {
        self.x0 < self.x1 && self.y0 < self.y1 && self.x1 <= PAGE_UNITS && self.y1 <= PAGE_UNITS
    }
}

/// One diagram found on a page.
#[derive(Clone, Debug, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BookDiagram {
    /// Where the diagram's 8×8 squares are on the page.
    pub area: PageBox,
    /// The FEN board field as printed, White at the bottom of the picture.
    pub placement: String,
    /// The lowest certainty over the 64 squares, 0..=1.
    pub confidence: f32,
}

/// The FEN board field of 64 square classes (a8 first, rank by rank from the top).
pub(crate) fn placement_of(classes: &[u8]) -> String {
    let mut placement = String::with_capacity(72);
    for (rank, row) in classes.chunks(8).enumerate() {
        let mut empty = 0u8;
        for class in row {
            match recognize::CLASS_LETTERS
                .get(usize::from(*class))
                .copied()
                .flatten()
            {
                None => empty += 1,
                Some(letter) => {
                    if empty > 0 {
                        placement.push(char::from(b'0' + empty));
                        empty = 0;
                    }
                    placement.push(letter);
                }
            }
        }
        if empty > 0 {
            placement.push(char::from(b'0' + empty));
        }
        if rank < 7 {
            placement.push('/');
        }
    }
    placement
}

/// A book as the renderer knows it.
#[derive(Clone, Debug, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BookInfo {
    pub handle: PdfBookHandle,
    /// The file's name.
    pub title: String,
    /// Width ÷ height of every page, in page order.
    pub page_ratios: Vec<f32>,
}

/// One rendered page.
#[derive(Clone, Debug, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BookPage {
    /// The page as a JPEG data URL, long edge 2048 px.
    pub picture: String,
    pub diagrams: Vec<BookDiagram>,
}

/// What a box on a page held.
#[derive(Clone, Debug, PartialEq, Serialize, Type)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(crate) enum RegionReading {
    Diagram { diagram: BookDiagram },
    NoDiagram,
}

/// One entry of a book's table of contents.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BookContentsEntry {
    /// 1 for a chapter, up to 3 for what it holds.
    pub level: u8,
    pub page: u32,
    pub title: String,
}

/// One place a searched text stands in a book.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BookHit {
    pub page: u32,
    /// Where it stands on the page, one box per line.
    pub areas: Vec<PageBox>,
}

/// What a search in a book found.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BookSearch {
    /// In page order. When hits were left out, from the page the search started at to the book's
    /// end and then from its front.
    pub hits: Vec<BookHit>,
    /// Whether hits were left out.
    pub more: bool,
    /// Whether any page has text to search; a scanned book has none.
    pub has_text: bool,
    /// Pages that could not be searched: pictures without text and damaged ones, not blank ones.
    pub unsearched_pages: u32,
}

/// Limits the book helper children over the process.
pub(crate) struct BookHelpers {
    permits: Arc<Semaphore>,
}

impl Default for BookHelpers {
    fn default() -> Self {
        Self {
            permits: Arc::new(Semaphore::new(MAX_BOOK_HELPERS)),
        }
    }
}

fn map_helper_failure(failure: HelperFailure) -> Error {
    match failure {
        HelperFailure::Cancelled => Error::Cancellation,
        other => {
            log::warn!("book helper failed: {other}");
            // The test binary installs no logger, so a failing test would otherwise lose which
            // helper failure became `UnreadableBook` (f-20261209-01).
            #[cfg(test)]
            eprintln!("book helper failed: {other}");
            Error::UnreadableBook
        }
    }
}

/// Reads the book through `path` (a `PdfBookRead` grant or capability), bounded.
fn read_book_bytes(
    authority: &SharedPathAuthority,
    path: &PathRef,
    cancellation: &CancellationToken,
) -> Result<Vec<u8>, Error> {
    let (file, declared) =
        crate::infra::path_authority::pdf_book_reader_for(authority, path, MAX_BOOK_BYTES)?;
    crate::infra::path_authority::read_verified_document_bytes(
        file,
        declared,
        MAX_BOOK_BYTES,
        cancellation,
    )
}

/// Runs one helper request for the book behind `path`, holding a helper permit, on the blocking
/// pool. The permit is awaited under `cancellation`.
async fn run_book_request(
    helpers: &BookHelpers,
    authority: SharedPathAuthority,
    path: PathRef,
    request: Request,
    spec: HelperCommandSpec,
    cancellation: CancellationToken,
) -> Result<Vec<u8>, Error> {
    let permit = tokio::select! {
        biased;
        () = cancellation.cancelled() => return Err(Error::Cancellation),
        permit = Arc::clone(&helpers.permits).acquire_owned() => {
            permit.map_err(|_| Error::Cancellation)?
        }
    };
    BLOCKING_GATEWAY
        .spawn_cancellable(cancellation, move |cancellation| {
            let _permit = permit;
            let bytes = read_book_bytes(&authority, &path, cancellation)?;
            helper::run_request(&spec, &request, bytes, HELPER_DEADLINE, cancellation)
                .map_err(map_helper_failure)
        })
        .await
}

fn page_ratios(sizes: &[(f32, f32)]) -> Vec<f32> {
    sizes.iter().map(|(width, height)| width / height).collect()
}

fn display_title(path: &std::path::Path) -> String {
    path.file_stem()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| "Book".into())
}

/// Picks a PDF, proves it is a readable book in the helper, then promotes the picker's grant to a
/// persistent `PdfBook` capability bound to the identity that was read.
pub(crate) async fn open_book(
    helpers: &BookHelpers,
    authority: SharedPathAuthority,
    pick: impl FnOnce() -> Option<Result<PathBuf, Error>> + Send + 'static,
    spec: HelperCommandSpec,
    cancellation: CancellationToken,
) -> Result<BookInfo, Error> {
    let picked = tokio::select! {
        biased;
        () = cancellation.cancelled() => return Err(Error::Cancellation),
        picked = tokio::task::spawn_blocking(pick) => {
            picked.map_err(crate::file_workspace::map_picker_join)?
        }
    };
    let path = picked.ok_or(Error::Cancellation)??;
    let title = display_title(&path);
    let grant_path = path.clone();
    let grant_title = title.clone();
    let grant_authority = authority.clone();
    let grant = BLOCKING_GATEWAY
        .spawn(move || {
            grant_authority.with_paths(&[Place::Picked(&grant_path)], |authority| {
                authority.grant_dialog(
                    &grant_path,
                    grant_title,
                    PathClass::BoundedDialogGrant,
                    PathOperation::PdfBookRead,
                    BOOK_GRANT_TTL,
                    // One use reads the book, the promotion takes the grant.
                    2,
                )
            })?
        })
        .await?;
    let answer = run_book_request(
        helpers,
        authority.clone(),
        grant.clone(),
        Request::Info,
        spec,
        cancellation,
    )
    .await;
    let promote_authority = authority.clone();
    let promote_grant = grant.clone();
    let promote_title = title.clone();
    let finish = move |answer: Result<Vec<u8>, Error>| -> Result<BookInfo, Error> {
        let result = answer.and_then(|answer| {
            let sizes = helper::parse_info(&answer).map_err(map_helper_failure)?;
            let handle = promote_authority
                .with_paths(&[Place::Stored(&promote_grant)], |authority| {
                    authority.promote_pdf_book(&promote_grant, promote_title.clone())
                })??;
            Ok(BookInfo {
                handle,
                title: promote_title,
                page_ratios: page_ratios(&sizes),
            })
        });
        if result.is_err() {
            let _ = promote_authority.with_mut(|authority| authority.revoke_dialog(&promote_grant));
        }
        result
    };
    BLOCKING_GATEWAY.spawn(move || finish(answer)).await
}

/// Reads a stored book again (a restored tab): its title and page shapes.
pub(crate) async fn read_book_info(
    helpers: &BookHelpers,
    authority: SharedPathAuthority,
    handle: PdfBookHandle,
    spec: HelperCommandSpec,
    cancellation: CancellationToken,
) -> Result<BookInfo, Error> {
    let title_authority = authority.clone();
    let title_handle = handle.clone();
    let answer = run_book_request(
        helpers,
        authority,
        handle.path_ref().clone(),
        Request::Info,
        spec,
        cancellation,
    )
    .await?;
    let sizes = helper::parse_info(&answer).map_err(map_helper_failure)?;
    // The stored name is already the file's stem (`display_title` at the promotion).
    let title = title_authority
        .with_paths(&[Place::Stored(title_handle.path_ref())], |authority| {
            authority.display_name(title_handle.path_ref())
        })??;
    Ok(BookInfo {
        handle,
        title,
        page_ratios: page_ratios(&sizes),
    })
}

fn checked_page(page: u32) -> Result<u32, Error> {
    if page == 0 || page as usize > MAX_BOOK_PAGES {
        return Err(Error::InvalidInput("page out of range".into()));
    }
    Ok(page)
}

/// Renders one page and finds its diagrams.
pub(crate) async fn render_page(
    helpers: &BookHelpers,
    authority: SharedPathAuthority,
    handle: PdfBookHandle,
    page: u32,
    spec: HelperCommandSpec,
    cancellation: CancellationToken,
) -> Result<BookPage, Error> {
    let page = checked_page(page)?;
    let answer = run_book_request(
        helpers,
        authority,
        handle.path_ref().clone(),
        Request::Page(page),
        spec,
        cancellation,
    )
    .await?;
    BLOCKING_GATEWAY
        .spawn(move || {
            let rendered = helper::parse_page(&answer).map_err(map_helper_failure)?;
            let picture = crate::coach::scoresheet_photo::process_image_bytes(&rendered.jpeg)
                .map_err(|_| map_helper_failure(HelperFailure::MalformedOutput))?;
            Ok(BookPage {
                picture: picture.data_url,
                diagrams: rendered.diagrams,
            })
        })
        .await
}

/// Renders one page at [`helper::SHARP_LONG_EDGE`] as a JPEG data URL, without its diagrams: the
/// picture for a page drawn larger than [`render_page`]'s.
pub(crate) async fn render_sharp_page(
    helpers: &BookHelpers,
    authority: SharedPathAuthority,
    handle: PdfBookHandle,
    page: u32,
    spec: HelperCommandSpec,
    cancellation: CancellationToken,
) -> Result<String, Error> {
    let page = checked_page(page)?;
    let answer = run_book_request(
        helpers,
        authority,
        handle.path_ref().clone(),
        Request::Sharp(page),
        spec,
        cancellation,
    )
    .await?;
    BLOCKING_GATEWAY
        .spawn(move || {
            let jpeg = helper::parse_sharp(&answer).map_err(map_helper_failure)?;
            crate::coach::scoresheet_photo::process_image_bytes_bounded(
                &jpeg,
                helper::SHARP_LONG_EDGE,
                helper::MAX_SHARP_JPEG_BYTES,
            )
            .map(|picture| picture.data_url)
            .map_err(|_| map_helper_failure(HelperFailure::MalformedOutput))
        })
        .await
}

/// Looks for a diagram inside a box the player drew on a page.
pub(crate) async fn recognize_region(
    helpers: &BookHelpers,
    authority: SharedPathAuthority,
    handle: PdfBookHandle,
    page: u32,
    area: PageBox,
    spec: HelperCommandSpec,
    cancellation: CancellationToken,
) -> Result<RegionReading, Error> {
    let page = checked_page(page)?;
    if !area.is_valid() {
        return Err(Error::InvalidInput("invalid box".into()));
    }
    let answer = run_book_request(
        helpers,
        authority,
        handle.path_ref().clone(),
        Request::Region(page, area),
        spec,
        cancellation,
    )
    .await?;
    Ok(
        match helper::parse_region(&answer).map_err(map_helper_failure)? {
            Some(diagram) => RegionReading::Diagram { diagram },
            None => RegionReading::NoDiagram,
        },
    )
}

/// Reads the book's table of contents; empty when the PDF has none.
pub(crate) async fn read_contents(
    helpers: &BookHelpers,
    authority: SharedPathAuthority,
    handle: PdfBookHandle,
    spec: HelperCommandSpec,
    cancellation: CancellationToken,
) -> Result<Vec<BookContentsEntry>, Error> {
    let answer = run_book_request(
        helpers,
        authority,
        handle.path_ref().clone(),
        Request::Contents,
        spec,
        cancellation,
    )
    .await?;
    helper::parse_contents(&answer).map_err(map_helper_failure)
}

/// Finds a text on the pages of the book, from the page `from` on and then from the front.
pub(crate) async fn search_book(
    helpers: &BookHelpers,
    authority: SharedPathAuthority,
    handle: PdfBookHandle,
    query: &str,
    from: u32,
    spec: HelperCommandSpec,
    cancellation: CancellationToken,
) -> Result<BookSearch, Error> {
    let from = checked_page(from)?;
    let query = search::checked_query(query)
        .ok_or_else(|| Error::InvalidInput("search text out of range".into()))?;
    let answer = run_book_request(
        helpers,
        authority,
        handle.path_ref().clone(),
        Request::Search(query, from),
        spec,
        cancellation,
    )
    .await?;
    helper::parse_search(&answer).map_err(map_helper_failure)
}

/// The helper command of this executable, as an `Error` for the commands.
pub(crate) fn production_spec() -> Result<HelperCommandSpec, Error> {
    helper::helper_spec().map_err(map_helper_failure)
}

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

/// What a book command works with.
struct BookCall {
    helpers: Arc<BookHelpers>,
    authority: SharedPathAuthority,
    spec: HelperCommandSpec,
    cancellation: CancellationToken,
}

/// Runs a book command under the call's native-read lease: the renderer's ticket (window
/// cancellation, Stop, exit drain) or, without one, an accepted read.
async fn run_book_command<T, Work>(
    ticket: Option<String>,
    window: &tauri::WebviewWindow,
    state: &crate::StudioState,
    label: &'static str,
    work: impl FnOnce(BookCall) -> Work,
) -> Result<T, Error>
where
    T: Send + 'static,
    Work: std::future::Future<Output = Result<T, Error>> + Send + 'static,
{
    let operation = crate::native_read_operation(ticket, window, state, label)?;
    let call = BookCall {
        helpers: Arc::clone(&state.book_helpers),
        authority: state.pgn_path_authority.clone(),
        spec: production_spec()?,
        cancellation: operation.token(),
    };
    crate::infra::operations::run_native_operation(operation, label, work(call)).await
}

/// Opens the file picker for a chess book (PDF) and answers the opened book. The lease is claimed
/// before the picker opens, so a slow choice keeps its reservation and Stop reaches the wait.
#[tauri::command]
#[specta::specta]
pub(crate) async fn book_open(
    ticket: Option<String>,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<BookInfo, Error> {
    use tauri_plugin_dialog::DialogExt;
    run_book_command(ticket, &window, &state, "book_open", |call| async move {
        let pick = move || {
            app.dialog()
                .file()
                .add_filter("PDF", &["pdf", "PDF"])
                .blocking_pick_file()
                .map(|path| {
                    path.into_path()
                        .map_err(|error| Error::native_selection("invalid book selection", error))
                })
        };
        open_book(
            &call.helpers,
            call.authority,
            pick,
            call.spec,
            call.cancellation,
        )
        .await
    })
    .await
}

/// Reads a stored book again (a restored tab).
#[tauri::command]
#[specta::specta]
pub(crate) async fn book_info(
    handle: PdfBookHandle,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<BookInfo, Error> {
    run_book_command(ticket, &window, &state, "book_info", |call| async move {
        read_book_info(
            &call.helpers,
            call.authority,
            handle,
            call.spec,
            call.cancellation,
        )
        .await
    })
    .await
}

/// Renders one page (1-based) of a book and finds its diagrams.
#[tauri::command]
#[specta::specta]
pub(crate) async fn book_render_page(
    handle: PdfBookHandle,
    page: u32,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<BookPage, Error> {
    run_book_command(
        ticket,
        &window,
        &state,
        "book_render_page",
        |call| async move {
            render_page(
                &call.helpers,
                call.authority,
                handle,
                page,
                call.spec,
                call.cancellation,
            )
            .await
        },
    )
    .await
}

/// Renders one page (1-based) of a book sharply, for a page drawn larger than its ordinary picture.
#[tauri::command]
#[specta::specta]
pub(crate) async fn book_render_sharp_page(
    handle: PdfBookHandle,
    page: u32,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<String, Error> {
    run_book_command(
        ticket,
        &window,
        &state,
        "book_render_sharp_page",
        |call| async move {
            render_sharp_page(
                &call.helpers,
                call.authority,
                handle,
                page,
                call.spec,
                call.cancellation,
            )
            .await
        },
    )
    .await
}

/// Looks for a diagram inside a box the player drew on a page (1-based).
#[tauri::command]
#[specta::specta]
pub(crate) async fn book_recognize_region(
    handle: PdfBookHandle,
    page: u32,
    area: PageBox,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<RegionReading, Error> {
    run_book_command(
        ticket,
        &window,
        &state,
        "book_recognize_region",
        |call| async move {
            recognize_region(
                &call.helpers,
                call.authority,
                handle,
                page,
                area,
                call.spec,
                call.cancellation,
            )
            .await
        },
    )
    .await
}

/// Reads a book's table of contents.
#[tauri::command]
#[specta::specta]
pub(crate) async fn book_contents(
    handle: PdfBookHandle,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<Vec<BookContentsEntry>, Error> {
    run_book_command(
        ticket,
        &window,
        &state,
        "book_contents",
        |call| async move {
            read_contents(
                &call.helpers,
                call.authority,
                handle,
                call.spec,
                call.cancellation,
            )
            .await
        },
    )
    .await
}

/// Finds a text on the pages of a book, from the page `from` on and then from the front.
#[tauri::command]
#[specta::specta]
pub(crate) async fn book_search(
    handle: PdfBookHandle,
    query: String,
    from: u32,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<BookSearch, Error> {
    run_book_command(ticket, &window, &state, "book_search", |call| async move {
        search_book(
            &call.helpers,
            call.authority,
            handle,
            &query,
            from,
            call.spec,
            call.cancellation,
        )
        .await
    })
    .await
}
