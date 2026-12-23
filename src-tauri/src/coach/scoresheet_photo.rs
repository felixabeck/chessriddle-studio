//! Native picture intake: for scoresheets the file picker (photos and PDFs), the system clipboard
//! (images) and window drag-and-drop (photos and PDFs); for one picture read outside a scoresheet
//! (a board picture in the lesson dialog) the clipboard and a single-image picker; for the pictures
//! of a Coach or Assistant question a picker and the same drop (images only, at most
//! [`MAX_CHAT_PICTURES`]).
//!
//! Raster images and PDF pages rendered by the isolated helper feed one bounded processor that
//! validates magic bytes, applies EXIF orientation, scales down to the caller's long edge
//! ([`MAX_LONG_EDGE`] for scoresheets and the pictures of a question, [`MAX_PICTURE_LONG_EDGE`]
//! for a single board picture), and
//! re-encodes as JPEG from pixels (stripping all metadata, including camera location).

use crate::infra::path_authority::Place;
use std::{
    collections::HashMap,
    io::Cursor,
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

use crate::infra::clipboard::ClipboardReadError;
use base64::Engine as _;
use image::{
    codecs::jpeg::JpegEncoder, imageops::FilterType, metadata::Orientation, DynamicImage,
    ImageDecoder, ImageFormat, ImageReader, Limits, Rgb, RgbImage, RgbaImage,
};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::Manager as _;
use tauri_plugin_dialog::DialogExt;
use tauri_specta::Event;
use uuid::Uuid;

use crate::pgn_drop::{drag_css_position, DropWindow, PgnFileDragPosition};
use crate::window_cloak::MAIN_WINDOW_LABEL;

use super::{
    coach,
    error::CoachError,
    scoresheet_pdf::{render_pdf_in_helper, RenderedPdf},
};
use crate::infra::{
    blocking::BLOCKING_GATEWAY,
    capped_grants::{grant_capped, saturating_u32, CappedGrants},
    path_authority::{
        image_reader_for, read_verified_image_bytes, PathClass, PathOperation, PathRef,
        SharedPathAuthority, PICKER_DIALOG_GRANT_TTL,
    },
    validation::{detect_allowed_raster_format, RasterFormat},
};

pub(crate) const MAX_SCORESHEET_PHOTOS: usize = 4;
/// Pictures one Coach or Assistant question carries at most; the renderer states the same number.
pub(crate) const MAX_CHAT_PICTURES: usize = 3;
pub(crate) const MAX_INPUT_FILE_BYTES: usize = 32 * 1024 * 1024;
pub(crate) const MAX_DECODE_DIMENSION: u32 = 12_000;
pub(crate) const MAX_DECODE_ALLOC_BYTES: u64 = 256 * 1024 * 1024;
/// Long edge of a scoresheet photo or PDF page.
pub(crate) const MAX_LONG_EDGE: u32 = 2_048;
/// Long edge of one picture read by the model outside a scoresheet: a board picture in the
/// lesson dialog, and the document pictures of plan 5c.
pub(crate) const MAX_PICTURE_LONG_EDGE: u32 = 1_024;
pub(crate) const MAX_OUTPUT_JPEG_BYTES: usize = 1_536 * 1024;
const JPEG_QUALITY_PRIMARY: u8 = 85;
const JPEG_QUALITY_FALLBACK: u8 = 70;
const JPEG_DATA_URL_PREFIX: &str = "data:image/jpeg;base64,";

const ACCEPTED_FORMATS: &[RasterFormat] =
    &[RasterFormat::Jpeg, RasterFormat::Png, RasterFormat::Webp];

const PDF_MAGIC: &[u8] = b"%PDF-";

const SCORESHEET_EXTENSIONS: [&str; 5] = ["jpg", "jpeg", "png", "webp", "pdf"];
const PICTURE_EXTENSIONS: [&str; 4] = ["jpg", "jpeg", "png", "webp"];
/// GTK file filters are case-sensitive, so every extension is listed in lower and upper case.
const PICKER_EXTENSIONS: [&str; 10] = [
    "jpg", "JPG", "jpeg", "JPEG", "png", "PNG", "webp", "WEBP", "pdf", "PDF",
];
/// The single-picture picker: images only, in lower and upper case like [`PICKER_EXTENSIONS`].
const PICTURE_PICKER_EXTENSIONS: [&str; 8] =
    ["jpg", "JPG", "jpeg", "JPEG", "png", "PNG", "webp", "WEBP"];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ScoresheetPhoto {
    pub data_url: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ScoresheetPhotoBatch {
    pub photos: Vec<ScoresheetPhoto>,
    pub skipped: u32,
    pub failed: u32,
}

/// Sent to the main window, whose renderer also owns what the second window shows, when photo or PDF
/// files are dropped on either. `position` is where it was
/// released, in CSS pixels from the webview's top-left corner (the PGN drop's conversion), so the
/// renderer hands the drop to the one consumer under that point.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ScoresheetPhotosDropped {
    pub drop: String,
    pub position: PgnFileDragPosition,
}

/// The grants of one drop for one kind of consumer, with the files the drop left out of it.
struct DroppedGrants {
    grants: Vec<PathRef>,
    skipped: u32,
    failed: u32,
}

/// One drop, staged for whichever consumer takes it: the scoresheet import (photos and PDFs, at
/// most [`MAX_SCORESHEET_PHOTOS`]) or the pictures of a question (images only, at most
/// [`MAX_CHAT_PICTURES`]). A take consumes the whole slot.
struct DroppedPhotoSlot {
    id: String,
    scoresheet: DroppedGrants,
    pictures: DroppedGrants,
}

/// Per-window-label slot holding single-use dialog grants (never file bytes) for the most recent
/// image drop on that window.
#[derive(Default)]
pub(crate) struct DroppedPhotoSlots {
    slots: Mutex<HashMap<String, DroppedPhotoSlot>>,
}

impl DroppedPhotoSlots {
    fn put(&self, window: &str, slot: DroppedPhotoSlot) {
        self.slots
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(window.to_owned(), slot);
    }

    fn take(&self, window: &str, drop_id: &str) -> Option<DroppedPhotoSlot> {
        let mut slots = self.slots.lock().unwrap_or_else(PoisonError::into_inner);
        let matches = slots.get(window).is_some_and(|slot| slot.id == drop_id);
        if matches {
            slots.remove(window)
        } else {
            None
        }
    }

    pub(crate) fn clear_window(&self, window: &str) {
        self.slots
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(window);
    }
}

pub(crate) fn is_scoresheet_file_path(path: &Path) -> bool {
    has_extension_in(path, &SCORESHEET_EXTENSIONS)
}

/// Whether `path` ends in one of `extensions`, in any letter case.
fn has_extension_in(path: &Path, extensions: &[&str]) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            extensions
                .iter()
                .any(|known| ext.eq_ignore_ascii_case(known))
        })
}

fn is_pdf_bytes(bytes: &[u8]) -> bool {
    bytes.starts_with(PDF_MAGIC)
}

fn to_image_format(format: RasterFormat) -> Option<ImageFormat> {
    match format {
        RasterFormat::Jpeg => Some(ImageFormat::Jpeg),
        RasterFormat::Png => Some(ImageFormat::Png),
        RasterFormat::Webp => Some(ImageFormat::WebP),
        RasterFormat::Gif => None,
    }
}

/// Composites alpha over white before JPEG encoding so transparent regions do not turn black.
fn flatten_to_rgb8(image: DynamicImage) -> RgbImage {
    if !image.color().has_alpha() {
        return image.into_rgb8();
    }
    let rgba = image.into_rgba8();
    let (width, height) = rgba.dimensions();
    let mut rgb = RgbImage::new(width, height);
    for (dst, src) in rgb.pixels_mut().zip(rgba.pixels()) {
        let [r, g, b, a] = src.0;
        let alpha = u16::from(a);
        let inv = 255u16.saturating_sub(alpha);
        let blend = |channel: u8| -> u8 { ((u16::from(channel) * alpha + 255 * inv) / 255) as u8 };
        *dst = Rgb([blend(r), blend(g), blend(b)]);
    }
    rgb
}

fn encode_jpeg(rgb: &RgbImage, quality: u8) -> Result<Vec<u8>, CoachError> {
    let mut out = Vec::new();
    let mut encoder = JpegEncoder::new_with_quality(&mut out, quality);
    encoder
        .encode_image(rgb)
        .map_err(|_| CoachError::PhotoUnreadable)?;
    Ok(out)
}

pub(crate) fn encode_rgb_jpeg_bounded(
    rgb: &RgbImage,
    max_output_bytes: usize,
) -> Result<Vec<u8>, CoachError> {
    let mut jpeg = encode_jpeg(rgb, JPEG_QUALITY_PRIMARY)?;
    if jpeg.len() > max_output_bytes {
        jpeg = encode_jpeg(rgb, JPEG_QUALITY_FALLBACK)?;
    }
    if jpeg.len() > max_output_bytes {
        return Err(CoachError::PhotoUnreadable);
    }
    Ok(jpeg)
}

/// Encodes raw JPEG bytes as a `data:image/jpeg;base64,...` data URL.
pub(crate) fn encode_jpeg_data_url(jpeg: &[u8]) -> String {
    let mut data_url =
        String::with_capacity(JPEG_DATA_URL_PREFIX.len() + 4 * jpeg.len().div_ceil(3));
    data_url.push_str(JPEG_DATA_URL_PREFIX);
    base64::engine::general_purpose::STANDARD.encode_string(jpeg, &mut data_url);
    data_url
}

/// Scales down to at most `long_edge` px on the long edge and re-encodes as bounded JPEG.
fn encode_processed_image(
    mut image: DynamicImage,
    long_edge: u32,
    max_output_bytes: usize,
) -> Result<ScoresheetPhoto, CoachError> {
    let (width, height) = (image.width(), image.height());
    if width == 0 || height == 0 {
        return Err(CoachError::PhotoUnreadable);
    }
    if width > long_edge || height > long_edge {
        image = image.resize(long_edge, long_edge, FilterType::Lanczos3);
    }
    let rgb = flatten_to_rgb8(image);
    let jpeg = encode_rgb_jpeg_bounded(&rgb, max_output_bytes)?;
    Ok(ScoresheetPhoto {
        data_url: encode_jpeg_data_url(&jpeg),
    })
}

/// Decodes JPEG/PNG/WebP bytes (by magic bytes, never extension), applies EXIF orientation,
/// scales down to at most 2,048 px on the long edge, and re-encodes as metadata-free JPEG.
pub(crate) fn process_image_bytes(bytes: &[u8]) -> Result<ScoresheetPhoto, CoachError> {
    process_image_bytes_within(bytes, MAX_LONG_EDGE)
}

