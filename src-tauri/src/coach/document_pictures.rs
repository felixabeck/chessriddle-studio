//! The pictures of an imported Word document (Coach plan 5c, V1).
//!
//! The text conversion in [`super::note_import`] turns each drawing into the marker `[picture N]`
//! and notes the relation id of the picture it shows. This module is the second, separate step:
//! for each marker it resolves the relation through `word/_rels/document.xml.rels`, reads the
//! archive entry through a counting reader and passes it through the scoresheet photos' bounded
//! decoding and re-encoding ([`process_image_bytes_within`]) at [`MAX_PICTURE_LONG_EDGE`]. Only
//! the re-encoded JPEG copies leave this module, inside the one answer of the pick-and-read
//! command; nothing is written to disk and nothing is kept on the native side.
//!
//! A picture never fails the reading of the text: a relations part that is missing, larger than
//! [`MAX_RELATIONS_PART_BYTES`] unpacked, damaged or nested beyond [`MAX_XML_DEPTH`] makes every
//! drawing not readable, and so does, for one drawing, a relation outside the document's own
//! media entries or to an outside address, a missing entry, an entry that is no JPEG, PNG or WebP
//! by its first bytes, or one that fails a bound. Only cancelling the read fails it.

use std::{
    collections::HashMap,
    io::{BufReader, Cursor, Read},
};

use quick_xml::events::{BytesStart, Event};
use serde::Serialize;
use specta::Type;
use tokio_util::sync::CancellationToken;

use super::{
    document_text::{CountingReader, MAX_XML_DEPTH},
    error::CoachError,
    scoresheet_photo::{process_image_bytes_within, MAX_INPUT_FILE_BYTES, MAX_PICTURE_LONG_EDGE},
};

/// Pictures of one document that are decoded; later drawings are not readable.
pub(crate) const MAX_DOCUMENT_PICTURES: usize = 200;
/// Bytes of the re-encoded JPEG pictures of one document together; the picture that would pass
/// it and every later one are not readable.
pub(crate) const MAX_DOCUMENT_PICTURE_BYTES: usize = 24 * 1024 * 1024;
/// Pictures decoded side by side: each may take up to the decoding bound of the scoresheet photos
/// in memory, so the number is small.
const DECODE_THREADS: usize = 4;
/// Unpacked bytes of the relations part, counted while reading.
pub(crate) const MAX_RELATIONS_PART_BYTES: u64 = 4 * 1024 * 1024;

/// The relations of the main part: which archive entry each relation id names.
const RELATIONS_PART: &str = "word/_rels/document.xml.rels";
/// The document's own media entries, the only ones a picture may come from.
const MEDIA_FOLDER: [&str; 2] = ["word", "media"];
const JPEG_DATA_URL_PREFIX: &str = "data:image/jpeg;base64,";

/// The picture of one marker `[picture N]`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(crate) enum DocumentPicture {
    /// A re-encoded JPEG of at most [`MAX_PICTURE_LONG_EDGE`] pixels on its long edge, without
    /// metadata, as a data URL.
    #[serde(rename_all = "camelCase")]
    Readable {
        data_url: String,
    },
    NotReadable,
}

/// The pictures of a document's markers, in marker order.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct DocumentPictures {
    pub pictures: Vec<DocumentPicture>,
    /// Drawings not readable only because of [`MAX_DOCUMENT_PICTURES`] or
    /// [`MAX_DOCUMENT_PICTURE_BYTES`].
    pub left_out: u32,
}

/// One relation of the relations part.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Relation {
    target: String,
    external: bool,
}

/// The pictures for `drawings` (the relation id each marker's drawing names, in marker order) of
/// the `.docx` archive `bytes`. Fails only when the read is cancelled.
pub(crate) fn read_pictures(
    bytes: &[u8],
    drawings: &[Option<String>],
    cancellation: &CancellationToken,
) -> Result<DocumentPictures, CoachError> {
    read_pictures_within(bytes, drawings, MAX_DOCUMENT_PICTURE_BYTES, cancellation)
}

