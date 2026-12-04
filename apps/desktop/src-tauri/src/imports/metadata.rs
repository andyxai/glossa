//! Book ingestion service: metadata.
use base64::Engine;
use std::fs;
use std::io::Read;
use std::path::Path;

#[derive(Default)]
pub(crate) struct ExtraMetadata {
    pub(super) title: Option<String>,
    pub(super) author: Option<String>,
    pub(super) language: Option<String>,
    pub(super) cover: Option<(String, Vec<u8>)>,
}

pub(crate) fn read_extra_metadata(path: &Path, extension: &str) -> ExtraMetadata {
    match extension {
        "mobi" | "azw" | "azw3" => read_mobi_metadata(path).unwrap_or_default(),
        "fb2" | "fbz" => read_fb2_metadata(path, extension == "fbz").unwrap_or_default(),
        "cbz" => ExtraMetadata {
            cover: read_cbz_cover(path),
            ..ExtraMetadata::default()
        },
        _ => ExtraMetadata::default(),
    }
}

/// MOBI 头部里的资源区起点、封面偏移等，解析期间在记录之间传递。
struct MobiHeader {
    title: Option<String>,
    author: Option<String>,
    language: Option<String>,
    version: u32,
    boundary: Option<u32>,
    resource_start: u32,
    cover_offset: Option<u32>,
}

fn be_u16(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(bytes.get(at..at + 2)?.try_into().ok()?))
}

fn be_u32(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

/// PalmDB 记录偏移表。表里只有记录起点，末条记录的终点是文件尾
/// （表尾还有 2 字节对齐填充，不能当成下一条记录的起点）。
fn pdb_record_offsets(bytes: &[u8]) -> Option<Vec<usize>> {
    let count = be_u16(bytes, 76)? as usize;
    if count == 0 {
        return None;
    }
    let mut offsets = Vec::with_capacity(count + 1);
    for index in 0..count {
        let offset = be_u32(bytes, 78 + index * 8)? as usize;
        if offset > bytes.len() {
            return None;
        }
        offsets.push(offset);
    }
    if offsets.windows(2).any(|pair| pair[0] > pair[1]) {
        return None;
    }
    offsets.push(bytes.len());
    Some(offsets)
}

fn decode_mobi_text(bytes: &[u8], encoding: u32) -> String {
    let text = match encoding {
        1252 => encoding_rs::WINDOWS_1252.decode(bytes).0.into_owned(),
        _ => String::from_utf8_lossy(bytes).into_owned(),
    };
    text.trim_matches(char::from(0)).trim().to_string()
}

/// 解析一条 MOBI 头记录（普通 MOBI 用记录 0，双格式 AZW3 用 EXTH 121 指向的 KF8 记录）。
fn parse_mobi_header(bytes: &[u8], offsets: &[usize], index: usize) -> Option<MobiHeader> {
    let record = bytes.get(*offsets.get(index)?..*offsets.get(index + 1)?)?;
    if record.get(16..20)? != b"MOBI" {
        return None;
    }
    let mobi_length = be_u32(record, 20)? as usize;
    let encoding = be_u32(record, 28)?;
    let version = be_u32(record, 36)?;
    let title_offset = be_u32(record, 84)? as usize;
    let title_length = be_u32(record, 88)? as usize;
    let resource_start = be_u32(record, 108)?;
    let exth_flag = be_u32(record, 128)?;

    let mut title = record
        .get(title_offset..title_offset.checked_add(title_length)?)
        .map(|raw| decode_mobi_text(raw, encoding))
        .filter(|value| !value.is_empty());
    let mut author = None;
    let mut language = None;
    let mut cover_offset = None;
    let mut boundary = None;

    let exth_start = 16usize.checked_add(mobi_length)?;
    if exth_flag & 0x40 != 0 && record.get(exth_start..exth_start + 4)? == b"EXTH" {
        let count = be_u32(record, exth_start + 8)? as usize;
        let mut cursor = exth_start + 12;
        for _ in 0..count {
            let record_type = be_u32(record, cursor)?;
            let length = be_u32(record, cursor + 4)? as usize;
            if length < 8 {
                break;
            }
            let data = record.get(cursor + 8..cursor + length)?;
            match record_type {
                100 if author.is_none() => {
                    let value = decode_mobi_text(data, encoding);
                    if !value.is_empty() {
                        author = Some(value);
                    }
                }
                503 => {
                    let value = decode_mobi_text(data, encoding);
                    if !value.is_empty() {
                        title = Some(value);
                    }
                }
                524 if language.is_none() => {
                    let value = decode_mobi_text(data, encoding);
                    if !value.is_empty() {
                        language = Some(value);
                    }
                }
                201 | 202 => {
                    let offset = be_u32(data, 0)?;
                    if offset != u32::MAX && cover_offset.is_none() {
                        cover_offset = Some(offset);
                    }
                }
                121 => {
                    let value = be_u32(data, 0)?;
                    if value != u32::MAX {
                        boundary = Some(value);
                    }
                }
                _ => {}
            }
            cursor = cursor.checked_add(length)?;
        }
    }

    Some(MobiHeader {
        title,
        author,
        language,
        version,
        boundary,
        resource_start,
        cover_offset,
    })
}

fn sniff_image_extension(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some("jpg");
    }
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("png");
    }
    if bytes.starts_with(b"GIF8") {
        return Some("gif");
    }
    if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return Some("webp");
    }
    if bytes.starts_with(b"BM") {
        return Some("bmp");
    }
    None
}