/// Decodes JPEG/PNG/WebP bytes (by magic bytes, never extension), applies EXIF orientation,
/// scales down to at most `long_edge` px on the long edge, and re-encodes as metadata-free JPEG.
pub(crate) fn process_image_bytes_within(
    bytes: &[u8],
    long_edge: u32,
) -> Result<ScoresheetPhoto, CoachError> {
    process_image_bytes_bounded(bytes, long_edge, MAX_OUTPUT_JPEG_BYTES)
}

/// [`process_image_bytes_within`] with the bound of the JPEG it answers given.
pub(crate) fn process_image_bytes_bounded(
    bytes: &[u8],
    long_edge: u32,
    max_output_bytes: usize,
) -> Result<ScoresheetPhoto, CoachError> {
    if bytes.is_empty() || bytes.len() > MAX_INPUT_FILE_BYTES {
        return Err(CoachError::PhotoUnreadable);
    }
    let format = detect_allowed_raster_format(bytes, ACCEPTED_FORMATS)
        .and_then(to_image_format)
        .ok_or(CoachError::PhotoUnreadable)?;

    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_DECODE_DIMENSION);
    limits.max_image_height = Some(MAX_DECODE_DIMENSION);
    limits.max_alloc = Some(MAX_DECODE_ALLOC_BYTES);
    reader.limits(limits);

    let mut decoder = reader
        .into_decoder()
        .map_err(|_| CoachError::PhotoUnreadable)?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut image = DynamicImage::from_decoder(decoder).map_err(|_| CoachError::PhotoUnreadable)?;
    image.apply_orientation(orientation);
    encode_processed_image(image, long_edge, max_output_bytes)
}

/// Processes raw RGBA pixels from the native clipboard through the same scaling and JPEG encoder,
/// at the scoresheet's 2,048 px; the clipboard read passes its edge to
/// [`process_rgba_image_within`].
#[cfg(test)]
pub(crate) fn process_rgba_image(
    width: usize,
    height: usize,
    bytes: &[u8],
) -> Result<ScoresheetPhoto, CoachError> {
    process_rgba_image_within(width, height, bytes, MAX_LONG_EDGE)
}

/// [`process_rgba_image`] with the long edge given.
pub(crate) fn process_rgba_image_within(
    width: usize,
    height: usize,
    bytes: &[u8],
    long_edge: u32,
) -> Result<ScoresheetPhoto, CoachError> {
    if width == 0
        || height == 0
        || width > MAX_DECODE_DIMENSION as usize
        || height > MAX_DECODE_DIMENSION as usize
    {
        return Err(CoachError::PhotoUnreadable);
    }
    let expected = width
        .checked_mul(height)
        .and_then(|pixels| pixels.checked_mul(4))
        .ok_or(CoachError::PhotoUnreadable)?;
    if bytes.len() != expected || (bytes.len() as u64) > MAX_DECODE_ALLOC_BYTES {
        return Err(CoachError::PhotoUnreadable);
    }
    let rgba = RgbaImage::from_raw(width as u32, height as u32, bytes.to_vec())
        .ok_or(CoachError::PhotoUnreadable)?;
    encode_processed_image(
        DynamicImage::ImageRgba8(rgba),
        long_edge,
        MAX_OUTPUT_JPEG_BYTES,
    )
}

fn grant_image_path(
    authority: &SharedPathAuthority,
    path: &Path,
) -> Result<PathRef, crate::error::Error> {
    let display_name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Scoresheet photo".into());
    authority.with_paths(&[Place::Picked(path)], |authority| {
        authority.grant_dialog(
            path,
            display_name,
            PathClass::SingleDialogGrant,
            PathOperation::ImageRead,
            PICKER_DIALOG_GRANT_TTL,
            1,
        )
    })?
}

fn read_grant_bytes(
    authority: &SharedPathAuthority,
    grant: &PathRef,
) -> Result<Vec<u8>, CoachError> {
    let (file, declared) = image_reader_for(authority, grant, MAX_INPUT_FILE_BYTES)
        .map_err(|_| CoachError::PhotoUnreadable)?;
    read_verified_image_bytes(file, declared, MAX_INPUT_FILE_BYTES)
        .map_err(|_| CoachError::PhotoUnreadable)
}

enum BatchItem<T> {
    Ready(T),
    Failed,
}

/// What one intake keeps: its picture count, and whether a PDF is rendered into pages (the
/// scoresheet) or left out and counted as skipped (the pictures of a question).
#[derive(Clone, Copy)]
struct BatchRules {
    cap: usize,
    render_pdfs: bool,
}

const SCORESHEET_BATCH: BatchRules = BatchRules {
    cap: MAX_SCORESHEET_PHOTOS,
    render_pdfs: true,
};

const CHAT_BATCH: BatchRules = BatchRules {
    cap: MAX_CHAT_PICTURES,
    render_pdfs: false,
};

/// Shared batch builder for picked and dropped intake.
///
/// The caller enforces the intake's file cap before passing `items` and supplies
/// `initial_skipped` and `initial_failed`. Within those files, at most `rules.cap` images are
/// returned in total: once the image budget is full, remaining items are counted in `skipped` one
/// each. With `rules.render_pdfs`, unrendered PDF pages are counted in `skipped` by page count and
/// any PDF failure is all-or-nothing (leaving the image budget free for later files); without it,
/// a PDF is counted in `skipped` and never reaches the PDF helper.
fn process_file_batch_with<I, T, FResolve, FPdf>(
    authority: &SharedPathAuthority,
    items: I,
    rules: BatchRules,
    initial_skipped: u32,
    initial_failed: u32,
    mut resolve_grant: FResolve,
    mut render_pdf: FPdf,
) -> ScoresheetPhotoBatch
where
    I: IntoIterator<Item = BatchItem<T>>,
    FResolve: FnMut(&SharedPathAuthority, T) -> Result<PathRef, CoachError>,
    FPdf: FnMut(&[u8], usize) -> Result<RenderedPdf, CoachError>,
{
    let mut photos = Vec::with_capacity(rules.cap);
    let mut skipped = initial_skipped;
    let mut failed = initial_failed;

    for item in items {
        let remaining = rules.cap.saturating_sub(photos.len());
        if remaining == 0 {
            skipped = skipped.saturating_add(1);
            continue;
        }

        let grant = match item {
            BatchItem::Ready(value) => match resolve_grant(authority, value) {
                Ok(grant) => grant,
                Err(_) => {
                    failed = failed.saturating_add(1);
                    continue;
                }
            },
            BatchItem::Failed => {
                failed = failed.saturating_add(1);
                continue;
            }
        };

        let Ok(bytes) = read_grant_bytes(authority, &grant) else {
            failed = failed.saturating_add(1);
            continue;
        };

        if is_pdf_bytes(&bytes) && !rules.render_pdfs {
            skipped = skipped.saturating_add(1);
        } else if is_pdf_bytes(&bytes) {
            match render_pdf(&bytes, remaining) {
                Ok(rendered) => {
                    let unrendered = rendered.total_pages.saturating_sub(rendered.photos.len());
                    skipped = skipped.saturating_add(u32::try_from(unrendered).unwrap_or(u32::MAX));
                    photos.extend(rendered.photos);
                }
                Err(_) => {
                    failed = failed.saturating_add(1);
                }
            }
        } else {
            match process_image_bytes(&bytes) {
                Ok(photo) => photos.push(photo),
                Err(_) => failed = failed.saturating_add(1),
            }
        }
    }

    ScoresheetPhotoBatch {
        photos,
        skipped,
        failed,
    }
}

fn process_picked_selections<E>(
    authority: &SharedPathAuthority,
    selections: Vec<Result<PathBuf, E>>,
    rules: BatchRules,
) -> ScoresheetPhotoBatch {
    process_picked_selections_with(authority, selections, rules, render_pdf_in_helper)
}

fn process_picked_selections_with<E, FPdf>(
    authority: &SharedPathAuthority,
    selections: Vec<Result<PathBuf, E>>,
    rules: BatchRules,
    render_pdf: FPdf,
) -> ScoresheetPhotoBatch
where
    FPdf: FnMut(&[u8], usize) -> Result<RenderedPdf, CoachError>,
{
    let total = selections.len();
    let initial_skipped = total.saturating_sub(rules.cap) as u32;
    let items = selections
        .into_iter()
        .take(rules.cap)
        .map(|selection| match selection {
            Ok(path) => BatchItem::Ready(path),
            Err(_) => BatchItem::Failed,
        });
    process_file_batch_with(
        authority,
        items,
        rules,
        initial_skipped,
        0,
        |authority, path| {
            grant_image_path(authority, &path).map_err(|_| CoachError::PhotoUnreadable)
        },
        render_pdf,
    )
}

fn process_dropped_grants(
    authority: &SharedPathAuthority,
    dropped: DroppedGrants,
    rules: BatchRules,
) -> ScoresheetPhotoBatch {
    process_dropped_grants_with(authority, dropped, rules, render_pdf_in_helper)
}

fn process_dropped_grants_with<FPdf>(
    authority: &SharedPathAuthority,
    dropped: DroppedGrants,
    rules: BatchRules,
    render_pdf: FPdf,
) -> ScoresheetPhotoBatch
where
    FPdf: FnMut(&[u8], usize) -> Result<RenderedPdf, CoachError>,
{
    let items = dropped.grants.into_iter().map(BatchItem::Ready);
    process_file_batch_with(
        authority,
        items,
        rules,
        dropped.skipped,
        dropped.failed,
        |_authority, grant| Ok(grant),
        render_pdf,
    )
}

/// Handles native window `DragDrop` events next to `native_databases::handle_drop`.
/// Grants up to 4 photo or PDF paths at drop time, stores only the grants in the main
/// window's slot, and emits `ScoresheetPhotosDropped` to it, also for a drop on the second window.
pub(crate) fn handle_drop<R: tauri::Runtime>(
    window: &tauri::Window<R>,
    event: &tauri::DragDropEvent,
) -> tauri::Result<()> {
    handle_drop_with(window, event, || window.scale_factor())
}

fn handle_drop_with<R: tauri::Runtime>(
    window: &tauri::Window<R>,
    event: &tauri::DragDropEvent,
    scale_factor: impl Fn() -> tauri::Result<f64>,
) -> tauri::Result<()> {
    let tauri::DragDropEvent::Drop { paths, position } = event else {
        return Ok(());
    };
    let Some(over) = DropWindow::of(window.label()) else {
        return Ok(());
    };
    let Some(state) = window.app_handle().try_state::<crate::AppState>() else {
        return Ok(());
    };
    let Ok(coach_state) = coach(&state) else {
        return Ok(());
    };
    let Some(drop_id) = stage_dropped_paths(
        &coach_state.dropped_photos,
        &state.pgn_path_authority,
        MAIN_WINDOW_LABEL,
        paths,
    ) else {
        return Ok(());
    };
    ScoresheetPhotosDropped {
        drop: drop_id,
        position: drag_css_position(over, position, scale_factor()),
    }
    .emit_to(window, MAIN_WINDOW_LABEL)
}

