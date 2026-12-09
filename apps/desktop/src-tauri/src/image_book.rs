use crate::{db, now_millis, sha256_file, AppState};
use image::codecs::jpeg::JpegEncoder;
use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::cmp::Ordering;
use std::fs::{self, File};
use std::io::{BufReader, BufWriter, ErrorKind, Write};
use std::path::{Path, PathBuf};

const MAX_IMAGES: usize = 500;
const MAX_IMAGE_BYTES: u64 = 50 * 1024 * 1024;
const MAX_TOTAL_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_PDF_BYTES: u64 = 512 * 1024 * 1024;
const MAX_LONG_EDGE: u32 = 2400;
const COVER_LONG_EDGE: u32 = 480;
const PAGE_LONG_EDGE: f64 = 842.0;
const JPEG_QUALITY: u8 = 85;
const MAX_FOLDER_DEPTH: usize = 3;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImageBookSource {
    pub name: String,
    pub sha256: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImageBookManifest {
    pub version: u32,
    pub created_at: i64,
    pub page_count: usize,
    pub sources: Vec<ImageBookSource>,
}

struct SourceImage {
    path: PathBuf,
    sha256: String,
    bytes: u64,
    name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageFileEntry {
    pub path: String,
    pub modified: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub captured_at: Option<String>,
}

struct PreparedImage {
    jpeg: Vec<u8>,
    width: u32,
    height: u32,
}

struct PdfWriter {
    out: BufWriter<File>,
    offsets: Vec<u64>,
    written: u64,
}

impl PdfWriter {
    fn new(file: File, objects: usize) -> Self {
        Self {
            out: BufWriter::new(file),
            offsets: vec![0; objects + 1],
            written: 0,
        }
    }

    fn begin_object(&mut self, id: usize) -> Result<(), String> {
        self.offsets[id] = self.written;
        write!(self, "{id} 0 obj\n").map_err(|error| error.to_string())
    }

    fn end_object(&mut self) -> Result<(), String> {
        write!(self, "endobj\n").map_err(|error| error.to_string())
    }

    fn finish(&mut self, root: usize, info: usize, size: usize) -> Result<(), String> {
        let xref_offset = self.written;
        write!(self, "xref\n0 {size}\n0000000000 65535 f \n").map_err(|error| error.to_string())?;
        for id in 1..size {
            let offset = self.offsets[id];
            write!(self, "{offset:010} 00000 n \n").map_err(|error| error.to_string())?;
        }
        write!(
            self,
            "trailer\n<< /Size {size} /Root {root} 0 R /Info {info} 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n"
        )
        .map_err(|error| error.to_string())?;
        self.flush().map_err(|error| error.to_string())
    }
}

impl Write for PdfWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if self.written.saturating_add(buf.len() as u64) > MAX_PDF_BYTES {
            return Err(std::io::Error::new(
                ErrorKind::Other,
                "生成的 PDF 超过 512MB，请减少图片数量",
            ));
        }
        self.out.write_all(buf)?;
        self.written += buf.len() as u64;
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.out.flush()
    }
}

pub fn sidecar_name(id: &str) -> String {
    crate::origin::file_name(id)
}

fn image_extension(path: &Path) -> Option<&'static str> {
    match path
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("jpg") | Some("jpeg") => Some("jpg"),
        Some("png") => Some("png"),
        Some("webp") => Some("webp"),
        Some("heic") | Some("heif") => Some("heic"),
        _ => None,
    }
}

fn image_format(path: &Path) -> Option<ImageFormat> {
    match image_extension(path)? {
        "jpg" => Some(ImageFormat::Jpeg),
        "png" => Some(ImageFormat::Png),
        "webp" => Some(ImageFormat::WebP),
        _ => None,
    }
}

/// 实际格式以文件头魔数为准，扩展名只在魔数无法识别时兜底。
/// 扩展名与内容不一致的文件（例如 PNG 被命名为 .jpg）之前会直接解码失败。
fn sniff_image_format(bytes: &[u8], path: &Path) -> Result<ImageFormat, String> {
    match image::guess_format(bytes) {
        Ok(format @ (ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP)) => Ok(format),
        Ok(_) => Err("不支持的图片格式".to_string()),
        Err(_) => image_format(path).ok_or_else(|| "不支持的图片格式".to_string()),
    }
}

pub fn is_supported_image(path: &Path) -> bool {
    image_extension(path).is_some()
}