fn image_extension_from_mime(mime: &str) -> Option<&'static str> {
    match mime.trim().to_ascii_lowercase().as_str() {
        "image/jpeg" | "image/jpg" => Some("jpg"),
        "image/png" => Some("png"),
        "image/gif" => Some("gif"),
        "image/webp" => Some("webp"),
        "image/bmp" => Some("bmp"),
        _ => None,
    }
}

fn read_mobi_metadata(path: &Path) -> Option<ExtraMetadata> {
    let bytes = fs::read(path).ok()?;
    let offsets = pdb_record_offsets(&bytes)?;
    let mut header = parse_mobi_header(&bytes, &offsets, 0)?;

    // 双格式 AZW3 的正文与资源在 KF8 部分，元数据以 KF8 记录为准。
    if header.version < 8 {
        if let Some(boundary) = header.boundary {
            if let Some(kf8) = parse_mobi_header(&bytes, &offsets, boundary as usize) {
                header = kf8;
            }
        }
    }

    let cover = header.cover_offset.and_then(|offset| {
        let record_index = header.resource_start.checked_add(offset)? as usize;
        let record = bytes.get(*offsets.get(record_index)?..*offsets.get(record_index + 1)?)?;
        if record.starts_with(b"FONT") {
            return None;
        }
        let payload = if record.starts_with(b"VIDE") || record.starts_with(b"AUDI") {
            record.get(12..)?
        } else {
            record
        };
        if payload.is_empty() || payload.len() > 20 * 1024 * 1024 {
            return None;
        }
        Some((
            sniff_image_extension(payload)?.to_string(),
            payload.to_vec(),
        ))
    });

    Some(ExtraMetadata {
        title: header.title,
        author: header.author,
        language: header.language,
        cover,
    })
}

fn read_fb2_metadata(path: &Path, zipped: bool) -> Option<ExtraMetadata> {
    let text = if zipped {
        let file = fs::File::open(path).ok()?;
        let mut archive = zip::ZipArchive::new(file).ok()?;
        let index = (0..archive.len()).find(|index| {
            archive
                .by_index(*index)
                .map(|entry| entry.name().to_ascii_lowercase().ends_with(".fb2"))
                .unwrap_or(false)
        })?;
        let mut entry = archive.by_index(index).ok()?;
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes).ok()?;
        String::from_utf8_lossy(&bytes).into_owned()
    } else {
        String::from_utf8_lossy(&fs::read(path).ok()?).into_owned()
    };
    let document = roxmltree::Document::parse(&text).ok()?;
    let title_info = document
        .descendants()
        .find(|node| node.has_tag_name("title-info"))?;
    let text_of = |tag: &str| {
        title_info
            .descendants()
            .find(|node| node.has_tag_name(tag))
            .and_then(|node| node.text())
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    };
    let title = text_of("book-title");
    let language = text_of("lang");
    let author = title_info
        .descendants()
        .find(|node| node.has_tag_name("author"))
        .and_then(|node| {
            let name = ["first-name", "middle-name", "last-name"]
                .iter()
                .filter_map(|tag| {
                    node.children()
                        .find(|child| child.has_tag_name(*tag))
                        .and_then(|child| child.text())
                        .map(|value| value.trim().to_string())
                        .filter(|value| !value.is_empty())
                })
                .collect::<Vec<_>>()
                .join(" ");
            if !name.is_empty() {
                return Some(name);
            }
            node.children()
                .find(|child| child.has_tag_name("nickname"))
                .and_then(|child| child.text())
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
        });
    Some(ExtraMetadata {
        title,
        author,
        language,
        cover: read_fb2_cover(&document),
    })
}