/// Whether a chat's question takes this file as a picture.
pub(crate) fn is_picture_file_path(path: &Path) -> bool {
    has_extension_in(path, &PICTURE_EXTENSIONS)
}

fn stage_dropped_paths(
    slots: &DroppedPhotoSlots,
    authority: &SharedPathAuthority,
    window_label: &str,
    paths: &[PathBuf],
) -> Option<String> {
    let scoresheet_paths: Vec<&PathBuf> = paths
        .iter()
        .filter(|path| is_scoresheet_file_path(path))
        .collect();
    if scoresheet_paths.is_empty() {
        return None;
    }
    // A question's pictures are images only: the drop's PDFs are left out of that list and counted.
    let (picture_paths, pdfs): (Vec<&PathBuf>, Vec<&PathBuf>) = scoresheet_paths
        .iter()
        .copied()
        .partition(|path| is_picture_file_path(path));
    let grant = |path: &PathBuf| grant_image_path(authority, path);
    let scoresheet = dropped_grants(grant_capped(scoresheet_paths, MAX_SCORESHEET_PHOTOS, grant));
    let mut pictures = dropped_grants(grant_capped(picture_paths, MAX_CHAT_PICTURES, grant));
    pictures.skipped = pictures.skipped.saturating_add(saturating_u32(pdfs.len()));
    let id = Uuid::new_v4().to_string();
    slots.put(
        window_label,
        DroppedPhotoSlot {
            id: id.clone(),
            scoresheet,
            pictures,
        },
    );
    Some(id)
}

fn dropped_grants(capped: CappedGrants<PathRef>) -> DroppedGrants {
    DroppedGrants {
        grants: capped.granted,
        skipped: capped.skipped,
        failed: capped.failed,
    }
}

pub(crate) fn clear_window_dropped_photos(state: &crate::AppState, window: &str) {
    if let Some(coach) = state.coach.get() {
        coach.dropped_photos.clear_window(window);
    }
}

/// Opens the native multi-file picker for photos and PDFs and processes up to 4 selected files
/// into at most 4 scoresheet images.
pub(crate) async fn pick_photos(
    app: tauri::AppHandle,
    state: &crate::AppState,
) -> Result<ScoresheetPhotoBatch, CoachError> {
    pick_photos_with(
        state,
        move || pick_files(&app, "Images and PDF", &PICKER_EXTENSIONS),
        SCORESHEET_BATCH,
    )
    .await
}

/// Opens the native multi-file picker for images and processes up to [`MAX_CHAT_PICTURES`] of
/// the chosen files into the pictures of a question; the rest are counted as skipped.
pub(crate) async fn pick_chat_pictures(
    app: tauri::AppHandle,
    state: &crate::AppState,
) -> Result<ScoresheetPhotoBatch, CoachError> {
    pick_photos_with(
        state,
        move || pick_files(&app, "Images", &PICTURE_PICKER_EXTENSIONS),
        CHAT_BATCH,
    )
    .await
}

fn pick_files(
    app: &tauri::AppHandle,
    filter: &str,
    extensions: &[&str],
) -> Option<Vec<Result<PathBuf, impl Send + 'static>>> {
    app.dialog()
        .file()
        .add_filter(filter, extensions)
        .blocking_pick_files()
        .map(|paths| {
            paths
                .into_iter()
                .map(tauri_plugin_dialog::FilePath::into_path)
                .collect()
        })
}

async fn pick_photos_with<F, E>(
    state: &crate::AppState,
    pick: F,
    rules: BatchRules,
) -> Result<ScoresheetPhotoBatch, CoachError>
where
    F: FnOnce() -> Option<Vec<Result<PathBuf, E>>> + Send + 'static,
    E: Send + 'static,
{
    let _ = coach(state)?;
    // Picker runs on spawn_blocking outside BLOCKING_GATEWAY so an open dialog never holds a permit.
    let picked = tokio::task::spawn_blocking(pick).await.map_err(|error| {
        log::error!("scoresheet photo picker task failed: {error}");
        CoachError::PhotoUnreadable
    })?;

    let Some(selections) = picked else {
        return Err(CoachError::Cancelled);
    };
    if selections.is_empty() {
        return Err(CoachError::Cancelled);
    }

    let authority = state.pgn_path_authority.clone();
    BLOCKING_GATEWAY
        .spawn(move || Ok(process_picked_selections(&authority, selections, rules)))
        .await
        .map_err(|_| CoachError::PhotoUnreadable)
}

/// Reads an image from the native system clipboard and processes it into a JPEG data URL.
pub(crate) async fn paste_photo(state: &crate::AppState) -> Result<ScoresheetPhoto, CoachError> {
    paste_with(state, MAX_LONG_EDGE, read_clipboard_photo).await
}

/// One picture from the system clipboard, at most [`MAX_PICTURE_LONG_EDGE`] on its long edge.
pub(crate) async fn paste_picture(state: &crate::AppState) -> Result<ScoresheetPhoto, CoachError> {
    paste_picture_with(state, read_clipboard_photo).await
}

async fn paste_picture_with<R>(
    state: &crate::AppState,
    read: R,
) -> Result<ScoresheetPhoto, CoachError>
where
    R: FnOnce(u32) -> Result<ScoresheetPhoto, CoachError> + Send + 'static,
{
    paste_with(state, MAX_PICTURE_LONG_EDGE, read).await
}

/// Runs the clipboard read `read` with `long_edge` off the UI thread.
async fn paste_with<R>(
    state: &crate::AppState,
    long_edge: u32,
    read: R,
) -> Result<ScoresheetPhoto, CoachError>
where
    R: FnOnce(u32) -> Result<ScoresheetPhoto, CoachError> + Send + 'static,
{
    let _ = coach(state)?;
    // Always off the UI thread (required on Linux so reading our own clipboard cannot deadlock)
    // and off Tokio worker threads through the blocking gateway.
    BLOCKING_GATEWAY
        .spawn(move || Ok(read(long_edge)))
        .await
        .map_err(|_| CoachError::ClipboardEmpty)?
}

/// Opens the native picker for exactly one image file and processes it into one picture of at
/// most [`MAX_PICTURE_LONG_EDGE`] on its long edge. A dismissed picker is `Cancelled`.
pub(crate) async fn pick_picture(
    app: tauri::AppHandle,
    state: &crate::AppState,
) -> Result<ScoresheetPhoto, CoachError> {
    pick_picture_with(state, move || {
        app.dialog()
            .file()
            .add_filter("Images", &PICTURE_PICKER_EXTENSIONS)
            .blocking_pick_file()
            .map(tauri_plugin_dialog::FilePath::into_path)
    })
    .await
}

async fn pick_picture_with<F, E>(
    state: &crate::AppState,
    pick: F,
) -> Result<ScoresheetPhoto, CoachError>
where
    F: FnOnce() -> Option<Result<PathBuf, E>> + Send + 'static,
    E: Send + 'static,
{
    let _ = coach(state)?;
    // Picker runs on spawn_blocking outside BLOCKING_GATEWAY so an open dialog never holds a permit.
    let picked = tokio::task::spawn_blocking(pick).await.map_err(|error| {
        log::error!("picture picker task failed: {error}");
        CoachError::PhotoUnreadable
    })?;
    let path = picked
        .ok_or(CoachError::Cancelled)?
        .map_err(|_| CoachError::PhotoUnreadable)?;
    let authority = state.pgn_path_authority.clone();
    BLOCKING_GATEWAY
        .spawn(move || Ok(read_picked_picture(&authority, &path)))
        .await
        .map_err(|_| CoachError::PhotoUnreadable)?
}

/// Reads the chosen file only through a single-use grant and the bounded no-follow read, and
/// decodes it as JPEG, PNG or WebP by its first bytes: a PDF never reaches the PDF helper.
fn read_picked_picture(
    authority: &SharedPathAuthority,
    path: &Path,
) -> Result<ScoresheetPhoto, CoachError> {
    let grant = grant_image_path(authority, path).map_err(|_| CoachError::PhotoUnreadable)?;
    let bytes = read_grant_bytes(authority, &grant)?;
    process_image_bytes_within(&bytes, MAX_PICTURE_LONG_EDGE)
}

/// The photo read's vocabulary for a failed clipboard read. A backend failure reads as "no image
/// on the clipboard", the way it always has; the cause is logged in `infra::clipboard`.
fn map_clipboard_error(error: ClipboardReadError) -> CoachError {
    match error {
        ClipboardReadError::Empty | ClipboardReadError::Unavailable => CoachError::ClipboardEmpty,
        ClipboardReadError::NotConvertible => CoachError::PhotoUnreadable,
    }
}

fn read_clipboard_photo(long_edge: u32) -> Result<ScoresheetPhoto, CoachError> {
    let image = crate::infra::clipboard::read_image().map_err(map_clipboard_error)?;
    process_rgba_image_within(image.width, image.height, &image.bytes, long_edge)
}

/// Consumes the calling window's pending dropped-photo grants if `drop` matches its slot.
pub(crate) async fn take_dropped_photos(
    drop: String,
    window_label: &str,
    state: &crate::AppState,
) -> Result<ScoresheetPhotoBatch, CoachError> {
    take_dropped(drop, window_label, state, |slot| {
        (slot.scoresheet, SCORESHEET_BATCH)
    })
    .await
}

/// Consumes the calling window's pending drop like [`take_dropped_photos`] and returns its
/// images as the pictures of a question (at most [`MAX_CHAT_PICTURES`], PDFs counted as skipped).
pub(crate) async fn take_dropped_chat_pictures(
    drop: String,
    window_label: &str,
    state: &crate::AppState,
) -> Result<ScoresheetPhotoBatch, CoachError> {
    take_dropped(drop, window_label, state, |slot| {
        (slot.pictures, CHAT_BATCH)
    })
    .await
}