fn read_pictures_within(
    bytes: &[u8],
    drawings: &[Option<String>],
    max_total_bytes: usize,
    cancellation: &CancellationToken,
) -> Result<DocumentPictures, CoachError> {
    let mut result = DocumentPictures {
        pictures: Vec::with_capacity(drawings.len()),
        left_out: 0,
    };
    if drawings.is_empty() {
        return Ok(result);
    }
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).ok();
    let relations = match archive.as_mut() {
        Some(archive) => read_relations(archive, cancellation)?,
        None => None,
    };
    let decoded = drawings.len().min(MAX_DOCUMENT_PICTURES);
    let mut total = 0usize;
    let mut bound_reached = false;
    for chunk in drawings[..decoded].chunks(DECODE_THREADS) {
        if cancellation.is_cancelled() {
            return Err(CoachError::Cancelled);
        }
        // The entries are read one after another (the archive is read through one cursor); their
        // decoding runs side by side, at most `DECODE_THREADS` at a time.
        let mut raw = Vec::with_capacity(chunk.len());
        for drawing in chunk {
            let entry = drawing
                .as_deref()
                .and_then(|id| relations.as_ref()?.get(id))
                .filter(|relation| !relation.external)
                .and_then(|relation| media_entry(&relation.target));
            raw.push(match (entry, archive.as_mut()) {
                (Some(entry), Some(archive)) if !bound_reached => {
                    entry_bytes(archive, &entry, cancellation)?
                }
                _ => None,
            });
        }
        for data_url in decode_all(raw) {
            if bound_reached {
                result.pictures.push(DocumentPicture::NotReadable);
                result.left_out = result.left_out.saturating_add(1);
                continue;
            }
            let Some(data_url) = data_url else {
                result.pictures.push(DocumentPicture::NotReadable);
                continue;
            };
            let size = jpeg_bytes(&data_url);
            if total.saturating_add(size) > max_total_bytes {
                bound_reached = true;
                result.pictures.push(DocumentPicture::NotReadable);
                result.left_out = result.left_out.saturating_add(1);
                continue;
            }
            total += size;
            result.pictures.push(DocumentPicture::Readable { data_url });
        }
    }
    for _ in decoded..drawings.len() {
        result.pictures.push(DocumentPicture::NotReadable);
        result.left_out = result.left_out.saturating_add(1);
    }
    // A cancel during the last decoding still cancels the whole read.
    if cancellation.is_cancelled() {
        return Err(CoachError::Cancelled);
    }
    Ok(result)
}

/// The bytes of one archive entry, or `None` when it is missing, damaged or over the bound for
/// one file; fails only when the read is cancelled.
fn entry_bytes(
    archive: &mut zip::ZipArchive<Cursor<&[u8]>>,
    entry: &str,
    cancellation: &CancellationToken,
) -> Result<Option<Vec<u8>>, CoachError> {
    let Ok(file) = archive.by_name(entry) else {
        return Ok(None);
    };
    let mut reader = CountingReader::new(file, MAX_INPUT_FILE_BYTES as u64, cancellation);
    let mut bytes = Vec::new();
    if reader.read_to_end(&mut bytes).is_err() {
        return if reader.cancelled() {
            Err(CoachError::Cancelled)
        } else {
            Ok(None)
        };
    }
    Ok(Some(bytes))
}

/// The re-encoded picture of each entry's bytes, in order, `None` where it is not readable. Each
/// runs on a thread of its own; when a thread cannot be started the picture is decoded here, and a
/// decoding that panics makes only its picture not readable.
fn decode_all(raw: Vec<Option<Vec<u8>>>) -> Vec<Option<String>> {
    fn decode(bytes: Option<&[u8]>) -> Option<String> {
        let bytes = bytes?;
        match std::panic::catch_unwind(|| process_image_bytes_within(bytes, MAX_PICTURE_LONG_EDGE))
        {
            Ok(processed) => processed.ok().map(|photo| photo.data_url),
            Err(_) => {
                log::warn!("decoding a document picture panicked; it is marked not readable");
                None
            }
        }
    }
    std::thread::scope(|scope| {
        let handles: Vec<_> = raw
            .iter()
            .map(|bytes| {
                std::thread::Builder::new()
                    .name("document-picture".into())
                    .spawn_scoped(scope, move || decode(bytes.as_deref()))
                    .map_err(|_| bytes)
            })
            .collect();
        handles
            .into_iter()
            .map(|handle| match handle {
                // `decode` catches a decoder's panic itself, so a failed join is not expected.
                Ok(handle) => handle.join().ok().flatten(),
                Err(bytes) => decode(bytes.as_deref()),
            })
            .collect()
    })
}