fn is_heif(bytes: &[u8]) -> bool {
    bytes.get(4..8) == Some(b"ftyp")
        && bytes.get(8..bytes.len().min(64)).is_some_and(|brands| {
            brands.chunks_exact(4).any(|brand| {
                matches!(
                    brand,
                    b"heic" | b"heix" | b"hevc" | b"hevx" | b"mif1" | b"msf1"
                )
            })
        })
}

fn decode_heif(bytes: &[u8]) -> Result<DynamicImage, String> {
    let temporary = tempfile::tempdir().map_err(|error| error.to_string())?;
    let source = temporary.path().join("source.heic");
    let output = temporary.path().join("decoded.png");
    fs::write(&source, bytes).map_err(|error| error.to_string())?;
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = std::process::Command::new("/usr/bin/sips");
        command
            .args(["-s", "format", "png"])
            .arg(&source)
            .arg("--out")
            .arg(&output);
        command
    };
    #[cfg(not(target_os = "macos"))]
    let mut command = {
        let mut command = crate::doc_import::conversion::converter("magick", "ImageMagick")
            .map_err(|_| "读取 HEIC 图片需要安装支持 HEIC 的 ImageMagick".to_string())?;
        command.arg(&source).arg("-auto-orient").arg(&output);
        command
    };
    let result = command
        .output()
        .map_err(|error| format!("读取 HEIC 图片失败：{error}"))?;
    if !result.status.success() {
        return Err(format!(
            "读取 HEIC 图片失败：{}",
            String::from_utf8_lossy(&result.stderr).trim()
        ));
    }
    image::open(output).map_err(|error| format!("无法解码 HEIC 图片：{error}"))
}

fn natural_cmp(a: &str, b: &str) -> Ordering {
    let a = a.to_lowercase();
    let b = b.to_lowercase();
    let (a, b) = (a.as_bytes(), b.as_bytes());
    let (mut ia, mut ib) = (0, 0);
    while ia < a.len() && ib < b.len() {
        if a[ia].is_ascii_digit() && b[ib].is_ascii_digit() {
            let start_a = ia;
            while ia < a.len() && a[ia].is_ascii_digit() {
                ia += 1;
            }
            let start_b = ib;
            while ib < b.len() && b[ib].is_ascii_digit() {
                ib += 1;
            }
            let num_a = std::str::from_utf8(&a[start_a..ia]).unwrap_or("0");
            let num_b = std::str::from_utf8(&b[start_b..ib]).unwrap_or("0");
            let trimmed_a = num_a.trim_start_matches('0');
            let trimmed_b = num_b.trim_start_matches('0');
            let order = trimmed_a
                .len()
                .cmp(&trimmed_b.len())
                .then_with(|| trimmed_a.cmp(trimmed_b));
            if order != Ordering::Equal {
                return order;
            }
            continue;
        }
        let order = a[ia].cmp(&b[ib]);
        if order != Ordering::Equal {
            return order;
        }
        ia += 1;
        ib += 1;
    }
    a.len().cmp(&b.len())
}

fn collect_images(dir: &Path, depth: usize, output: &mut Vec<PathBuf>) -> Result<(), String> {
    if depth > MAX_FOLDER_DEPTH {
        return Ok(());
    }
    let mut entries: Vec<PathBuf> = fs::read_dir(dir)
        .map_err(|error| format!("读取文件夹失败：{error}"))?
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .map(|name| !name.starts_with('.'))
                .unwrap_or(false)
        })
        .collect();
    entries.sort_by(|a, b| natural_cmp(&a.to_string_lossy(), &b.to_string_lossy()));

    for path in entries {
        if output.len() > MAX_IMAGES {
            return Err(format!("图片超过 {MAX_IMAGES} 张，请分批导入"));
        }
        if path.is_dir() {
            collect_images(&path, depth + 1, output)?;
        } else if is_supported_image(&path) {
            output.push(path);
        }
    }
    Ok(())
}

pub fn list_images(root: &Path) -> Result<Vec<PathBuf>, String> {
    if !root.is_dir() {
        return Err("请选择一个文件夹".to_string());
    }
    let mut images = Vec::new();
    collect_images(root, 0, &mut images)?;
    if images.is_empty() {
        return Err("文件夹里没有 JPG、PNG、WebP 或 HEIC 图片".to_string());
    }
    if images.len() > MAX_IMAGES {
        return Err(format!("图片超过 {MAX_IMAGES} 张，请分批导入"));
    }
    Ok(images)
}

fn image_entry(path: &Path) -> ImageFileEntry {
    let modified = fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0);
    ImageFileEntry {
        path: path.to_string_lossy().to_string(),
        modified,
        captured_at: exif_capture_time(path),
    }
}