/// Takes the whole slot of `drop` and processes the grant list `grants_of` selects from it.
async fn take_dropped(
    drop: String,
    window_label: &str,
    state: &crate::AppState,
    grants_of: fn(DroppedPhotoSlot) -> (DroppedGrants, BatchRules),
) -> Result<ScoresheetPhotoBatch, CoachError> {
    let coach_state = coach(state)?;
    let slot = coach_state
        .dropped_photos
        .take(window_label, &drop)
        .ok_or(CoachError::NotFound)?;
    let (dropped, rules) = grants_of(slot);
    let authority = state.pgn_path_authority.clone();
    BLOCKING_GATEWAY
        .spawn(move || Ok(process_dropped_grants(&authority, dropped, rules)))
        .await
        .map_err(|_| CoachError::PhotoUnreadable)
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::infra::path_authority::PathAuthority;
    use std::time::Duration;

    fn make_test_authority() -> (tempfile::TempDir, SharedPathAuthority) {
        let dir = tempfile::tempdir().expect("tempdir");
        let registry = dir.path().join("registry.json");
        let authority = SharedPathAuthority::installed(
            PathAuthority::open(registry, vec![]).expect("open path authority"),
        );
        (dir, authority)
    }

    pub(in crate::coach) fn make_rgb_jpeg(width: u32, height: u32, color: [u8; 3]) -> Vec<u8> {
        let img = RgbImage::from_pixel(width, height, Rgb(color));
        encode_jpeg(&img, 90).expect("encode test jpeg")
    }

    fn make_png(width: u32, height: u32, color: [u8; 4]) -> Vec<u8> {
        let img = RgbaImage::from_pixel(width, height, image::Rgba(color));
        let mut out = Vec::new();
        DynamicImage::ImageRgba8(img)
            .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
            .expect("encode test png");
        out
    }

    fn make_webp(width: u32, height: u32, color: [u8; 4]) -> Vec<u8> {
        let img = RgbaImage::from_pixel(width, height, image::Rgba(color));
        let mut out = Vec::new();
        DynamicImage::ImageRgba8(img)
            .write_to(&mut Cursor::new(&mut out), ImageFormat::WebP)
            .expect("encode test webp");
        out
    }

    /// Inserts an APP1 EXIF segment right after the JPEG SOI marker (0xFF 0xD8).
    fn inject_jpeg_app1(jpeg: &[u8], exif_payload: &[u8]) -> Vec<u8> {
        assert!(jpeg.starts_with(&[0xFF, 0xD8]));
        let seg_len = (exif_payload.len() + 2) as u16;
        let mut out = Vec::with_capacity(jpeg.len() + exif_payload.len() + 4);
        out.extend_from_slice(&jpeg[..2]);
        out.extend_from_slice(&[0xFF, 0xE1]);
        out.extend_from_slice(&seg_len.to_be_bytes());
        out.extend_from_slice(exif_payload);
        out.extend_from_slice(&jpeg[2..]);
        out
    }

    /// Builds a minimal big-endian EXIF APP1 payload with Orientation = `orientation` and an
    /// optional GPSInfo marker / ASCII tag so we can test both orientation application and
    /// metadata stripping.
    fn build_exif_with_orientation_and_gps(orientation: u16, include_gps_marker: bool) -> Vec<u8> {
        let mut payload = Vec::new();
        payload.extend_from_slice(b"Exif\0\0");
        // TIFF header (big-endian "MM", magic 42, offset to IFD0 = 8)
        payload.extend_from_slice(b"MM");
        payload.extend_from_slice(&42u16.to_be_bytes());
        payload.extend_from_slice(&8u32.to_be_bytes());

        let entry_count: u16 = if include_gps_marker { 2 } else { 1 };
        payload.extend_from_slice(&entry_count.to_be_bytes());

        // Tag 0x0112 (Orientation), type SHORT (3), count 1, value in first 2 bytes of value field
        payload.extend_from_slice(&0x0112u16.to_be_bytes());
        payload.extend_from_slice(&3u16.to_be_bytes());
        payload.extend_from_slice(&1u32.to_be_bytes());
        payload.extend_from_slice(&orientation.to_be_bytes());
        payload.extend_from_slice(&0u16.to_be_bytes());

        if include_gps_marker {
            // Tag 0x010E (ImageDescription), ASCII, offset after IFD0
            let gps_text = b"GPS-LOC-52.5200N-13.4050E\0";
            let data_offset = (8 + 2 + usize::from(entry_count) * 12 + 4) as u32;
            payload.extend_from_slice(&0x010Eu16.to_be_bytes());
            payload.extend_from_slice(&2u16.to_be_bytes());
            payload.extend_from_slice(&(gps_text.len() as u32).to_be_bytes());
            payload.extend_from_slice(&data_offset.to_be_bytes());
            // Next IFD offset = 0
            payload.extend_from_slice(&0u32.to_be_bytes());
            payload.extend_from_slice(gps_text);
        } else {
            // Next IFD offset = 0
            payload.extend_from_slice(&0u32.to_be_bytes());
        }
        payload
    }

    fn decode_data_url(photo: &ScoresheetPhoto) -> (Vec<u8>, RgbImage) {
        let b64 = photo
            .data_url
            .strip_prefix(JPEG_DATA_URL_PREFIX)
            .expect("jpeg data url prefix");
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .expect("valid base64");
        let img = image::load_from_memory_with_format(&bytes, ImageFormat::Jpeg)
            .expect("decodable jpeg")
            .into_rgb8();
        (bytes, img)
    }

    #[test]
    fn exif_orientation_6_is_applied_and_location_metadata_is_stripped() {
        // Create a 40x20 image whose left half is red and right half is blue.
        // Orientation 6 = Rotate 90 degrees CW, so 40x20 becomes 20x40 with top half red and bottom half blue.
        let mut raw = RgbImage::new(40, 20);
        for y in 0..20 {
            for x in 0..40 {
                let px = if x < 20 {
                    Rgb([220, 20, 20])
                } else {
                    Rgb([20, 20, 220])
                };
                raw.put_pixel(x, y, px);
            }
        }
        let base_jpeg = encode_jpeg(&raw, 95).expect("base jpeg");
        let exif = build_exif_with_orientation_and_gps(6, true);
        let with_exif = inject_jpeg_app1(&base_jpeg, &exif);
        assert!(with_exif
            .windows(b"GPS-LOC-52.5200N-13.4050E".len())
            .any(|w| w == b"GPS-LOC-52.5200N-13.4050E"));

        let photo = process_image_bytes(&with_exif).expect("process exif jpeg");
        let (out_bytes, decoded) = decode_data_url(&photo);

        // Upright dimensions after 90 CW rotation: 20x40.
        assert_eq!(decoded.dimensions(), (20, 40));
        let top = decoded.get_pixel(10, 5).0;
        let bottom = decoded.get_pixel(10, 35).0;
        assert!(
            top[0] > 150 && top[2] < 80,
            "top should be red, got {top:?}"
        );
        assert!(
            bottom[2] > 150 && bottom[0] < 80,
            "bottom should be blue, got {bottom:?}"
        );

        // No EXIF APP1 or GPS string survives re-encoding.
        assert!(!out_bytes
            .windows(b"GPS-LOC-52.5200N-13.4050E".len())
            .any(|w| w == b"GPS-LOC-52.5200N-13.4050E"));
        assert!(!out_bytes.windows(6).any(|w| w == b"Exif\0\0"));
    }

    #[test]
    fn accepts_png_and_webp_and_scales_down_only() {
        let png = make_png(3000, 1500, [10, 120, 200, 255]);
        let photo = process_image_bytes(&png).expect("png");
        let (_, img) = decode_data_url(&photo);
        assert_eq!(img.dimensions(), (2048, 1024));

        let small_webp = make_webp(320, 240, [40, 180, 60, 255]);
        let photo = process_image_bytes(&small_webp).expect("webp");
        let (_, img) = decode_data_url(&photo);
        assert_eq!(img.dimensions(), (320, 240));
    }

    #[test]
    fn rejects_truncated_non_image_and_oversized_inputs() {
        let valid = make_rgb_jpeg(64, 64, [100, 150, 200]);
        // Truncated right after header.
        let truncated = &valid[..16];
        assert_eq!(
            process_image_bytes(truncated),
            Err(CoachError::PhotoUnreadable)
        );

        // Non-image text bytes.
        assert_eq!(
            process_image_bytes(b"this is definitely not a jpeg"),
            Err(CoachError::PhotoUnreadable)
        );

        // Oversized input (> 32 MiB).
        let mut oversized = vec![0u8; MAX_INPUT_FILE_BYTES + 1];
        oversized[..3].copy_from_slice(&[0xFF, 0xD8, 0xFF]);
        assert_eq!(
            process_image_bytes(&oversized),
            Err(CoachError::PhotoUnreadable)
        );
    }

    #[test]
    fn quality_fallback_and_output_cap_are_enforced() {
        let mut noisy = RgbImage::new(64, 64);
        for (i, px) in noisy.pixels_mut().enumerate() {
            *px = Rgb([
                ((i * 37) % 256) as u8,
                ((i * 73) % 256) as u8,
                ((i * 113) % 256) as u8,
            ]);
        }
        let q85_len = encode_jpeg(&noisy, JPEG_QUALITY_PRIMARY).unwrap().len();
        let q70_len = encode_jpeg(&noisy, JPEG_QUALITY_FALLBACK).unwrap().len();
        assert!(q70_len < q85_len, "q70 ({q70_len}) < q85 ({q85_len})");

        // Cap between q70 and q85 succeeds via fallback.
        let photo = encode_processed_image(
            DynamicImage::ImageRgb8(noisy.clone()),
            MAX_LONG_EDGE,
            q70_len,
        )
        .expect("q70 fallback succeeds");
        let (bytes, _) = decode_data_url(&photo);
        assert!(bytes.len() <= q70_len);

        // Cap below q70 fails with PhotoUnreadable.
        assert_eq!(
            encode_processed_image(DynamicImage::ImageRgb8(noisy), MAX_LONG_EDGE, q70_len - 1),
            Err(CoachError::PhotoUnreadable)
        );
    }

    #[test]
    fn the_long_edge_is_given_by_the_caller_on_the_file_and_the_clipboard_path() {
        let (width, height) = (3_000u32, 1_500u32);
        let jpeg = make_rgb_jpeg(width, height, [40, 120, 200]);
        let rgba = vec![90u8; (width * height * 4) as usize];
        let long_edge = |photo: &ScoresheetPhoto| {
            let (_, image) = decode_data_url(photo);
            image.width().max(image.height())
        };

        // A picture for the model outside a scoresheet comes out at 1,024 px from both paths.
        let file = process_image_bytes_within(&jpeg, MAX_PICTURE_LONG_EDGE).expect("file picture");
        assert_eq!(long_edge(&file), MAX_PICTURE_LONG_EDGE);
        let clipboard = process_rgba_image_within(
            width as usize,
            height as usize,
            &rgba,
            MAX_PICTURE_LONG_EDGE,
        )
        .expect("clipboard picture");
        assert_eq!(long_edge(&clipboard), MAX_PICTURE_LONG_EDGE);
        assert_eq!(decode_data_url(&clipboard).1.dimensions(), (1_024, 512));

        // The caller's byte bound holds: the same picture passes a large one and not a tiny one.
        let bounded = |max_bytes| process_image_bytes_bounded(&jpeg, MAX_LONG_EDGE, max_bytes);
        let bytes = decode_data_url(&bounded(MAX_OUTPUT_JPEG_BYTES).unwrap())
            .0
            .len();
        assert!(bounded(bytes).is_ok());
        assert!(bounded(64).is_err());

        // The scoresheet paths stay at 2,048 px: a literal, so the bound cannot move with the
        // constant unnoticed.
        assert_eq!(long_edge(&process_image_bytes(&jpeg).unwrap()), 2_048);
        assert_eq!(
            long_edge(&process_rgba_image(width as usize, height as usize, &rgba).unwrap()),
            2_048
        );

        // A small picture is never scaled up.
        let small =
            process_image_bytes_within(&make_rgb_jpeg(300, 200, [1, 2, 3]), MAX_PICTURE_LONG_EDGE)
                .unwrap();
        assert_eq!(decode_data_url(&small).1.dimensions(), (300, 200));
    }

    #[test]
    fn rgba_clipboard_processing_validates_bounds() {
        let rgba = vec![200u8; 30 * 10 * 4];
        let photo = process_rgba_image(30, 10, &rgba).expect("valid rgba");
        let (_, img) = decode_data_url(&photo);
        assert_eq!(img.dimensions(), (30, 10));

        assert_eq!(
            process_rgba_image(0, 10, &[]),
            Err(CoachError::PhotoUnreadable)
        );
        assert_eq!(
            process_rgba_image(30, 10, &[0u8; 10]),
            Err(CoachError::PhotoUnreadable)
        );
        assert_eq!(
            process_rgba_image((MAX_DECODE_DIMENSION + 1) as usize, 1, &[]),
            Err(CoachError::PhotoUnreadable)
        );
    }

    #[test]
    fn picked_batch_counts_skipped_and_failed_files_and_rejects_oversized_and_non_image() {
        let (dir, authority) = make_test_authority();
        let good_bytes = make_rgb_jpeg(24, 24, [10, 20, 30]);

        let p1 = dir.path().join("page1.jpg");
        let p2 = dir.path().join("fake.jpg");
        let p3 = dir.path().join("page2.png");
        let p4 = dir.path().join("truncated.jpg");
        let p5 = dir.path().join("extra1.jpg");
        let p6 = dir.path().join("extra2.JPG");

        std::fs::write(&p1, &good_bytes).unwrap();
        std::fs::write(&p2, b"plain text pretending to be jpeg").unwrap();
        std::fs::write(&p3, make_png(16, 16, [50, 60, 70, 255])).unwrap();
        std::fs::write(&p4, &good_bytes[..12]).unwrap();
        std::fs::write(&p5, &good_bytes).unwrap();
        std::fs::write(&p6, &good_bytes).unwrap();

        let batch = process_picked_selections::<()>(
            &authority,
            vec![Ok(p1), Ok(p2), Ok(p3), Ok(p4), Ok(p5), Ok(p6)],
            SCORESHEET_BATCH,
        );
        assert_eq!(batch.photos.len(), 2);
        assert_eq!(batch.failed, 2);
        assert_eq!(batch.skipped, 2);

        // Oversized file on disk (> 32 MiB) is refused by the bounded reader and counted as failed.
        let huge = dir.path().join("huge.jpg");
        {
            let file = std::fs::File::create(&huge).unwrap();
            file.set_len((MAX_INPUT_FILE_BYTES + 1) as u64).unwrap();
        }
        let batch = process_picked_selections::<()>(&authority, vec![Ok(huge)], SCORESHEET_BATCH);
        assert!(batch.photos.is_empty());
        assert_eq!(batch.failed, 1);
        assert_eq!(batch.skipped, 0);
    }

    #[test]
    fn picked_selection_cap_applies_to_first_four_selections_including_conversion_failures() {
        let (dir, authority) = make_test_authority();
        let good_bytes = make_rgb_jpeg(24, 24, [15, 25, 35]);
        let p1 = dir.path().join("p1.jpg");
        let p3 = dir.path().join("p3.jpg");
        let p4 = dir.path().join("p4.jpg");
        let p5 = dir.path().join("p5.jpg");
        for p in [&p1, &p3, &p4, &p5] {
            std::fs::write(p, &good_bytes).unwrap();
        }

        // 6 selections: #2 fails into_path() inside the first 4; #5 and #6 (including a failure)
        // are beyond the 4-selection cap and counted only as skipped.
        let batch = process_picked_selections(
            &authority,
            vec![
                Ok(p1),
                Err("invalid uri 2"),
                Ok(p3),
                Ok(p4),
                Ok(p5),
                Err("invalid uri 6"),
            ],
            SCORESHEET_BATCH,
        );
        assert_eq!(batch.photos.len(), 3);
        assert_eq!(batch.failed, 1);
        assert_eq!(batch.skipped, 2);
    }

    #[cfg(unix)]
    #[test]
    fn symlink_is_refused_by_verified_reader() {
        let (dir, authority) = make_test_authority();
        let real = dir.path().join("real.jpg");
        std::fs::write(&real, make_rgb_jpeg(20, 20, [90, 90, 90])).unwrap();
        let link = dir.path().join("link.jpg");
        std::os::unix::fs::symlink(&real, &link).unwrap();

        let batch = process_picked_selections::<()>(&authority, vec![Ok(link)], SCORESHEET_BATCH);
        assert!(batch.photos.is_empty());
        assert_eq!(batch.failed, 1);
        assert_eq!(batch.skipped, 0);
    }

    #[test]
    fn drop_slot_lifecycle_replace_take_wrong_id_other_window_reload_destroy_and_expiry() {
        let (dir, authority) = make_test_authority();
        let img1 = dir.path().join("IMG_0001.JPG");
        let img2 = dir.path().join("IMG_0002.WebP");
        let note = dir.path().join("notes.txt");
        std::fs::write(&img1, make_rgb_jpeg(32, 32, [120, 40, 40])).unwrap();
        std::fs::write(&img2, make_webp(24, 24, [40, 120, 40, 255])).unwrap();
        std::fs::write(&note, b"ignored").unwrap();

        let slots = DroppedPhotoSlots::default();

        // Non-image drop stages nothing.
        assert!(
            stage_dropped_paths(&slots, &authority, "main", std::slice::from_ref(&note)).is_none()
        );

        // First drop on "main", then replaced by second drop.
        let id1 = stage_dropped_paths(&slots, &authority, "main", std::slice::from_ref(&img1))
            .expect("first drop id");
        let id2 = stage_dropped_paths(
            &slots,
            &authority,
            "main",
            &[img1.clone(), img2.clone(), note],
        )
        .expect("second drop id");
        assert_ne!(id1, id2);

        // Old id and wrong id are rejected without clearing the current slot.
        assert!(slots.take("main", &id1).is_none());
        assert!(slots.take("main", "not-a-valid-id").is_none());
        // Another window cannot take "main"'s drop.
        assert!(slots.take("secondary", &id2).is_none());

        // Right window + right id consumes the slot and processes the batch.
        let slot = slots.take("main", &id2).expect("take id2");
        let batch = process_dropped_grants(&authority, slot.scoresheet, SCORESHEET_BATCH);
        assert_eq!(batch.photos.len(), 2);
        assert_eq!(batch.skipped, 0);
        assert_eq!(batch.failed, 0);
        // Second take with same id fails.
        assert!(slots.take("main", &id2).is_none());

        // Reload / window destroy clears the window's slot only.
        let id_main = stage_dropped_paths(&slots, &authority, "main", std::slice::from_ref(&img1))
            .expect("main drop");
        let id_other =
            stage_dropped_paths(&slots, &authority, "other", std::slice::from_ref(&img2))
                .expect("other drop");
        slots.clear_window("main");
        assert!(slots.take("main", &id_main).is_none());
        assert!(slots.take("other", &id_other).is_some());

        // Expired grant fails its file cleanly rather than returning bytes.
        let expired_grant = authority
            .with_mut(|auth| {
                auth.grant_dialog(
                    &img1,
                    "IMG_0001.JPG",
                    PathClass::SingleDialogGrant,
                    PathOperation::ImageRead,
                    Duration::ZERO,
                    1,
                )
            })
            .unwrap()
            .unwrap();
        std::thread::sleep(Duration::from_millis(2));
        slots.put(
            "main",
            DroppedPhotoSlot {
                id: "expired-id".into(),
                scoresheet: DroppedGrants {
                    grants: vec![expired_grant],
                    skipped: 0,
                    failed: 0,
                },
                pictures: DroppedGrants {
                    grants: Vec::new(),
                    skipped: 0,
                    failed: 0,
                },
            },
        );
        let slot = slots.take("main", "expired-id").expect("take expired");
        let batch = process_dropped_grants(&authority, slot.scoresheet, SCORESHEET_BATCH);
        assert!(batch.photos.is_empty());
        assert_eq!(batch.failed, 1);
    }

    #[test]
    fn scoresheet_extension_filter_is_ascii_case_insensitive_and_picker_has_both_cases() {
        for ext in SCORESHEET_EXTENSIONS {
            assert!(is_scoresheet_file_path(Path::new(&format!("a.{ext}"))));
            assert!(is_scoresheet_file_path(Path::new(&format!(
                "a.{}",
                ext.to_ascii_uppercase()
            ))));
            assert!(PICKER_EXTENSIONS.contains(&ext));
            assert!(PICKER_EXTENSIONS.contains(&ext.to_ascii_uppercase().as_str()));
        }
        assert!(is_scoresheet_file_path(Path::new("scan.pdf")));
        assert!(is_scoresheet_file_path(Path::new("SCAN.PDF")));
        assert!(!is_scoresheet_file_path(Path::new("a.gif")));
        assert!(!is_scoresheet_file_path(Path::new("a.cbh")));
        assert!(!is_scoresheet_file_path(Path::new("noext")));
    }

    fn render_pdf_in_process_for_test(
        pdf_bytes: &[u8],
        max_pages: usize,
    ) -> Result<RenderedPdf, CoachError> {
        let rendered = crate::coach::scoresheet_pdf::render_pdf_pages(pdf_bytes, max_pages)
            .map_err(|_| CoachError::PhotoUnreadable)?;
        let mut photos = Vec::with_capacity(rendered.pages.len());
        for page in &rendered.pages {
            photos.push(process_image_bytes(page)?);
        }
        Ok(RenderedPdf {
            total_pages: rendered.total_pages,
            photos,
        })
    }

    #[test]
    fn batch_caps_images_at_four_and_counts_unrendered_pdf_pages_and_unreached_files_as_skipped() {
        use crate::coach::scoresheet_pdf::test_pdf::make_jpeg_pages_pdf;

        let (dir, authority) = make_test_authority();
        let img = dir.path().join("photo.jpg");
        let pdf4 = dir.path().join("four_pages.pdf");
        let extra = dir.path().join("extra.jpg");
        std::fs::write(&img, make_rgb_jpeg(24, 24, [10, 20, 30])).unwrap();
        std::fs::write(&pdf4, make_jpeg_pages_pdf(4, 595.0, 842.0)).unwrap();
        std::fs::write(&extra, make_rgb_jpeg(24, 24, [40, 50, 60])).unwrap();

        // Image + 4-page PDF -> 4 images total, 1 unrendered page skipped.
        let batch = process_picked_selections_with::<(), _>(
            &authority,
            vec![Ok(img.clone()), Ok(pdf4.clone())],
            SCORESHEET_BATCH,
            render_pdf_in_process_for_test,
        );
        assert_eq!(batch.photos.len(), 4);
        assert_eq!(batch.skipped, 1);
        assert_eq!(batch.failed, 0);

        // 4-page PDF + extra image -> 4 images total, extra file not reached -> skipped 1.
        let batch = process_picked_selections_with::<(), _>(
            &authority,
            vec![Ok(pdf4), Ok(extra)],
            SCORESHEET_BATCH,
            render_pdf_in_process_for_test,
        );
        assert_eq!(batch.photos.len(), 4);
        assert_eq!(batch.skipped, 1);
        assert_eq!(batch.failed, 0);
    }

    #[test]
    fn batch_enforces_both_four_file_and_four_image_caps_with_failing_pdf() {
        let (dir, authority) = make_test_authority();
        let bad_pdf = dir.path().join("bad.pdf");
        let a = dir.path().join("a.jpg");
        let b = dir.path().join("b.jpg");
        let c = dir.path().join("c.jpg");
        let d = dir.path().join("d.jpg");
        std::fs::write(&bad_pdf, b"%PDF-1.4\ntruncated").unwrap();
        let jpg = make_rgb_jpeg(24, 24, [20, 60, 100]);
        for p in [&a, &b, &c, &d] {
            std::fs::write(p, &jpg).unwrap();
        }

        // Plan O2 example: [bad.pdf, a.jpg, b.jpg, c.jpg, d.jpg] -> 3 images, failed 1, skipped 1.
        let batch = process_picked_selections_with::<(), _>(
            &authority,
            vec![Ok(bad_pdf), Ok(a), Ok(b), Ok(c), Ok(d)],
            SCORESHEET_BATCH,
            render_pdf_in_process_for_test,
        );
        assert_eq!(batch.photos.len(), 3);
        assert_eq!(batch.failed, 1);
        assert_eq!(batch.skipped, 1);
    }

    #[test]
    fn batch_pdf_failure_is_all_or_nothing_and_leaves_budget_free_for_later_files() {
        use crate::coach::scoresheet_pdf::test_pdf::make_second_page_corrupt_image_pdf;

        let (dir, authority) = make_test_authority();
        let bad_two_page = dir.path().join("partial_bad.pdf");
        let good_jpg = dir.path().join("good.jpg");
        std::fs::write(&bad_two_page, make_second_page_corrupt_image_pdf()).unwrap();
        std::fs::write(&good_jpg, make_rgb_jpeg(24, 24, [80, 140, 200])).unwrap();

        let batch = process_picked_selections_with::<(), _>(
            &authority,
            vec![Ok(bad_two_page), Ok(good_jpg)],
            SCORESHEET_BATCH,
            render_pdf_in_process_for_test,
        );
        assert_eq!(batch.photos.len(), 1);
        assert_eq!(batch.failed, 1);
        assert_eq!(batch.skipped, 0);
    }

    #[test]
    fn batch_routes_by_magic_bytes_not_extension_and_stages_uppercase_pdf_on_drop() {
        use crate::coach::scoresheet_pdf::test_pdf::make_jpeg_pages_pdf;

        let (dir, authority) = make_test_authority();
        let pdf_as_jpg = dir.path().join("disguised_pdf.jpg");
        let jpg_as_pdf = dir.path().join("DISGUISED_JPG.PDF");
        std::fs::write(&pdf_as_jpg, make_jpeg_pages_pdf(2, 595.0, 842.0)).unwrap();
        std::fs::write(&jpg_as_pdf, make_rgb_jpeg(32, 32, [90, 40, 180])).unwrap();

        let slots = DroppedPhotoSlots::default();
        let drop_id = stage_dropped_paths(
            &slots,
            &authority,
            "main",
            &[pdf_as_jpg.clone(), jpg_as_pdf.clone()],
        )
        .expect("uppercase .PDF and .jpg both stage");
        let slot = slots.take("main", &drop_id).expect("staged slot");
        assert_eq!(slot.scoresheet.grants.len(), 2);
        assert_eq!(slot.scoresheet.skipped, 0);
        assert_eq!(slot.scoresheet.failed, 0);

        let batch = process_dropped_grants_with(
            &authority,
            slot.scoresheet,
            SCORESHEET_BATCH,
            render_pdf_in_process_for_test,
        );
        // 2 pages from the PDF behind .jpg + 1 image from the JPEG behind .PDF = 3 images.
        assert_eq!(batch.photos.len(), 3);
        assert_eq!(batch.skipped, 0);
        assert_eq!(batch.failed, 0);
    }

    #[test]
    fn batch_isolates_crashing_pdf_helper_child_and_still_processes_sibling_file() {
        use crate::coach::scoresheet_pdf::{
            render_pdf_in_test_helper, test_pdf::make_jpeg_pages_pdf,
        };

        let (dir, authority) = make_test_authority();
        let pdf = dir.path().join("crash.pdf");
        let sibling = dir.path().join("sibling.jpg");
        std::fs::write(&pdf, make_jpeg_pages_pdf(1, 595.0, 842.0)).unwrap();
        std::fs::write(&sibling, make_rgb_jpeg(24, 24, [15, 95, 175])).unwrap();

        let batch = process_picked_selections_with::<(), _>(
            &authority,
            vec![Ok(pdf), Ok(sibling)],
            SCORESHEET_BATCH,
            |bytes, max_pages| render_pdf_in_test_helper(bytes, max_pages, "abort"),
        );
        assert_eq!(batch.photos.len(), 1);
        assert_eq!(batch.failed, 1);
        assert_eq!(batch.skipped, 0);
    }

    #[test]
    fn stage_dropped_paths_caps_at_four_and_counts_skipped() {
        let (dir, authority) = make_test_authority();
        let bytes = make_rgb_jpeg(20, 20, [80, 90, 100]);
        let mut paths = Vec::new();
        for i in 1..=6 {
            let p = dir.path().join(format!("sheet{i}.jpg"));
            std::fs::write(&p, &bytes).unwrap();
            paths.push(p);
        }
        let note = dir.path().join("readme.txt");
        std::fs::write(&note, b"not an image").unwrap();
        paths.push(note);

        let slots = DroppedPhotoSlots::default();
        let drop_id = stage_dropped_paths(&slots, &authority, "main", &paths).expect("drop id");
        let slot = slots.take("main", &drop_id).expect("staged slot");
        assert_eq!(slot.scoresheet.grants.len(), 4);
        assert_eq!(slot.scoresheet.skipped, 2);
        assert_eq!(slot.scoresheet.failed, 0);

        let batch = process_dropped_grants(&authority, slot.scoresheet, SCORESHEET_BATCH);
        assert_eq!(batch.photos.len(), 4);
        assert_eq!(batch.skipped, 2);
        assert_eq!(batch.failed, 0);
    }

    #[test]
    fn clipboard_error_mapping_covers_empty_unreadable_and_backend_errors() {
        assert_eq!(
            map_clipboard_error(ClipboardReadError::Empty),
            CoachError::ClipboardEmpty
        );
        assert_eq!(
            map_clipboard_error(ClipboardReadError::NotConvertible),
            CoachError::PhotoUnreadable
        );
        assert_eq!(
            map_clipboard_error(ClipboardReadError::Unavailable),
            CoachError::ClipboardEmpty
        );
    }

    #[test]
    fn handle_drop_emits_typed_event_with_slot_id_and_coexists_with_chessbase(
    ) -> Result<(), Box<dyn std::error::Error>> {
        use crate::{
            coach::Coach,
            credentials::{CoachCredentials, MemoryCredentialStore},
            native_databases::{handle_drop as handle_chessbase_drop, NativeDatabaseSelected},
            pgn_drop::{handle_drop as handle_pgn_drop, PgnFileDrag},
        };
        use std::sync::Arc;
        use tauri::Listener;

        let (dir, authority) = make_test_authority();
        let img = dir.path().join("page1.JPG");
        std::fs::write(&img, make_rgb_jpeg(24, 24, [10, 80, 160]))?;
        let pgn = dir.path().join("games.pgn");
        std::fs::write(&pgn, "*")?;

        let (credentials, _cred_dir) =
            CoachCredentials::for_test(Arc::new(MemoryCredentialStore::default()));
        let coach_state = Coach::new(true, Arc::new(credentials)).expect("coach");

        let app = tauri::test::mock_app();
        tauri_specta::Builder::<tauri::test::MockRuntime>::new()
            .events(tauri_specta::collect_events!(
                NativeDatabaseSelected,
                ScoresheetPhotosDropped,
                PgnFileDrag
            ))
            .mount_events(&app);
        let state = crate::AppState {
            pgn_path_authority: authority,
            ..Default::default()
        };
        assert!(state.coach.set(coach_state).is_ok());
        app.manage(state);

        let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build()?;
        let window = webview.as_ref().window();

        let photo_drops: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let (cb_sender, cb_drops) = std::sync::mpsc::channel();
        let p_obs = photo_drops.clone();
        let photo_listener = ScoresheetPhotosDropped::listen(&window, move |event| {
            if let Ok(mut list) = p_obs.lock() {
                list.push(event.payload.drop);
            }
        });
        // The ChessBase handler grants off the event loop, so its event arrives later.
        let cb_listener = NativeDatabaseSelected::listen(&window, move |event| {
            let _ = cb_sender.send(event.payload);
        });
        let (pgn_sender, pgn_events) = std::sync::mpsc::channel();
        let pgn_listener = PgnFileDrag::listen(&window, move |event| {
            let _ = pgn_sender.send(event.payload);
        });

        let drop_event = |paths| tauri::DragDropEvent::Drop {
            paths,
            position: tauri::PhysicalPosition::new(0.0, 0.0),
        };

        // 1. Image drop emits ScoresheetPhotosDropped with the staged slot's id.
        handle_drop(&window, &drop_event(vec![img.clone()]))?;
        handle_chessbase_drop(&window, &drop_event(vec![img.clone()]))?;
        let emitted = photo_drops.lock().unwrap().clone();
        assert_eq!(emitted.len(), 1);
        let app_state = app.state::<crate::AppState>();
        let slot = app_state
            .coach
            .get()
            .unwrap()
            .dropped_photos
            .take("main", &emitted[0]);
        assert!(slot.is_some(), "emitted drop id must match the staged slot");

        // 2. Mixed ChessBase + image + PGN drop triggers every consumer independently.
        let mixed = drop_event(vec![dir.path().join("games.CBH"), img.clone(), pgn]);
        handle_chessbase_drop(&window, &mixed)?;
        handle_drop(&window, &mixed)?;
        handle_pgn_drop(&window, &mixed)?;
        assert_eq!(photo_drops.lock().unwrap().len(), 2);
        // The ChessBase file does not exist, so its grant fails; an image alone sent nothing.
        assert!(matches!(
            cb_drops.recv_timeout(std::time::Duration::from_secs(10))?,
            NativeDatabaseSelected::Failed
        ));
        assert!(cb_drops.try_recv().is_err());
        let dropping = pgn_events.recv_timeout(std::time::Duration::from_secs(10))?;
        let PgnFileDrag::Dropping { drop: id, .. } = dropping else {
            panic!("expected a PGN dropping event, got {dropping:?}");
        };
        match pgn_events.recv_timeout(std::time::Duration::from_secs(10))? {
            PgnFileDrag::Drop {
                drop,
                files,
                skipped,
                failed,
                ..
            } => {
                assert_eq!(drop, id);
                assert_eq!((files.len(), skipped, failed), (1, 0, 0));
                assert_eq!(files[0].display_name, "games.pgn");
            }
            other => panic!("expected a PGN drop event, got {other:?}"),
        }

        // 3. Non-image drop and non-Drop events emit nothing.
        handle_drop(&window, &drop_event(vec![dir.path().join("notes.txt")]))?;
        handle_drop(&window, &tauri::DragDropEvent::Leave)?;
        handle_drop(
            &window,
            &tauri::DragDropEvent::Enter {
                paths: vec![img],
                position: tauri::PhysicalPosition::new(0.0, 0.0),
            },
        )?;
        assert_eq!(photo_drops.lock().unwrap().len(), 2);

        window.unlisten(photo_listener);
        window.unlisten(cb_listener);
        window.unlisten(pgn_listener);
        Ok(())
    }

    #[tokio::test]
    async fn intake_commands_refuse_when_coach_is_unavailable() {
        use crate::{
            coach::Coach,
            credentials::{CoachCredentials, MemoryCredentialStore},
        };
        use std::sync::Arc;

        for enabled in [None, Some(false)] {
            let state = crate::AppState::default();
            let _cred_dir = enabled.map(|flag| {
                let (credentials, dir) =
                    CoachCredentials::for_test(Arc::new(MemoryCredentialStore::default()));
                let coach_state = Coach::new(flag, Arc::new(credentials)).expect("coach");
                assert!(state.coach.set(coach_state).is_ok());
                dir
            });

            assert_eq!(
                pick_photos_with(
                    &state,
                    || -> Option<Vec<Result<PathBuf, ()>>> {
                        panic!("picker must not run when coach is unavailable")
                    },
                    SCORESHEET_BATCH
                )
                .await,
                Err(CoachError::Unavailable)
            );
            assert_eq!(paste_photo(&state).await, Err(CoachError::Unavailable));
            assert_eq!(
                take_dropped_photos("any-drop-id".into(), "main", &state).await,
                Err(CoachError::Unavailable)
            );
        }
    }

    #[test]
    fn handle_drop_stages_nothing_and_emits_nothing_when_coach_is_unavailable(
    ) -> Result<(), Box<dyn std::error::Error>> {
        use crate::{
            coach::Coach,
            credentials::{CoachCredentials, MemoryCredentialStore},
        };
        use std::sync::Arc;
        use tauri::Listener;

        let (dir, _unused) = make_test_authority();
        let img = dir.path().join("page1.jpg");
        std::fs::write(&img, make_rgb_jpeg(24, 24, [10, 80, 160]))?;

        for enabled in [None, Some(false)] {
            let (_auth_dir, authority) = make_test_authority();
            let app = tauri::test::mock_app();
            tauri_specta::Builder::<tauri::test::MockRuntime>::new()
                .events(tauri_specta::collect_events!(ScoresheetPhotosDropped))
                .mount_events(&app);
            let state = crate::AppState {
                pgn_path_authority: authority,
                ..Default::default()
            };
            let _cred_dir = enabled.map(|flag| {
                let (credentials, cred_dir) =
                    CoachCredentials::for_test(Arc::new(MemoryCredentialStore::default()));
                let coach_state = Coach::new(flag, Arc::new(credentials)).expect("coach");
                assert!(state.coach.set(coach_state).is_ok());
                cred_dir
            });
            app.manage(state);

            let webview =
                tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build()?;
            let window = webview.as_ref().window();
            let photo_drops: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
            let p_obs = photo_drops.clone();
            let listener = ScoresheetPhotosDropped::listen(&window, move |event| {
                if let Ok(mut list) = p_obs.lock() {
                    list.push(event.payload.drop);
                }
            });

            handle_drop(
                &window,
                &tauri::DragDropEvent::Drop {
                    paths: vec![img.clone()],
                    position: tauri::PhysicalPosition::new(0.0, 0.0),
                },
            )?;

            assert!(photo_drops.lock().unwrap().is_empty());
            if let Some(coach_state) = app.state::<crate::AppState>().coach.get() {
                assert!(coach_state.dropped_photos.slots.lock().unwrap().is_empty());
            }
            window.unlisten(listener);
        }
        Ok(())
    }

    fn coach_state_with(authority: SharedPathAuthority) -> (crate::AppState, tempfile::TempDir) {
        use crate::{
            coach::Coach,
            credentials::{CoachCredentials, MemoryCredentialStore},
        };
        use std::sync::Arc;
        let (credentials, cred_dir) =
            CoachCredentials::for_test(Arc::new(MemoryCredentialStore::default()));
        let coach_state = Coach::new(true, Arc::new(credentials)).expect("coach");
        let state = crate::AppState {
            pgn_path_authority: authority,
            ..Default::default()
        };
        assert!(state.coach.set(coach_state).is_ok());
        (state, cred_dir)
    }

    fn long_edge_of(photo: &ScoresheetPhoto) -> u32 {
        let jpeg = base64::engine::general_purpose::STANDARD
            .decode(photo.data_url.trim_start_matches(JPEG_DATA_URL_PREFIX))
            .expect("base64");
        let image = image::load_from_memory(&jpeg).expect("jpeg");
        image.width().max(image.height())
    }

    #[tokio::test]
    async fn chat_pictures_from_the_picker_are_images_only_at_most_three_at_the_long_edge() {
        let (dir, authority) = make_test_authority();
        let mut paths = Vec::new();
        for index in 0..4 {
            let path = dir.path().join(format!("shot{index}.png"));
            std::fs::write(&path, make_png(3000, 1000, [10, 20, 30, 255])).unwrap();
            paths.push(path);
        }
        let pdf = dir.path().join("book.pdf");
        std::fs::write(&pdf, b"%PDF-1.4 not rendered for a question").unwrap();
        let (state, _cred_dir) = coach_state_with(authority);

        // Four images: three pictures, the fourth counted as skipped.
        let four = paths.clone();
        let batch = pick_photos_with(
            &state,
            move || -> Option<Vec<Result<PathBuf, ()>>> {
                Some(four.into_iter().map(Ok).collect())
            },
            CHAT_BATCH,
        )
        .await
        .expect("picked");
        assert_eq!((batch.photos.len(), batch.skipped, batch.failed), (3, 1, 0));
        assert!(batch
            .photos
            .iter()
            .all(|photo| long_edge_of(photo) == MAX_LONG_EDGE));

        // A PDF never reaches the PDF helper: it is counted as skipped.
        let mixed = vec![pdf, paths[0].clone()];
        let batch = pick_photos_with(
            &state,
            move || -> Option<Vec<Result<PathBuf, ()>>> {
                Some(mixed.into_iter().map(Ok).collect())
            },
            CHAT_BATCH,
        )
        .await
        .expect("picked");
        assert_eq!((batch.photos.len(), batch.skipped, batch.failed), (1, 1, 0));
    }

    #[tokio::test]
    async fn a_drop_stages_its_first_three_images_for_a_question_and_one_take_consumes_it() {
        let (dir, authority) = make_test_authority();
        let mut paths = Vec::new();
        for index in 0..2 {
            let path = dir.path().join(format!("book{index}.pdf"));
            std::fs::write(&path, b"%PDF-1.4 not rendered for a question").unwrap();
            paths.push(path);
        }
        for index in 0..3 {
            let path = dir.path().join(format!("shot{index}.jpg"));
            std::fs::write(&path, make_rgb_jpeg(40, 30, [20, 40, 60])).unwrap();
            paths.push(path);
        }
        let (state, _cred_dir) = coach_state_with(authority);
        let drop_id = stage_dropped_paths(
            &state.coach.get().unwrap().dropped_photos,
            &state.pgn_path_authority,
            "main",
            &paths,
        )
        .expect("drop id");

        let batch = take_dropped_chat_pictures(drop_id.clone(), "main", &state)
            .await
            .expect("pictures");
        assert_eq!((batch.photos.len(), batch.skipped, batch.failed), (3, 2, 0));
        // The take consumed the whole slot: the scoresheet import finds nothing for the same drop.
        assert_eq!(
            take_dropped_photos(drop_id, "main", &state).await,
            Err(CoachError::NotFound)
        );
    }

    #[test]
    fn a_photo_drop_reports_its_position_with_the_window_scale_factor_for_this_platform(
    ) -> Result<(), Box<dyn std::error::Error>> {
        use std::sync::Arc;
        use tauri::Listener;

        let (dir, authority) = make_test_authority();
        let img = dir.path().join("shot.jpg");
        std::fs::write(&img, make_rgb_jpeg(24, 24, [10, 80, 160]))?;
        let (state, _cred_dir) = coach_state_with(authority);
        let app = tauri::test::mock_app();
        tauri_specta::Builder::<tauri::test::MockRuntime>::new()
            .events(tauri_specta::collect_events!(ScoresheetPhotosDropped))
            .mount_events(&app);
        app.manage(state);
        let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build()?;
        let window = webview.as_ref().window();
        let positions: Arc<Mutex<Vec<PgnFileDragPosition>>> = Arc::new(Mutex::new(Vec::new()));
        let seen = positions.clone();
        let listener = ScoresheetPhotosDropped::listen(&window, move |event| {
            if let Ok(mut list) = seen.lock() {
                list.push(event.payload.position);
            }
        });

        handle_drop_with(
            &window,
            &tauri::DragDropEvent::Drop {
                paths: vec![img],
                position: tauri::PhysicalPosition::new(30.0, 40.0),
            },
            || Ok(2.0),
        )?;

        let expected = if cfg!(windows) {
            PgnFileDragPosition {
                window: DropWindow::Main,
                x: 15.0,
                y: 20.0,
            }
        } else {
            PgnFileDragPosition {
                window: DropWindow::Main,
                x: 30.0,
                y: 40.0,
            }
        };
        assert_eq!(*positions.lock().unwrap(), vec![expected]);
        window.unlisten(listener);
        Ok(())
    }

    #[tokio::test]
    async fn a_picture_dropped_on_the_second_window_is_taken_by_the_main_one(
    ) -> Result<(), Box<dyn std::error::Error>> {
        use std::sync::mpsc;

        let (dir, authority) = make_test_authority();
        let img = dir.path().join("shot.jpg");
        std::fs::write(&img, make_rgb_jpeg(24, 24, [10, 80, 160]))?;
        let (state, _cred_dir) = coach_state_with(authority);
        let app = tauri::test::mock_app();
        tauri_specta::Builder::<tauri::test::MockRuntime>::new()
            .events(tauri_specta::collect_events!(ScoresheetPhotosDropped))
            .mount_events(&app);
        app.manage(state);
        let main = tauri::WebviewWindowBuilder::new(&app, MAIN_WINDOW_LABEL, Default::default())
            .build()?;
        let second = tauri::WebviewWindowBuilder::new(
            &app,
            crate::second_window::SECOND_WINDOW_LABEL,
            Default::default(),
        )
        .build()?;
        let (sender, events) = mpsc::channel();
        ScoresheetPhotosDropped::listen(&main, move |event| {
            let _ = sender.send(event.payload);
        });
        handle_drop_with(
            &second.as_ref().window(),
            &tauri::DragDropEvent::Drop {
                paths: vec![img],
                position: tauri::PhysicalPosition::new(30.0, 40.0),
            },
            || Ok(1.0),
        )?;
        let dropped = events.recv_timeout(std::time::Duration::from_secs(10))?;
        assert_eq!(dropped.position.window, DropWindow::Second);
        let state = app.state::<crate::AppState>();
        let batch = take_dropped_chat_pictures(dropped.drop, MAIN_WINDOW_LABEL, &state)
            .await
            .expect("the main window takes it");
        assert_eq!(batch.photos.len(), 1);
        Ok(())
    }

    #[tokio::test]
    async fn take_dropped_photos_and_pick_photos_route_through_command_body() {
        use crate::{
            coach::Coach,
            credentials::{CoachCredentials, MemoryCredentialStore},
        };
        use std::sync::Arc;

        let (dir, authority) = make_test_authority();
        let img = dir.path().join("sheet.jpg");
        std::fs::write(&img, make_rgb_jpeg(24, 24, [20, 40, 60])).unwrap();

        let (credentials, _cred_dir) =
            CoachCredentials::for_test(Arc::new(MemoryCredentialStore::default()));
        let coach_state = Coach::new(true, Arc::new(credentials)).expect("coach");
        let state = crate::AppState {
            pgn_path_authority: authority,
            ..Default::default()
        };
        assert!(state.coach.set(coach_state).is_ok());

        // take_dropped_photos: empty slot, wrong id, and foreign window all answer NotFound.
        assert_eq!(
            take_dropped_photos("missing".into(), "main", &state).await,
            Err(CoachError::NotFound)
        );
        let drop_id = stage_dropped_paths(
            &state.coach.get().unwrap().dropped_photos,
            &state.pgn_path_authority,
            "main",
            std::slice::from_ref(&img),
        )
        .expect("drop id");
        assert_eq!(
            take_dropped_photos("wrong-id".into(), "main", &state).await,
            Err(CoachError::NotFound)
        );
        assert_eq!(
            take_dropped_photos(drop_id.clone(), "other", &state).await,
            Err(CoachError::NotFound)
        );
        let batch = take_dropped_photos(drop_id.clone(), "main", &state)
            .await
            .expect("valid drop");
        assert_eq!(batch.photos.len(), 1);
        assert_eq!(batch.skipped, 0);
        assert_eq!(batch.failed, 0);
        assert_eq!(
            take_dropped_photos(drop_id, "main", &state).await,
            Err(CoachError::NotFound)
        );

        // pick_photos_with: cancelled / empty selections answer Cancelled; valid selection succeeds.
        assert_eq!(
            pick_photos_with(
                &state,
                || -> Option<Vec<Result<PathBuf, ()>>> { None },
                SCORESHEET_BATCH
            )
            .await,
            Err(CoachError::Cancelled)
        );
        assert_eq!(
            pick_photos_with(
                &state,
                || -> Option<Vec<Result<PathBuf, ()>>> { Some(Vec::new()) },
                SCORESHEET_BATCH
            )
            .await,
            Err(CoachError::Cancelled)
        );
        let picked_path = img.clone();
        let picked = pick_photos_with(
            &state,
            move || -> Option<Vec<Result<PathBuf, ()>>> { Some(vec![Ok(picked_path)]) },
            SCORESHEET_BATCH,
        )
        .await
        .expect("picked batch");
        assert_eq!(picked.photos.len(), 1);
        assert_eq!(picked.skipped, 0);
        assert_eq!(picked.failed, 0);
    }

    fn picture_state(
        authority: SharedPathAuthority,
        enabled: Option<bool>,
    ) -> (crate::AppState, Option<tempfile::TempDir>) {
        use crate::{
            coach::Coach,
            credentials::{CoachCredentials, MemoryCredentialStore},
        };
        use std::sync::Arc;
        let state = crate::AppState {
            pgn_path_authority: authority,
            ..Default::default()
        };
        let directory = enabled.map(|flag| {
            let (credentials, directory) =
                CoachCredentials::for_test(Arc::new(MemoryCredentialStore::default()));
            assert!(state
                .coach
                .set(Coach::new(flag, Arc::new(credentials)).expect("coach"))
                .is_ok());
            directory
        });
        (state, directory)
    }

    async fn pick_path(
        state: &crate::AppState,
        path: &Path,
    ) -> Result<ScoresheetPhoto, CoachError> {
        let path = path.to_path_buf();
        // A hang guard for a pick that never returns (a FIFO, a held permit), not a speed check:
        // the read decodes a 3,000 px fixture in a test build while the whole suite runs in
        // parallel, and on the macOS runner that took over 10 s (Test run 46361693846, both
        // attempts; f-20261130-03). 60 s is the bound the Coach turn tests already wait.
        tokio::time::timeout(
            std::time::Duration::from_secs(60),
            pick_picture_with(state, move || -> Option<Result<PathBuf, ()>> {
                Some(Ok(path))
            }),
        )
        .await
        .expect("a picked picture never blocks")
    }

    #[tokio::test]
    async fn one_chosen_picture_is_read_through_the_grant_and_never_reaches_the_pdf_helper() {
        let (dir, authority) = make_test_authority();
        let (state, _credentials) = picture_state(authority, Some(true));

        let board = dir.path().join("board.JPG");
        std::fs::write(&board, make_rgb_jpeg(3_000, 1_500, [200, 180, 150])).unwrap();
        let picture = pick_path(&state, &board).await.expect("a board picture");
        let (_, decoded) = decode_data_url(&picture);
        assert_eq!(decoded.dimensions(), (MAX_PICTURE_LONG_EDGE, 512));

        // A PDF that the scoresheet route renders, also one renamed to .png, is refused by its
        // first bytes: the single-picture route has no PDF rendering.
        let pdf_bytes =
            crate::coach::scoresheet_pdf::test_pdf::make_jpeg_pages_pdf(1, 595.0, 842.0);
        let renderable = dir.path().join("renders.pdf");
        std::fs::write(&renderable, &pdf_bytes).unwrap();
        let rendered = process_picked_selections_with::<(), _>(
            &state.pgn_path_authority,
            vec![Ok(renderable)],
            SCORESHEET_BATCH,
            render_pdf_in_process_for_test,
        );
        assert_eq!(rendered.photos.len(), 1, "the fixture is a renderable PDF");
        for name in ["page.pdf", "page.png"] {
            let path = dir.path().join(name);
            std::fs::write(&path, &pdf_bytes).unwrap();
            assert_eq!(
                pick_path(&state, &path).await,
                Err(CoachError::PhotoUnreadable)
            );
        }

        // Something that is not a regular file is refused by the grant read.
        let folder = dir.path().join("folder.png");
        std::fs::create_dir(&folder).unwrap();
        assert_eq!(
            pick_path(&state, &folder).await,
            Err(CoachError::PhotoUnreadable)
        );
        assert_eq!(
            pick_path(&state, &dir.path().join("missing.png")).await,
            Err(CoachError::PhotoUnreadable)
        );

        // A dismissed picker says nothing; an unusable selection is unreadable.
        assert_eq!(
            pick_picture_with(&state, || -> Option<Result<PathBuf, ()>> { None }).await,
            Err(CoachError::Cancelled)
        );
        assert_eq!(
            pick_picture_with(&state, || -> Option<Result<PathBuf, ()>> { Some(Err(())) }).await,
            Err(CoachError::PhotoUnreadable)
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_chosen_symlink_or_fifo_is_refused() {
        let (dir, authority) = make_test_authority();
        let (state, _credentials) = picture_state(authority, Some(true));
        let real = dir.path().join("real.jpg");
        std::fs::write(&real, make_rgb_jpeg(20, 20, [90, 90, 90])).unwrap();
        let link = dir.path().join("link.jpg");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert_eq!(
            pick_path(&state, &link).await,
            Err(CoachError::PhotoUnreadable)
        );

        let fifo = dir.path().join("pipe.png");
        let status = std::process::Command::new("mkfifo")
            .arg(&fifo)
            .status()
            .expect("mkfifo");
        assert!(status.success());
        assert_eq!(
            pick_path(&state, &fifo).await,
            Err(CoachError::PhotoUnreadable)
        );
    }

    #[tokio::test]
    async fn a_pasted_picture_is_read_at_the_picture_edge() {
        let (_dir, authority) = make_test_authority();
        let (state, _credentials) = picture_state(authority, Some(true));
        let (width, height) = (3_000usize, 1_500usize);
        let picture = paste_picture_with(&state, move |long_edge| {
            process_rgba_image_within(width, height, &vec![90u8; width * height * 4], long_edge)
        })
        .await
        .expect("a pasted picture");
        assert_eq!(decode_data_url(&picture).1.dimensions(), (1_024, 512));
    }

    #[test]
    fn the_picture_picker_lists_every_image_extension_in_both_cases_and_no_pdf() {
        for extension in ["jpg", "jpeg", "png", "webp"] {
            assert!(PICTURE_PICKER_EXTENSIONS.contains(&extension));
            assert!(PICTURE_PICKER_EXTENSIONS.contains(&extension.to_ascii_uppercase().as_str()));
        }
        assert_eq!(PICTURE_PICKER_EXTENSIONS.len(), 8);
        assert!(!PICTURE_PICKER_EXTENSIONS
            .iter()
            .any(|extension| extension.eq_ignore_ascii_case("pdf")));
    }

    #[tokio::test]
    async fn the_picture_intake_refuses_while_the_coach_is_off() {
        for enabled in [None, Some(false)] {
            let (_dir, authority) = make_test_authority();
            let (state, _credentials) = picture_state(authority, enabled);
            assert_eq!(
                pick_picture_with(&state, || -> Option<Result<PathBuf, ()>> {
                    panic!("the picker must not open while the Coach is off")
                })
                .await,
                Err(CoachError::Unavailable)
            );
            assert_eq!(paste_picture(&state).await, Err(CoachError::Unavailable));
        }
    }
}