/// FB2 封面是内嵌 base64：`<coverpage>` 指向 `<binary id="...">`。
fn read_fb2_cover(document: &roxmltree::Document) -> Option<(String, Vec<u8>)> {
    let href = document
        .descendants()
        .find(|node| node.has_tag_name("coverpage"))?
        .descendants()
        .find(|node| node.has_tag_name("image"))?
        .attributes()
        .find(|attribute| attribute.name() == "href")?
        .value()
        .trim()
        .trim_start_matches('#')
        .to_string();
    if href.is_empty() {
        return None;
    }
    let binary = document
        .descendants()
        .find(|node| node.has_tag_name("binary") && node.attribute("id") == Some(href.as_str()))?;
    let encoded = binary.text().unwrap_or_default();
    if encoded.len() > 28 * 1024 * 1024 {
        return None;
    }
    let compact = encoded
        .chars()
        .filter(|character| !character.is_whitespace())
        .collect::<String>();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(compact)
        .ok()?;
    if bytes.is_empty() || bytes.len() > 20 * 1024 * 1024 {
        return None;
    }
    let extension = binary
        .attribute("content-type")
        .and_then(image_extension_from_mime)
        .or_else(|| sniff_image_extension(&bytes))
        .unwrap_or("jpg");
    Some((extension.to_string(), bytes))
}

fn natural_key(name: &str) -> String {
    let mut key = String::new();
    let mut digits = String::new();
    for ch in name.to_ascii_lowercase().chars() {
        if ch.is_ascii_digit() {
            digits.push(ch);
            continue;
        }
        if !digits.is_empty() {
            key.push_str(&format!("{digits:0>12}"));
            digits.clear();
        }
        key.push(ch);
    }
    if !digits.is_empty() {
        key.push_str(&format!("{digits:0>12}"));
    }
    key
}

fn read_cbz_cover(path: &Path) -> Option<(String, Vec<u8>)> {
    const IMAGE_EXTENSIONS: [&str; 8] = ["jpg", "jpeg", "png", "gif", "bmp", "webp", "svg", "avif"];
    let file = fs::File::open(path).ok()?;
    let mut archive = zip::ZipArchive::new(file).ok()?;
    let mut candidates: Vec<(String, String, usize)> = Vec::new();
    for index in 0..archive.len() {
        let entry = archive.by_index(index).ok()?;
        if !entry.is_file() {
            continue;
        }
        let name = entry.name().to_string();
        let extension = name
            .rsplit_once('.')
            .map(|(_, value)| value.to_ascii_lowercase());
        if let Some(extension) = extension {
            if IMAGE_EXTENSIONS.contains(&extension.as_str()) {
                candidates.push((natural_key(&name), extension, index));
            }
        }
    }
    candidates.sort_by(|left, right| left.0.cmp(&right.0));
    let (_, extension, index) = candidates.first()?.clone();
    let entry = archive.by_index(index).ok()?;
    let mut bytes = Vec::new();
    entry.take(20 * 1024 * 1024).read_to_end(&mut bytes).ok()?;
    if bytes.is_empty() {
        return None;
    }
    Some((extension, bytes))
}