/// The bytes of the JPEG a data URL carries, from the length of its base64 text.
fn jpeg_bytes(data_url: &str) -> usize {
    let encoded = data_url
        .strip_prefix(JPEG_DATA_URL_PREFIX)
        .unwrap_or(data_url);
    let padding = encoded
        .bytes()
        .rev()
        .take_while(|byte| *byte == b'=')
        .count();
    (encoded.len() / 4 * 3).saturating_sub(padding)
}

/// The archive entry a relation's target names, when it is one of the document's own media
/// entries: relative to `word/`, or absolute from the archive's root; never with `.` or `..`
/// segments, a backslash, a scheme or an empty segment.
fn media_entry(target: &str) -> Option<String> {
    let target = target.trim();
    if target.contains('\\') || target.contains(':') || target.contains('?') || target.contains('#')
    {
        return None;
    }
    let path = match target.strip_prefix('/') {
        Some(absolute) => absolute.to_owned(),
        None => format!("word/{target}"),
    };
    let segments: Vec<&str> = path.split('/').collect();
    if segments.len() <= MEDIA_FOLDER.len()
        || segments[..MEDIA_FOLDER.len()] != MEDIA_FOLDER
        || segments
            .iter()
            .any(|segment| segment.is_empty() || *segment == "." || *segment == "..")
    {
        return None;
    }
    Some(path)
}