fn exif_capture_time(path: &Path) -> Option<String> {
    let file = File::open(path).ok()?;
    if file.metadata().ok()?.len() > MAX_IMAGE_BYTES {
        return None;
    }
    let metadata = exif::Reader::new()
        .read_from_container(&mut BufReader::new(file))
        .ok()?;
    let ascii = |tag| match &metadata.get_field(tag, exif::In::PRIMARY)?.value {
        exif::Value::Ascii(values) => values.first().map(Vec::as_slice),
        _ => None,
    };
    let mut timestamp = exif::DateTime::from_ascii(ascii(exif::Tag::DateTimeOriginal)?).ok()?;
    if let Some(subseconds) = ascii(exif::Tag::SubSecTimeOriginal) {
        let _ = timestamp.parse_subsec(subseconds);
    }
    if let Some(offset) = ascii(exif::Tag::OffsetTimeOriginal) {
        let _ = timestamp.parse_offset(offset);
    }
    let zone = timestamp.offset.map_or_else(String::new, |offset| {
        let sign = if offset < 0 { '-' } else { '+' };
        let minutes = offset.unsigned_abs();
        format!("{sign}{:02}:{:02}", minutes / 60, minutes % 60)
    });
    Some(format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}{zone}",
        timestamp.year,
        timestamp.month,
        timestamp.day,
        timestamp.hour,
        timestamp.minute,
        timestamp.second,
        timestamp.nanosecond.unwrap_or(0) / 1_000_000,
    ))
}

pub fn list_images_with_meta(root: &Path) -> Result<Vec<ImageFileEntry>, String> {
    Ok(list_images(root)?
        .iter()
        .map(|path| image_entry(path))
        .collect())
}

/// 返回给定图片的修改时间和 EXIF 拍摄时间，供文件选择器排序。
pub fn stat_images(paths: &[String]) -> Vec<ImageFileEntry> {
    paths
        .iter()
        .filter(|path| is_supported_image(Path::new(path)))
        .map(|path| image_entry(Path::new(path)))
        .collect()
}

/// 读取 JPEG APP1 里的 EXIF Orientation，失败时按 1（不旋转）处理。
fn jpeg_orientation(bytes: &[u8]) -> u8 {
    if bytes.len() < 4 || bytes[0] != 0xff || bytes[1] != 0xd8 {
        return 1;
    }
    let mut index = 2usize;
    while index + 4 <= bytes.len() {
        if bytes[index] != 0xff {
            break;
        }
        let marker = bytes[index + 1];
        if marker == 0xda || marker == 0xd9 {
            break;
        }
        let length = u16::from_be_bytes([bytes[index + 2], bytes[index + 3]]) as usize;
        if length < 2 || index + 2 + length > bytes.len() {
            break;
        }
        if marker == 0xe1 && length >= 8 && &bytes[index + 4..index + 8] == b"Exif\0\0" {
            return parse_tiff_orientation(&bytes[index + 10..index + 2 + length]);
        }
        index += 2 + length;
    }
    1
}

fn parse_tiff_orientation(tiff: &[u8]) -> u8 {
    if tiff.len() < 8 {
        return 1;
    }
    let little = match &tiff[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return 1,
    };
    let read_u16 = |offset: usize| -> Option<u16> {
        let chunk = tiff.get(offset..offset + 2)?;
        Some(if little {
            u16::from_le_bytes([chunk[0], chunk[1]])
        } else {
            u16::from_be_bytes([chunk[0], chunk[1]])
        })
    };
    let read_u32 = |offset: usize| -> Option<u32> {
        let chunk = tiff.get(offset..offset + 4)?;
        Some(if little {
            u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]])
        } else {
            u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]])
        })
    };
    if read_u16(2) != Some(42) {
        return 1;
    }
    let Some(ifd) = read_u32(4).map(|value| value as usize) else {
        return 1;
    };
    let Some(count) = read_u16(ifd) else {
        return 1;
    };
    for entry in 0..count as usize {
        let offset = ifd + 2 + entry * 12;
        let Some(tag) = read_u16(offset) else {
            break;
        };
        if tag != 0x0112 {
            continue;
        }
        let Some(value) = read_u16(offset + 8) else {
            break;
        };
        return if (1..=8).contains(&value) {
            value as u8
        } else {
            1
        };
    }
    1
}

fn apply_orientation(image: DynamicImage, orientation: u8) -> DynamicImage {
    match orientation {
        2 => image.fliph(),
        3 => image.rotate180(),
        4 => image.flipv(),
        5 => image.rotate90().fliph(),
        6 => image.rotate90(),
        7 => image.rotate90().flipv(),
        8 => image.rotate270(),
        _ => image,
    }
}