#[cfg(test)]
mod long_tail_tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn natural_key_orders_numbered_entries() {
        assert!(natural_key("page2.jpg") < natural_key("page10.jpg"));
        assert!(natural_key("Page10.jpg") < natural_key("page11.jpg"));
        assert_eq!(natural_key("a01"), "a000000000001");
    }

    #[test]
    fn reads_fb2_title_author_and_language() {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0">
  <description><title-info>
    <book-title>测试书名</book-title>
    <author><first-name>刘</first-name><last-name>慈欣</last-name></author>
    <lang>zh</lang>
  </title-info></description>
  <body><section><p>正文</p></section></body>
</FictionBook>"#;
        let path = temp_long_tail_file("fb2");
        std::fs::File::create(&path)
            .unwrap()
            .write_all(xml.as_bytes())
            .unwrap();
        let meta = read_fb2_metadata(&path, false).expect("fb2 metadata");
        let _ = std::fs::remove_file(&path);
        assert_eq!(meta.title.as_deref(), Some("测试书名"));
        assert_eq!(meta.author.as_deref(), Some("刘 慈欣"));
        assert_eq!(meta.language.as_deref(), Some("zh"));
        assert!(meta.cover.is_none());
    }

    #[test]
    fn reads_fb2_embedded_cover() {
        let png = [0x89u8, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n', 1, 2, 3];
        let encoded = base64::engine::general_purpose::STANDARD.encode(png);
        let xml = format!(
            r##"<?xml version="1.0" encoding="utf-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">
  <description><title-info><book-title>带封面</book-title></title-info></description>
  <body><section><p>正文</p></section></body>
  <coverpage><image l:href="#cover.png"/></coverpage>
  <binary id="cover.png" content-type="image/png">{encoded}</binary>
</FictionBook>"##
        );
        let path = temp_long_tail_file("fb2");
        std::fs::File::create(&path)
            .unwrap()
            .write_all(xml.as_bytes())
            .unwrap();
        let meta = read_fb2_metadata(&path, false).expect("fb2 metadata");
        let _ = std::fs::remove_file(&path);
        let (extension, bytes) = meta.cover.expect("fb2 cover");
        assert_eq!(extension, "png");
        assert_eq!(bytes, png);
    }

    #[test]
    fn reads_mobi_exth_metadata_and_cover() {
        let cover = vec![0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, b'J', b'F', b'I', b'F'];
        let bytes = build_mobi("测试书名", "测试作者", "zh", &cover);
        let path = temp_long_tail_file("mobi");
        std::fs::write(&path, &bytes).unwrap();
        let meta = read_mobi_metadata(&path).expect("mobi metadata");
        let _ = std::fs::remove_file(&path);
        assert_eq!(meta.title.as_deref(), Some("测试书名"));
        assert_eq!(meta.author.as_deref(), Some("测试作者"));
        assert_eq!(meta.language.as_deref(), Some("zh"));
        let (extension, cover_bytes) = meta.cover.expect("mobi cover");
        assert_eq!(extension, "jpg");
        assert_eq!(cover_bytes, cover);
    }

    #[test]
    fn reads_kf8_header_for_dual_format_azw3() {
        let cover = vec![0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n', 9, 9];
        let mobi6 = build_mobi_record(&MobiRecordSpec {
            version: 6,
            boundary: Some(1),
            resource_start: 1,
            title: "旧版书名",
            author: "旧版作者",
            language: "en",
            cover_offset: None,
        });
        let kf8 = build_mobi_record(&MobiRecordSpec {
            version: 8,
            boundary: None,
            resource_start: 2,
            title: "新版书名",
            author: "新版作者",
            language: "zh",
            cover_offset: Some(0),
        });
        let bytes = assemble_pdb(&[mobi6, kf8, cover.clone()]);
        let path = temp_long_tail_file("azw3");
        std::fs::write(&path, &bytes).unwrap();
        let meta = read_mobi_metadata(&path).expect("azw3 metadata");
        let _ = std::fs::remove_file(&path);
        assert_eq!(meta.title.as_deref(), Some("新版书名"));
        assert_eq!(meta.author.as_deref(), Some("新版作者"));
        assert_eq!(meta.language.as_deref(), Some("zh"));
        let (extension, cover_bytes) = meta.cover.expect("kf8 cover");
        assert_eq!(extension, "png");
        assert_eq!(cover_bytes, cover);
    }

    #[test]
    fn sniffs_common_cover_formats() {
        assert_eq!(sniff_image_extension(&[0xff, 0xd8, 0xff]), Some("jpg"));
        assert_eq!(sniff_image_extension(b"\x89PNG\r\n\x1a\n"), Some("png"));
        assert_eq!(sniff_image_extension(b"GIF89a"), Some("gif"));
        assert_eq!(sniff_image_extension(b"RIFF0000WEBP"), Some("webp"));
        assert_eq!(sniff_image_extension(b"BM0000"), Some("bmp"));
        assert_eq!(sniff_image_extension(b"not-an-image"), None);
    }

    fn temp_long_tail_file(extension: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "glossa-long-tail-{}-{}.{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            extension
        ))
    }

    fn put_u32(bytes: &mut [u8], at: usize, value: u32) {
        bytes[at..at + 4].copy_from_slice(&value.to_be_bytes());
    }

    fn put_u16(bytes: &mut [u8], at: usize, value: u16) {
        bytes[at..at + 2].copy_from_slice(&value.to_be_bytes());
    }

    struct MobiRecordSpec<'a> {
        version: u32,
        boundary: Option<u32>,
        resource_start: u32,
        title: &'a str,
        author: &'a str,
        language: &'a str,
        cover_offset: Option<u32>,
    }

    /// 手工拼一条最小 MOBI/KF8 头记录：MOBI 头 + EXTH + 书名。
    fn build_mobi_record(spec: &MobiRecordSpec) -> Vec<u8> {
        const MOBI_HEADER_LENGTH: usize = 232;
        let mut record = vec![0u8; 16 + MOBI_HEADER_LENGTH];
        record[16..20].copy_from_slice(b"MOBI");
        put_u32(&mut record, 16 + 4, MOBI_HEADER_LENGTH as u32);
        put_u32(&mut record, 16 + 12, 65001);
        put_u32(&mut record, 16 + 20, spec.version);
        put_u32(&mut record, 16 + 92, spec.resource_start);
        put_u32(&mut record, 16 + 112, 0x40);

        let mut exth = vec![0u8; 12];
        exth[0..4].copy_from_slice(b"EXTH");
        let mut count = 0u32;
        let mut push_record = |record_type: u32, data: &[u8]| {
            exth.extend_from_slice(&record_type.to_be_bytes());
            exth.extend_from_slice(&((data.len() + 8) as u32).to_be_bytes());
            exth.extend_from_slice(data);
            count += 1;
        };
        push_record(100, spec.author.as_bytes());
        push_record(503, spec.title.as_bytes());
        push_record(524, spec.language.as_bytes());
        if let Some(offset) = spec.cover_offset {
            push_record(201, &offset.to_be_bytes());
        }
        if let Some(boundary) = spec.boundary {
            push_record(121, &boundary.to_be_bytes());
        }
        let exth_length = exth.len() as u32;
        exth[4..8].copy_from_slice(&exth_length.to_be_bytes());
        exth[8..12].copy_from_slice(&count.to_be_bytes());
        record.extend_from_slice(&exth);

        let title_offset = record.len() as u32;
        record.extend_from_slice(spec.title.as_bytes());
        put_u32(&mut record, 16 + 68, title_offset);
        put_u32(&mut record, 16 + 72, spec.title.len() as u32);
        record
    }

    fn assemble_pdb(records: &[Vec<u8>]) -> Vec<u8> {
        let list_start = 78;
        let data_start = list_start + (records.len() + 1) * 8;
        let mut out = vec![0u8; data_start];
        out[0..4].copy_from_slice(b"test");
        out[60..64].copy_from_slice(b"BOOK");
        out[64..68].copy_from_slice(b"MOBI");
        put_u16(&mut out, 76, records.len() as u16);
        let mut cursor = data_start as u32;
        for (index, record) in records.iter().enumerate() {
            put_u32(&mut out, list_start + index * 8, cursor);
            cursor += record.len() as u32;
        }
        put_u32(&mut out, list_start + records.len() * 8, cursor);
        for record in records {
            out.extend_from_slice(record);
        }
        out
    }

    /// 普通 MOBI：PalmDB 头 + MOBI6 头 + 一条正文记录 + 一条封面记录。
    fn build_mobi(title: &str, author: &str, language: &str, cover: &[u8]) -> Vec<u8> {
        let record = build_mobi_record(&MobiRecordSpec {
            version: 6,
            boundary: None,
            resource_start: 2,
            title,
            author,
            language,
            cover_offset: Some(0),
        });
        assemble_pdb(&[record, b"body".to_vec(), cover.to_vec()])
    }
}