/// The relations of the main part by id. `None` makes every drawing not readable: the part is
/// missing, over [`MAX_RELATIONS_PART_BYTES`], damaged (also in one attribute), declares a
/// document type or is nested deeper than [`MAX_XML_DEPTH`].
fn read_relations(
    archive: &mut zip::ZipArchive<Cursor<&[u8]>>,
    cancellation: &CancellationToken,
) -> Result<Option<HashMap<String, Relation>>, CoachError> {
    let Ok(part) = archive.by_name(RELATIONS_PART) else {
        return Ok(None);
    };
    let counting = CountingReader::new(part, MAX_RELATIONS_PART_BYTES, cancellation);
    let mut reader = quick_xml::Reader::from_reader(BufReader::new(counting));
    let mut relations = HashMap::new();
    let mut depth = 0usize;
    let mut buf = Vec::new();
    loop {
        let event = match reader.read_event_into(&mut buf) {
            Ok(event) => event,
            Err(_) => {
                return if reader.get_ref().get_ref().cancelled() {
                    Err(CoachError::Cancelled)
                } else {
                    Ok(None)
                };
            }
        };
        match event {
            Event::Start(start) => {
                depth += 1;
                if depth > MAX_XML_DEPTH || relation(&start, &mut relations).is_err() {
                    return Ok(None);
                }
            }
            Event::Empty(start) => {
                if depth + 1 > MAX_XML_DEPTH || relation(&start, &mut relations).is_err() {
                    return Ok(None);
                }
            }
            Event::End(_) => depth = depth.saturating_sub(1),
            Event::DocType(_) => return Ok(None),
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }
    if depth != 0 {
        return Ok(None);
    }
    Ok(Some(relations))
}

/// An attribute of a `Relationship` element that cannot be read: the relations part is damaged.
#[derive(Debug)]
struct DamagedRelation;

/// Notes one `Relationship` element; the first relation of an id wins. An attribute that cannot
/// be read fails it, so a lost `TargetMode` never passes as an internal relation.
fn relation(
    start: &BytesStart<'_>,
    relations: &mut HashMap<String, Relation>,
) -> Result<(), DamagedRelation> {
    if start.local_name().as_ref() != b"Relationship" {
        return Ok(());
    }
    let mut id = None;
    let mut target = None;
    let mut external = false;
    for attribute in start.attributes() {
        let attribute = attribute.map_err(|_| DamagedRelation)?;
        let value = attribute
            .normalized_value(quick_xml::XmlVersion::Implicit1_0)
            .map_err(|_| DamagedRelation)?;
        match attribute.key.local_name().as_ref() {
            b"Id" => id = Some(value.into_owned()),
            b"Target" => target = Some(value.into_owned()),
            b"TargetMode" => external = value.eq_ignore_ascii_case("external"),
            _ => {}
        }
    }
    if let (Some(id), Some(target)) = (id, target) {
        relations.entry(id).or_insert(Relation { target, external });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::io::Write as _;

    use super::*;
    use crate::coach::{
        note_import::{docx_content, picture_marker},
        scoresheet_photo::{tests::make_rgb_jpeg, MAX_DECODE_DIMENSION},
    };

    const RELS_NS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";

    /// A drawing as Word writes it, showing relation `id`.
    fn drawing(id: &str) -> String {
        format!(
            "<w:p><w:r><w:drawing><wp:inline xmlns:wp=\"x\"><a:graphic xmlns:a=\"y\"><a:graphicData>\
             <pic:pic xmlns:pic=\"z\"><pic:blipFill><a:blip r:embed=\"{id}\"/></pic:blipFill>\
             </pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>"
        )
    }

    fn document(content: &str) -> String {
        format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
             <w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" \
             xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">\
             <w:body>{content}</w:body></w:document>"
        )
    }

    fn rels(entries: &[(&str, &str, bool)]) -> String {
        let mut out = format!("<?xml version=\"1.0\"?><Relationships xmlns=\"{RELS_NS}\">");
        for (id, target, external) in entries {
            let mode = if *external {
                " TargetMode=\"External\""
            } else {
                ""
            };
            out.push_str(&format!(
                "<Relationship Id=\"{id}\" Type=\"image\" Target=\"{target}\"{mode}/>"
            ));
        }
        out.push_str("</Relationships>");
        out
    }

    fn archive(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut out);
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            for (name, content) in entries {
                zip.start_file(*name, options).unwrap();
                zip.write_all(content).unwrap();
            }
            zip.finish().unwrap();
        }
        out.into_inner()
    }

    fn png(width: u32, height: u32) -> Vec<u8> {
        let image = image::RgbImage::from_pixel(width, height, image::Rgb([200, 180, 120]));
        let mut out = Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(image)
            .write_to(&mut out, image::ImageFormat::Png)
            .unwrap();
        out.into_inner()
    }

    /// Reads `bytes` as the pick-and-read command does: text with markers, then the pictures.
    fn read(bytes: &[u8]) -> (String, DocumentPictures) {
        let token = CancellationToken::new();
        let content = docx_content(bytes, &token).expect("text");
        let pictures = read_pictures(bytes, &content.drawings, &token).expect("pictures");
        assert_eq!(pictures.pictures.len(), content.drawings.len());
        (content.text, pictures)
    }

    fn decoded(picture: &DocumentPicture) -> image::DynamicImage {
        let DocumentPicture::Readable { data_url } = picture else {
            panic!("not readable: {picture:?}");
        };
        let encoded = data_url
            .strip_prefix(JPEG_DATA_URL_PREFIX)
            .expect("a JPEG data URL");
        use base64::Engine as _;
        let jpeg = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .unwrap();
        assert_eq!(jpeg_bytes(data_url), jpeg.len());
        assert_eq!(&jpeg[..2], &[0xFF, 0xD8]);
        // No APP1 (EXIF or XMP) segment: the re-encoding writes no metadata.
        assert!(!jpeg.windows(2).any(|pair| pair == [0xFF, 0xE1]));
        image::load_from_memory_with_format(&jpeg, image::ImageFormat::Jpeg).unwrap()
    }

    #[test]
    fn each_drawing_gets_its_picture_or_not_readable_in_document_order() {
        let wide = png(1600, 900);
        let jpeg = make_rgb_jpeg(40, 30, [10, 20, 30]);
        let text_entry = b"no picture at all".to_vec();
        // Wider than the decoding bound of 12,000 pixels; a valid PNG of a few bytes.
        let huge = png(MAX_DECODE_DIMENSION + 1, 1);
        let doc = document(
            &[
                drawing("rPng"),
                "<w:p><w:r><w:t>Between</w:t></w:r></w:p>".to_owned(),
                drawing("rJpeg"),
                drawing("rMissing"),
                drawing("rText"),
                drawing("rHuge"),
                drawing("rOutside"),
                drawing("rUp"),
                drawing("rAbsolute"),
                drawing("rNoSuchId"),
                drawing("rExternalMedia"),
                // A drawing with no picture relation (a shape) and a VML picture.
                "<w:p><w:r><w:drawing><wps:wsp xmlns:wps=\"x\"/></w:drawing></w:r></w:p>"
                    .to_owned(),
                "<w:p><w:r><w:pict><v:shape xmlns:v=\"v\"><v:imagedata r:id=\"rPng\"/></v:shape>\
                 </w:pict></w:r></w:p>"
                    .to_owned(),
            ]
            .concat(),
        );
        let relations = rels(&[
            ("rPng", "media/image1.png", false),
            ("rJpeg", "media/image2.jpeg", false),
            ("rMissing", "media/image3.png", false),
            ("rText", "media/note.png", false),
            ("rHuge", "media/huge.png", false),
            ("rOutside", "https://example.com/board.png", true),
            ("rUp", "../customXml/item1.png", false),
            ("rAbsolute", "/word/media/image2.jpeg", false),
            ("rExternalMedia", "media/image1.png", true),
        ]);
        let bytes = archive(&[
            ("word/document.xml", doc.as_bytes()),
            ("word/_rels/document.xml.rels", relations.as_bytes()),
            ("word/media/image1.png", &wide),
            ("word/media/image2.jpeg", &jpeg),
            ("word/media/note.png", &text_entry),
            ("word/media/huge.png", &huge),
            ("customXml/item1.png", &wide),
        ]);
        let (text, pictures) = read(&bytes);
        let markers: Vec<String> = (1..=12).map(picture_marker).collect();
        let expected_text = format!("{}\nBetween\n{}", markers[0], markers[1..].join("\n"));
        assert_eq!(text, expected_text);
        assert_eq!(pictures.left_out, 0);
        let readable: Vec<bool> = pictures
            .pictures
            .iter()
            .map(|picture| matches!(picture, DocumentPicture::Readable { .. }))
            .collect();
        // PNG, JPEG, missing entry, no picture, over the decoding bound, outside address, outside
        // the media entries, absolute target, unknown id, an outside address that looks like a
        // media entry, a shape, a VML picture.
        assert_eq!(
            readable,
            [true, true, false, false, false, false, false, true, false, false, false, true]
        );
        // The PNG of 1,600 x 900 comes back as a JPEG of at most 1,024 pixels on its long edge.
        let first = decoded(&pictures.pictures[0]);
        assert_eq!((first.width(), first.height()), (1024, 576));
        let second = decoded(&pictures.pictures[1]);
        assert_eq!((second.width(), second.height()), (40, 30));
    }

    #[test]
    fn a_missing_large_damaged_or_too_deep_relations_part_leaves_every_drawing_not_readable() {
        let small = png(64, 64);
        let doc = document(&[drawing("r1"), drawing("r2")].concat());
        let deep = format!(
            "<Relationships xmlns=\"{RELS_NS}\">{}<Relationship Id=\"r1\" Target=\"media/a.png\"/>{}</Relationships>",
            "<x>".repeat(MAX_XML_DEPTH + 1),
            "</x>".repeat(MAX_XML_DEPTH + 1)
        );
        let large = format!(
            "<Relationships xmlns=\"{RELS_NS}\"><Relationship Id=\"r1\" Target=\"media/a.png\"/>\
             <!--{}--></Relationships>",
            " ".repeat(usize::try_from(MAX_RELATIONS_PART_BYTES).unwrap())
        );
        let damaged = format!(
            "<Relationships xmlns=\"{RELS_NS}\"><Relationship Id=\"r1\" Target=\"media/a.png\"/>"
        );
        let doctype = format!(
            "<!DOCTYPE r [<!ENTITY x \"media/a.png\">]><Relationships xmlns=\"{RELS_NS}\">\
             <Relationship Id=\"r1\" Target=\"media/a.png\"/></Relationships>"
        );
        // An attribute that cannot be read hides whether the relation points outside.
        let damaged_attribute = format!(
            "<Relationships xmlns=\"{RELS_NS}\"><Relationship Id=\"r1\" Target=\"media/a.png\" junk/>\
             </Relationships>"
        );
        for relations in [
            None,
            Some(deep),
            Some(large),
            Some(damaged),
            Some(doctype),
            Some(damaged_attribute),
        ] {
            let mut entries: Vec<(&str, &[u8])> = vec![
                ("word/document.xml", doc.as_bytes()),
                ("word/media/a.png", &small),
            ];
            if let Some(relations) = &relations {
                entries.push(("word/_rels/document.xml.rels", relations.as_bytes()));
            }
            let (text, pictures) = read(&archive(&entries));
            assert_eq!(
                text,
                format!("{}\n{}", picture_marker(1), picture_marker(2))
            );
            assert_eq!(
                pictures.pictures,
                vec![DocumentPicture::NotReadable, DocumentPicture::NotReadable]
            );
            assert_eq!(pictures.left_out, 0);
        }
    }

    #[test]
    fn a_picture_entry_larger_than_its_header_says_is_stopped_by_the_counting_reader() {
        let doc = document(&drawing("r1"));
        let relations = rels(&[("r1", "media/big.png", false)]);
        // A real PNG followed by zeros up to just over the bound for one file; the header is then
        // made to claim a small size.
        let mut big = png(8, 8);
        big.resize(MAX_INPUT_FILE_BYTES + 1, 0);
        let mut bytes = archive(&[
            ("word/document.xml", doc.as_bytes()),
            ("word/_rels/document.xml.rels", relations.as_bytes()),
            ("word/media/big.png", &big),
        ]);
        crate::coach::note_import::tests::lie_about_size(&mut bytes, "word/media/big.png", 1_024);
        let (_, pictures) = read(&bytes);
        assert_eq!(pictures.pictures, vec![DocumentPicture::NotReadable]);
        // The counting reader itself stops the entry: nothing is answered, not the 32 MiB and one
        // byte the decoding would refuse anyway.
        let mut opened = zip::ZipArchive::new(Cursor::new(&bytes[..])).unwrap();
        assert_eq!(
            entry_bytes(&mut opened, "word/media/big.png", &CancellationToken::new()),
            Ok(None)
        );
        // At the bound the entry is read whole.
        let mut at_bound = png(8, 8);
        at_bound.resize(MAX_INPUT_FILE_BYTES, 0);
        let bound_bytes = archive(&[("word/media/at.png", &at_bound)]);
        let mut opened = zip::ZipArchive::new(Cursor::new(&bound_bytes[..])).unwrap();
        assert_eq!(
            entry_bytes(&mut opened, "word/media/at.png", &CancellationToken::new())
                .unwrap()
                .map(|read| read.len()),
            Some(MAX_INPUT_FILE_BYTES)
        );
        // The same picture within the bound is readable, so the bound is what refused it.
        let bytes = archive(&[
            ("word/document.xml", doc.as_bytes()),
            ("word/_rels/document.xml.rels", relations.as_bytes()),
            ("word/media/big.png", &png(8, 8)),
        ]);
        let (_, pictures) = read(&bytes);
        assert!(matches!(
            pictures.pictures[0],
            DocumentPicture::Readable { .. }
        ));
    }

    #[test]
    fn drawings_beyond_two_hundred_and_beyond_the_total_size_are_left_out_and_counted() {
        let small = png(16, 16);
        let count = MAX_DOCUMENT_PICTURES + 1;
        let ids: Vec<String> = (1..=count).map(|n| format!("r{n}")).collect();
        let doc = document(&ids.iter().map(|id| drawing(id)).collect::<String>());
        let relations = rels(
            &ids.iter()
                .map(|id| (id.as_str(), "media/a.png", false))
                .collect::<Vec<_>>(),
        );
        let bytes = archive(&[
            ("word/document.xml", doc.as_bytes()),
            ("word/_rels/document.xml.rels", relations.as_bytes()),
            ("word/media/a.png", &small),
        ]);
        let (text, pictures) = read(&bytes);
        assert!(text.ends_with(&picture_marker(count)));
        assert_eq!(pictures.pictures.len(), count);
        assert!(pictures.pictures[..MAX_DOCUMENT_PICTURES]
            .iter()
            .all(|picture| matches!(picture, DocumentPicture::Readable { .. })));
        assert_eq!(pictures.pictures[count - 1], DocumentPicture::NotReadable);
        assert_eq!(pictures.left_out, 1);

        // The total: with room for two pictures, the third and every later one are left out,
        // also a later one that is not readable for its own reason is counted only once.
        let token = CancellationToken::new();
        let content = docx_content(&bytes, &token).unwrap();
        let DocumentPicture::Readable { data_url } = &pictures.pictures[0] else {
            unreachable!()
        };
        let one = jpeg_bytes(data_url);
        let within =
            read_pictures_within(&bytes, &content.drawings[..5], 2 * one + one / 2, &token)
                .unwrap();
        let readable = within
            .pictures
            .iter()
            .filter(|picture| matches!(picture, DocumentPicture::Readable { .. }))
            .count();
        assert_eq!(readable, 2);
        assert_eq!(within.left_out, 3);
        assert_eq!(within.pictures.len(), 5);
    }

    #[test]
    fn a_document_picture_is_what_the_position_read_accepts_unchanged() {
        // The largest picture the reader answers, a noisy scan of 3,000 x 2,000 pixels, passes the
        // position read's own check of a picture (plan 5c, V3: the picture as the reader gave it).
        let mut scan = image::RgbImage::new(3_000, 2_000);
        for (x, y, pixel) in scan.enumerate_pixels_mut() {
            let value = ((x * 31 + y * 17) % 251) as u8;
            *pixel = image::Rgb([value, value.wrapping_mul(3), value.wrapping_add(90)]);
        }
        let mut scan_png = Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(scan)
            .write_to(&mut scan_png, image::ImageFormat::Png)
            .unwrap();
        let scan_png = scan_png.into_inner();
        let doc = document(&drawing("r1"));
        let relations = rels(&[("r1", "media/scan.png", false)]);
        let bytes = archive(&[
            ("word/document.xml", doc.as_bytes()),
            ("word/_rels/document.xml.rels", relations.as_bytes()),
            ("word/media/scan.png", &scan_png),
        ]);
        let (_, pictures) = read(&bytes);
        let DocumentPicture::Readable { data_url } = &pictures.pictures[0] else {
            panic!("the scan is readable");
        };
        let decoded_scan = decoded(&pictures.pictures[0]);
        assert_eq!((decoded_scan.width(), decoded_scan.height()), (1024, 683));
        let input: crate::coach::picture_position::PositionReadInput =
            serde_json::from_value(serde_json::json!({
                "connection": "0f8b8f3e-6d34-4c1e-9d7a-1c3c7a3d9f00",
                "model": "m",
                "picture": data_url,
            }))
            .unwrap();
        assert_eq!(input.validate(), Ok(()));
    }

    #[test]
    fn the_answer_carries_one_entry_for_each_marker_and_nothing_for_no_drawings() {
        let token = CancellationToken::new();
        let empty = read_pictures(b"not even a zip", &[], &token).unwrap();
        assert_eq!(empty.pictures, Vec::new());
        // An archive that cannot be opened (never the case after its text was read) still answers
        // an entry per marker.
        let broken = read_pictures(b"not even a zip", &[Some("r1".into()), None], &token).unwrap();
        assert_eq!(
            broken.pictures,
            vec![DocumentPicture::NotReadable, DocumentPicture::NotReadable]
        );
    }

    #[test]
    fn a_cancel_while_the_pictures_are_read_fails_the_read_as_a_whole() {
        // Without a relations part nothing is read before the pictures: the loop's own check
        // answers the cancel.
        let doc = document(&drawing("r1"));
        let bytes = archive(&[("word/document.xml", doc.as_bytes())]);
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        assert_eq!(
            read_pictures(&bytes, &[Some("r1".into())], &cancelled),
            Err(CoachError::Cancelled)
        );
        // The counting reader of one entry answers a cancel as a cancel, not as not readable.
        let small = png(16, 16);
        let entry = archive(&[("word/media/a.png", &small)]);
        let mut zip = zip::ZipArchive::new(Cursor::new(&entry[..])).unwrap();
        assert_eq!(
            entry_bytes(&mut zip, "word/media/a.png", &cancelled),
            Err(CoachError::Cancelled)
        );
    }

    #[test]
    fn a_cancelled_read_fails_as_a_whole() {
        let small = png(16, 16);
        let doc = document(&[drawing("r1"), drawing("r2")].concat());
        let relations = rels(&[("r1", "media/a.png", false), ("r2", "media/a.png", false)]);
        let bytes = archive(&[
            ("word/document.xml", doc.as_bytes()),
            ("word/_rels/document.xml.rels", relations.as_bytes()),
            ("word/media/a.png", &small),
        ]);
        let content = docx_content(&bytes, &CancellationToken::new()).unwrap();
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        assert_eq!(
            read_pictures(&bytes, &content.drawings, &cancelled),
            Err(CoachError::Cancelled)
        );
    }

    #[test]
    fn only_the_documents_own_media_entries_are_picture_entries() {
        for (target, entry) in [
            ("media/image1.png", Some("word/media/image1.png")),
            ("/word/media/image1.png", Some("word/media/image1.png")),
            ("media/sub/image1.png", Some("word/media/sub/image1.png")),
            ("../media/image1.png", None),
            ("media/../document.xml", None),
            ("media/./image1.png", None),
            ("/media/image1.png", None),
            ("embeddings/oleObject1.bin", None),
            ("media/", None),
            ("media//a.png", None),
            ("media\\a.png", None),
            ("file:///etc/passwd", None),
            ("https://example.com/a.png", None),
            ("media/a.png?x", None),
        ] {
            assert_eq!(media_entry(target).as_deref(), entry, "{target}");
        }
    }

    #[test]
    fn a_relation_is_read_with_its_mode_and_the_first_of_an_id_wins() {
        let relations = format!(
            "<Relationships xmlns=\"{RELS_NS}\">\
             <Relationship Id=\"a\" Target=\"media/x&amp;y.png\"/>\
             <Relationship Id=\"a\" Target=\"media/other.png\"/>\
             <Relationship Id=\"b\" Target=\"https://e.com\" TargetMode=\"External\"/>\
             <Relationship Target=\"media/no-id.png\"/></Relationships>"
        );
        let bytes = archive(&[("word/_rels/document.xml.rels", relations.as_bytes())]);
        let mut opened = zip::ZipArchive::new(Cursor::new(&bytes[..])).unwrap();
        let read = read_relations(&mut opened, &CancellationToken::new())
            .unwrap()
            .unwrap();
        assert_eq!(read.len(), 2);
        assert_eq!(
            read["a"],
            Relation {
                target: "media/x&y.png".into(),
                external: false
            }
        );
        assert!(read["b"].external);
    }

    /// Measures the reader's answer for 200 pictures shaped like scanned diagrams (plan 5c,
    /// carried item). Run by hand: `cargo test … document_pictures::tests::measure -- --ignored
    /// --nocapture`.
    #[test]
    #[ignore = "a measurement, run by hand"]
    fn measure_the_answer_for_two_hundred_pictures() {
        let mut image = image::RgbImage::new(1_400, 1_400);
        for (x, y, pixel) in image.enumerate_pixels_mut() {
            let dark = ((x / 175) + (y / 175)) % 2 == 1;
            let noise = ((x * 7 + y * 13) % 23) as u8;
            *pixel = if dark {
                image::Rgb([110 + noise, 80, 60])
            } else {
                image::Rgb([235, 220 - noise, 190])
            };
        }
        let mut png_bytes = Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(image)
            .write_to(&mut png_bytes, image::ImageFormat::Png)
            .unwrap();
        let png_bytes = png_bytes.into_inner();
        let ids: Vec<String> = (1..=MAX_DOCUMENT_PICTURES)
            .map(|n| format!("r{n}"))
            .collect();
        let names: Vec<String> = (1..=MAX_DOCUMENT_PICTURES)
            .map(|n| format!("word/media/image{n}.png"))
            .collect();
        let doc = document(&ids.iter().map(|id| drawing(id)).collect::<String>());
        let relations = rels(
            &ids.iter()
                .zip(&names)
                .map(|(id, name)| (id.as_str(), &name["word/".len()..], false))
                .collect::<Vec<_>>(),
        );
        let mut entries: Vec<(&str, &[u8])> = vec![
            ("word/document.xml", doc.as_bytes()),
            ("word/_rels/document.xml.rels", relations.as_bytes()),
        ];
        for name in &names {
            entries.push((name.as_str(), &png_bytes));
        }
        let bytes = archive(&entries);
        let started = std::time::Instant::now();
        let (text, pictures) = read(&bytes);
        let read_time = started.elapsed();
        let answer = crate::coach::note_import::ImportedDocument {
            text,
            name: "measure.docx".into(),
            cut: false,
            pictures: pictures.pictures,
            pictures_left_out: pictures.left_out,
        };
        let started = std::time::Instant::now();
        let json = serde_json::to_string(&answer).unwrap();
        let serialise_time = started.elapsed();
        println!(
            "document {} bytes, {} pictures of {} bytes each: read and re-encoded in {:?}, \
             answer of {} bytes serialised in {:?}",
            bytes.len(),
            MAX_DOCUMENT_PICTURES,
            png_bytes.len(),
            read_time,
            json.len(),
            serialise_time
        );
    }
}