fn fit_long_edge(width: u32, height: u32, max_edge: u32) -> (u32, u32) {
    let long = width.max(height);
    if long <= max_edge || long == 0 {
        return (width.max(1), height.max(1));
    }
    let scale = max_edge as f64 / long as f64;
    (
        ((width as f64 * scale).round() as u32).max(1),
        ((height as f64 * scale).round() as u32).max(1),
    )
}

fn flatten_to_rgb(image: DynamicImage) -> image::RgbImage {
    let width = image.width();
    let height = image.height();
    if !image.color().has_alpha() {
        return image.to_rgb8();
    }
    let rgba = image.to_rgba8();
    let mut canvas = RgbaImage::from_pixel(width, height, Rgba([255, 255, 255, 255]));
    image::imageops::overlay(&mut canvas, &rgba, 0, 0);
    DynamicImage::ImageRgba8(canvas).to_rgb8()
}

fn prepare_image(path: &Path, max_edge: u32) -> Result<PreparedImage, String> {
    let bytes = fs::read(path).map_err(|error| format!("读取图片失败：{error}"))?;
    let oriented = if is_heif(&bytes) {
        decode_heif(&bytes)?
    } else {
        let format = sniff_image_format(&bytes, path)?;
        let decoded = image::load_from_memory_with_format(&bytes, format)
            .map_err(|error| format!("无法解码图片：{error}"))?;
        if format == ImageFormat::Jpeg {
            apply_orientation(decoded, jpeg_orientation(&bytes))
        } else {
            decoded
        }
    };
    let mut rgb = flatten_to_rgb(oriented);
    let (width, height) = fit_long_edge(rgb.width(), rgb.height(), max_edge);
    if (width, height) != (rgb.width(), rgb.height()) {
        rgb = image::imageops::resize(&rgb, width, height, image::imageops::FilterType::Lanczos3);
    }
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, JPEG_QUALITY)
        .encode_image(&rgb)
        .map_err(|error| format!("编码图片失败：{error}"))?;
    Ok(PreparedImage {
        jpeg,
        width: rgb.width(),
        height: rgb.height(),
    })
}

fn page_size(width: u32, height: u32) -> (f64, f64) {
    let long = width.max(height).max(1) as f64;
    let scale = PAGE_LONG_EDGE / long;
    (width as f64 * scale, height as f64 * scale)
}

fn pdf_text(value: &str) -> String {
    if value.is_ascii() {
        let escaped = value
            .replace('\\', "\\\\")
            .replace('(', "\\(")
            .replace(')', "\\)");
        format!("({escaped})")
    } else {
        let mut hex = String::from("<FEFF");
        for unit in value.encode_utf16() {
            hex.push_str(&format!("{unit:04X}"));
        }
        hex.push('>');
        hex
    }
}

fn write_pdf(destination: &Path, sources: &[SourceImage], title: &str) -> Result<usize, String> {
    let file = File::create(destination).map_err(|error| format!("创建 PDF 失败：{error}"))?;
    let page_count = sources.len();
    let objects = 3 + page_count * 3;
    let mut pdf = PdfWriter::new(file, objects);

    pdf.write_all(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n")
        .map_err(|error| error.to_string())?;

    pdf.begin_object(1)?;
    write!(pdf, "<< /Type /Catalog /Pages 2 0 R >>\n").map_err(|e| e.to_string())?;
    pdf.end_object()?;

    pdf.begin_object(2)?;
    write!(pdf, "<< /Type /Pages /Count {page_count} /Kids [").map_err(|e| e.to_string())?;
    for index in 0..page_count {
        write!(pdf, "{} 0 R ", 4 + index * 3).map_err(|e| e.to_string())?;
    }
    write!(pdf, "] >>\n").map_err(|e| e.to_string())?;
    pdf.end_object()?;

    pdf.begin_object(3)?;
    write!(pdf, "<< /Title {} /Producer (Glossa) >>\n", pdf_text(title))
        .map_err(|e| e.to_string())?;
    pdf.end_object()?;

    for (index, source) in sources.iter().enumerate() {
        let prepared = prepare_image(&source.path, MAX_LONG_EDGE)
            .map_err(|error| format!("{}：{error}", source.name))?;
        let page_id = 4 + index * 3;
        let content_id = page_id + 1;
        let image_id = page_id + 2;
        let (width, height) = page_size(prepared.width, prepared.height);

        pdf.begin_object(page_id)?;
        write!(
            pdf,
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width:.2} {height:.2}] \
             /Resources << /XObject << /Im0 {image_id} 0 R >> >> /Contents {content_id} 0 R >>\n"
        )
        .map_err(|e| e.to_string())?;
        pdf.end_object()?;

        let content = format!("q\n{width:.2} 0 0 {height:.2} 0 0 cm\n/Im0 Do\nQ\n");
        pdf.begin_object(content_id)?;
        write!(pdf, "<< /Length {} >>\nstream\n", content.len()).map_err(|e| e.to_string())?;
        pdf.write_all(content.as_bytes())
            .map_err(|e| e.to_string())?;
        write!(pdf, "\nendstream\n").map_err(|e| e.to_string())?;
        pdf.end_object()?;

        pdf.begin_object(image_id)?;
        write!(
            pdf,
            "<< /Type /XObject /Subtype /Image /Width {} /Height {} \
             /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>\nstream\n",
            prepared.width,
            prepared.height,
            prepared.jpeg.len()
        )
        .map_err(|e| e.to_string())?;
        pdf.write_all(&prepared.jpeg).map_err(|e| e.to_string())?;
        write!(pdf, "\nendstream\n").map_err(|e| e.to_string())?;
        pdf.end_object()?;
    }

    pdf.finish(1, 3, objects + 1)?;
    Ok(page_count)
}

#[cfg(feature = "conversion-cli")]
pub(crate) fn export_folder_pdf(
    folder: &Path,
    destination: &Path,
    title: &str,
) -> Result<usize, String> {
    let paths = list_images(folder)?
        .into_iter()
        .map(|path| {
            path.into_os_string()
                .into_string()
                .map_err(|_| "图片路径无效".to_string())
        })
        .collect::<Result<Vec<_>, _>>()?;
    let sources = validate_sources(&paths)?;
    let parent = destination.parent().ok_or("输出目录无效")?;
    let pending = tempfile::NamedTempFile::new_in(parent).map_err(|error| error.to_string())?;
    let pages = write_pdf(pending.path(), &sources, title)?;
    pending
        .persist_noclobber(destination)
        .map_err(|error| error.to_string())?;
    Ok(pages)
}

fn validate_sources(paths: &[String]) -> Result<Vec<SourceImage>, String> {
    if paths.is_empty() {
        return Err("请先选择图片".to_string());
    }
    if paths.len() > MAX_IMAGES {
        return Err(format!("图片超过 {MAX_IMAGES} 张，请分批导入"));
    }
    let mut sources = Vec::with_capacity(paths.len());
    let mut total = 0u64;
    let mut seen = std::collections::HashSet::new();
    for raw in paths {
        let path = PathBuf::from(raw);
        if !is_supported_image(&path) {
            return Err(format!(
                "{}：只支持 JPG、PNG、WebP 与 HEIC 图片",
                path.file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or("图片")
            ));
        }
        let canonical =
            fs::canonicalize(&path).map_err(|error| format!("无法读取图片：{error}"))?;
        if !seen.insert(canonical.clone()) {
            continue;
        }
        let metadata =
            fs::metadata(&canonical).map_err(|error| format!("无法读取图片：{error}"))?;
        if !metadata.is_file() {
            return Err("请选择图片文件".to_string());
        }
        if metadata.len() == 0 {
            return Err(format!(
                "{}：图片是空文件",
                canonical
                    .file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or("图片")
            ));
        }
        if metadata.len() > MAX_IMAGE_BYTES {
            return Err(format!(
                "{}：单张图片超过 50MB",
                canonical
                    .file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or("图片")
            ));
        }
        total = total.saturating_add(metadata.len());
        if total > MAX_TOTAL_BYTES {
            return Err("图片总大小超过 1GB，请分批导入".to_string());
        }
        let name = canonical
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("图片")
            .to_string();
        sources.push(SourceImage {
            sha256: sha256_file(&canonical)?,
            bytes: metadata.len(),
            path: canonical,
            name,
        });
    }
    if sources.is_empty() {
        return Err("请先选择图片".to_string());
    }
    Ok(sources)
}

fn collection_hash(sources: &[SourceImage]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"glossa-image-book-pages-v1\0");
    for source in sources {
        hasher.update(source.sha256.as_bytes());
    }
    hex::encode(hasher.finalize())
}

fn legacy_collection_hash(sources: &[SourceImage]) -> String {
    let mut hashes: Vec<&str> = sources
        .iter()
        .map(|source| source.sha256.as_str())
        .collect();
    hashes.sort_unstable();
    let mut hasher = Sha256::new();
    for hash in hashes {
        hasher.update(hash.as_bytes());
    }
    hex::encode(hasher.finalize())
}

fn default_title(sources: &[SourceImage]) -> String {
    let stem = sources[0]
        .path
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("图片书");
    if sources.len() == 1 {
        stem.to_string()
    } else {
        format!("{stem}（{} 页）", sources.len())
    }
}

fn write_manifest(path: &Path, sources: &[SourceImage]) -> Result<(), String> {
    let manifest = ImageBookManifest {
        version: 1,
        created_at: now_millis(),
        page_count: sources.len(),
        sources: sources
            .iter()
            .map(|source| ImageBookSource {
                name: source.name.clone(),
                sha256: source.sha256.clone(),
                bytes: source.bytes,
            })
            .collect(),
    };
    let detail =
        serde_json::to_value(&manifest).map_err(|error| format!("写入图片书信息失败：{error}"))?;
    crate::origin::write(path, "image-book", manifest.created_at, detail)
}

fn write_cover(path: &Path, source: &SourceImage) -> Result<(), String> {
    let prepared = prepare_image(&source.path, COVER_LONG_EDGE)
        .map_err(|error| format!("生成封面失败：{error}"))?;
    fs::write(path, prepared.jpeg).map_err(|error| format!("保存封面失败：{error}"))
}

pub fn import(
    state: &AppState,
    paths: Vec<String>,
    title: Option<String>,
) -> Result<db::Book, String> {
    let sources = validate_sources(&paths)?;
    let id = collection_hash(&sources);

    {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        if let Some(existing) = db::find_by_hash(&conn, &id)? {
            return db::get_book(&conn, &existing)?.ok_or_else(|| "重复书籍记录缺失".to_string());
        }
        // Reuse older imports only when their manifest confirms the requested page order.
        let legacy_id = legacy_collection_hash(&sources);
        if let Some(manifest) = read_manifest(&state.books_dir, &legacy_id)? {
            let saved_order = manifest.sources.iter().map(|source| &source.sha256);
            let requested_order = sources.iter().map(|source| &source.sha256);
            if saved_order.eq(requested_order) {
                if let Some(existing) = db::find_by_hash(&conn, &legacy_id)? {
                    return db::get_book(&conn, &existing)?
                        .ok_or_else(|| "重复书籍记录缺失".to_string());
                }
            }
        }
    }

    let file_name = format!("{id}.pdf");
    let sidecar = sidecar_name(&id);
    let destination = state.books_dir.join(&file_name);
    let staging = state.books_dir.join(format!("{file_name}.part"));
    let staging_sidecar = state.books_dir.join(format!("{sidecar}.part"));
    let cover_name = format!("{id}.jpg");
    let cover_path = state.covers_dir.join(&cover_name);

    let title = title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| default_title(&sources))
        .chars()
        .take(300)
        .collect::<String>();

    let result = (|| -> Result<db::Book, String> {
        write_pdf(&staging, &sources, &title)?;
        write_manifest(&staging_sidecar, &sources)?;
        write_cover(&cover_path, &sources[0])?;

        fs::rename(&staging, &destination).map_err(|error| format!("保存图片书失败：{error}"))?;
        fs::rename(&staging_sidecar, state.books_dir.join(&sidecar))
            .map_err(|error| format!("保存图片书信息失败：{error}"))?;

        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        let new_book = db::NewBook {
            id: &id,
            title: &title,
            author: None,
            language: Some("zh"),
            format: "pdf",
            file_hash: &id,
            file_name: &file_name,
            cover_name: Some(&cover_name),
            created_at: now_millis(),
        };
        db::insert_book(&conn, &new_book).map_err(|error| error.to_string())
    })();

    if result.is_err() {
        let _ = fs::remove_file(&staging);
        let _ = fs::remove_file(&staging_sidecar);
        let _ = fs::remove_file(&destination);
        let _ = fs::remove_file(state.books_dir.join(&sidecar));
        let _ = fs::remove_file(&cover_path);
    }
    result
}

pub fn info(state: &AppState, id: &str) -> Result<Option<ImageBookManifest>, String> {
    {
        let conn = state.db.lock().map_err(|_| "数据库忙".to_string())?;
        if db::get_book(&conn, id)?.is_none() {
            return Ok(None);
        }
    }
    read_manifest(&state.books_dir, id)
}

fn read_manifest(books_dir: &Path, id: &str) -> Result<Option<ImageBookManifest>, String> {
    let path = books_dir.join(sidecar_name(id));
    if let Some(manifest) = crate::origin::read(&path)? {
        if manifest.origin != "image-book" {
            return Ok(None);
        }
        return Ok(serde_json::from_value(manifest.detail).ok());
    }
    // 兼容首版 `.imgbook.json`，下次导入后可逐步淘汰
    let legacy = books_dir.join(crate::origin::legacy_image_file_name(id));
    let bytes = match fs::read(&legacy) {
        Ok(bytes) => bytes,
        Err(_) => return Ok(None),
    };
    Ok(serde_json::from_slice(&bytes).ok())
}

pub fn thumbnail(path: &Path, max_edge: u32) -> Result<Vec<u8>, String> {
    let prepared = prepare_image(path, max_edge.clamp(64, 1024))?;
    Ok(prepared.jpeg)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn natural_order_sorts_numbers_by_value() {
        let mut names = vec!["page10.jpg", "page2.jpg", "Page1.jpg", "page02.jpg"];
        names.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(
            names,
            vec!["Page1.jpg", "page2.jpg", "page02.jpg", "page10.jpg"]
        );
    }

    #[test]
    fn image_entries_carry_modified_time() {
        let dir = std::env::temp_dir().join(format!("glossa-image-meta-{}", now_millis()));
        fs::create_dir_all(&dir).unwrap();
        let first = dir.join("a.jpg");
        let second = dir.join("b.png");
        fs::write(&first, b"x").unwrap();
        fs::write(&second, b"y").unwrap();

        let entries = list_images_with_meta(&dir).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].path, first.to_string_lossy());
        assert!(entries.iter().all(|entry| entry.modified > 0));

        let missing = dir.join("missing.jpg").to_string_lossy().to_string();
        let stats = stat_images(&[first.to_string_lossy().to_string(), missing]);
        assert_eq!(stats.len(), 2);
        assert!(stats[0].modified > 0);
        assert_eq!(stats[1].modified, 0);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn collection_hash_tracks_page_order() {
        let make = |hash: &str| SourceImage {
            path: PathBuf::from(format!("{hash}.jpg")),
            sha256: hash.to_string(),
            bytes: 1,
            name: format!("{hash}.jpg"),
        };
        let a = vec![make("aa"), make("bb")];
        let b = vec![make("bb"), make("aa")];
        assert_ne!(collection_hash(&a), collection_hash(&b));
        assert_eq!(legacy_collection_hash(&a), legacy_collection_hash(&b));
    }

    #[test]
    fn photo_metadata_uses_the_original_exif_timestamp() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("IMG_9.jpg");
        let tiff = b"II\x2a\0\x08\0\0\0\x01\0\x69\x87\x04\0\x01\0\0\0\x1a\0\0\0\0\0\0\0\x01\0\x03\x90\x02\0\x14\0\0\0\x2c\0\0\0\0\0\0\x002026:12:04 08:25:30\0";
        let length = (tiff.len() + 8) as u16;
        let mut jpeg = b"\xff\xd8\xff\xe1".to_vec();
        jpeg.extend_from_slice(&length.to_be_bytes());
        jpeg.extend_from_slice(b"Exif\0\0");
        jpeg.extend_from_slice(tiff);
        jpeg.extend_from_slice(b"\xff\xd9");
        fs::write(&path, jpeg).unwrap();
        let entry = image_entry(&path);
        assert_eq!(
            entry.captured_at.as_deref(),
            Some("2026-12-04T08:25:30.000")
        );
        assert!(entry.modified > 0);
    }

    #[test]
    fn import_keeps_the_preview_order_and_reuses_compatible_legacy_books() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let books_dir = root.join("books");
        let covers_dir = root.join("covers");
        fs::create_dir(&books_dir).unwrap();
        fs::create_dir(&covers_dir).unwrap();
        let first = root.join("IMG_9.jpg");
        let second = root.join("IMG_10.jpg");
        for (path, color) in [(&first, [255, 0, 0]), (&second, [0, 0, 255])] {
            image::RgbImage::from_pixel(12, 16, image::Rgb(color))
                .save(path)
                .unwrap();
        }
        let paths = [first, second].map(|path| path.to_str().unwrap().to_owned());
        let sources = validate_sources(&paths).unwrap();
        let legacy_id = legacy_collection_hash(&sources);
        let legacy_file_name = format!("{legacy_id}.pdf");
        write_pdf(&books_dir.join(&legacy_file_name), &sources, "原来的照片").unwrap();
        write_manifest(&books_dir.join(sidecar_name(&legacy_id)), &sources).unwrap();

        let db_path = root.join("glossa.sqlite3");
        let conn = db::open(&db_path).unwrap();
        let legacy = db::insert_book(
            &conn,
            &db::NewBook {
                id: &legacy_id,
                title: "原来的照片",
                author: None,
                language: None,
                format: "pdf",
                file_hash: &legacy_id,
                file_name: &legacy_file_name,
                cover_name: None,
                created_at: now_millis(),
            },
        )
        .unwrap();
        let state = AppState {
            db: std::sync::Mutex::new(conn),
            data_dir: root.to_owned(),
            db_path,
            books_dir,
            covers_dir,
            resource_dir: root.join("resources"),
            plugin_storage: std::sync::Mutex::new(()),
            plugin_data_gate: std::sync::RwLock::new(()),
        };
        assert_eq!(import(&state, paths.to_vec(), None).unwrap().id, legacy.id);
        let reversed = vec![paths[1].clone(), paths[0].clone()];
        let imported = import(&state, reversed.clone(), Some("重排的照片".into())).unwrap();
        assert_ne!(imported.id, legacy.id);
        assert!(imported.project_id.is_some());
        let manifest = info(&state, &imported.id).unwrap().unwrap();
        assert_eq!(
            manifest
                .sources
                .into_iter()
                .map(|source| source.name)
                .collect::<Vec<_>>(),
            ["IMG_10.jpg", "IMG_9.jpg"]
        );
        assert_eq!(import(&state, reversed, None).unwrap().id, imported.id);
    }

    #[test]
    fn exif_orientation_reads_short_value() {
        let tiff = [
            b'I', b'I', 42, 0, 8, 0, 0, 0, // header + IFD offset
            1, 0, // entry count
            0x12, 0x01, 3, 0, 1, 0, 0, 0, // tag 0x0112, SHORT, count 1
            6, 0, 0, 0, // value 6
        ];
        assert_eq!(parse_tiff_orientation(&tiff), 6);
    }

    #[test]
    fn page_size_keeps_aspect_ratio() {
        let (width, height) = page_size(4000, 3000);
        assert!((width - 842.0).abs() < 0.01);
        assert!((height - 631.5).abs() < 0.01);
    }

    #[test]
    fn writes_pdf_with_one_page_per_image() {
        let dir = std::env::temp_dir().join(format!("glossa-image-pdf-{}", now_millis()));
        fs::create_dir_all(&dir).unwrap();
        let first = dir.join("a.jpg");
        let second = dir.join("b.jpg");
        for (path, color) in [(&first, [255u8, 0, 0]), (&second, [0u8, 0, 255])] {
            let image = image::RgbImage::from_pixel(40, 30, image::Rgb(color));
            let file = File::create(path).unwrap();
            JpegEncoder::new_with_quality(file, 80)
                .encode_image(&image)
                .unwrap();
        }
        let sources = vec![
            SourceImage {
                path: first.clone(),
                sha256: sha256_file(&first).unwrap(),
                bytes: fs::metadata(&first).unwrap().len(),
                name: "a.jpg".into(),
            },
            SourceImage {
                path: second.clone(),
                sha256: sha256_file(&second).unwrap(),
                bytes: fs::metadata(&second).unwrap().len(),
                name: "b.jpg".into(),
            },
        ];
        let pdf_path = dir.join("book.pdf");
        let pages = write_pdf(&pdf_path, &sources, "测试").unwrap();
        assert_eq!(pages, 2);
        let mut bytes = Vec::new();
        File::open(&pdf_path)
            .unwrap()
            .read_to_end(&mut bytes)
            .unwrap();
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.starts_with("%PDF-1.4"));
        assert_eq!(text.matches("/Type /Page ").count(), 2);
        assert!(text.contains("startxref"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn image_format_follows_magic_bytes_not_extension() {
        let dir = std::env::temp_dir().join(format!("glossa-image-magic-{}", now_millis()));
        fs::create_dir_all(&dir).unwrap();
        let fake_jpg = dir.join("actually-png.jpg");
        let png = image::RgbImage::from_pixel(40, 30, image::Rgb([10, 120, 200]));
        image::DynamicImage::ImageRgb8(png)
            .save_with_format(&fake_jpg, ImageFormat::Png)
            .unwrap();
        let prepared = prepare_image(&fake_jpg, 512).unwrap();
        assert_eq!((prepared.width, prepared.height), (40, 30));

        let fake_gif = dir.join("actually-gif.jpg");
        fs::write(&fake_gif, b"GIF89a\x01\x00\x01\x00\x00\x00\x00;").unwrap();
        assert_eq!(
            prepare_image(&fake_gif, 512).err(),
            Some("不支持的图片格式".to_string())
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
