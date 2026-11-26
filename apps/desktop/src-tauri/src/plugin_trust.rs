//! 四期 S7-1：插件包签名格式与验签。
//!
//! 只做 `signature.json` 的格式校验、内容摘要与 Ed25519 验签；
//! 安装流程在 `plugins::inspect` / `plugins::commit` 中接入：
//! 解压前按归档条目流式摘要验签，落盘前再按暂存目录复算一次。

use base64::engine::general_purpose::{URL_SAFE, URL_SAFE_NO_PAD};
use base64::Engine as _;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::Deserialize;
use sha2::{Digest, Sha256};

pub(crate) const SIGNATURE_FILE: &str = "signature.json";
pub(crate) const MAX_SIGNATURE_BYTES: usize = 8 * 1024;
pub(crate) const SIGNING_PREFIX: &str = "glossa-plugin-v1";
const MIN_SIGNED_AT_EPOCH: i64 = 1_577_836_800; // 2020-01-01T00:00:00Z
const MAX_SIGNED_AT_SKEW: i64 = 86_400;

/// 验签失败原因；`code()` 供后续安装流程稳定落日志与界面文案。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SignatureRejection {
    TooLarge,
    Malformed,
    Unsupported,
    InvalidPublisher,
    InvalidKey,
    InvalidSignature,
    InvalidSignedAt,
    InvalidPath,
}

impl SignatureRejection {
    pub(crate) fn code(self) -> &'static str {
        match self {
            SignatureRejection::TooLarge => "signature_too_large",
            SignatureRejection::Malformed => "signature_malformed",
            SignatureRejection::Unsupported => "signature_unsupported",
            SignatureRejection::InvalidPublisher => "signature_publisher_invalid",
            SignatureRejection::InvalidKey => "signature_key_invalid",
            SignatureRejection::InvalidSignature => "signature_invalid",
            SignatureRejection::InvalidSignedAt => "signature_signed_at_invalid",
            SignatureRejection::InvalidPath => "signature_path_invalid",
        }
    }
}

/// 流式遍历得到的单文件摘要；归档与暂存目录都先落成这张表再算整体摘要。
pub(crate) struct FileDigest {
    pub path: String,
    pub sha256: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct VerifiedSignature {
    pub publisher: String,
    pub key_id: String,
    /// `sha256(publicKey)` 前 16 字节的小写 hex，共 32 字符。
    pub fingerprint: String,
    pub public_key: [u8; 32],
    pub signed_at: String,
    pub manifest_sha256: String,
    pub content_digest: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawEnvelope {
    format_version: u8,
    algorithm: String,
    publisher: String,
    key_id: String,
    public_key: String,
    signature: String,
    signed_at: String,
}

/// 对已算好的 manifest 摘要与内容摘要验签。
pub(crate) fn verify_with_content_digest(
    manifest_sha256: &str,
    content_digest: &str,
    id: &str,
    version: &str,
    signature_json: &[u8],
    now_epoch: i64,
) -> Result<VerifiedSignature, SignatureRejection> {
    let envelope = parse_signature(signature_json, now_epoch)?;
    let message = signing_message(manifest_sha256, content_digest, id, version);
    envelope
        .verifying_key
        .verify_strict(message.as_bytes(), &envelope.signature)
        .map_err(|_| SignatureRejection::InvalidSignature)?;
    Ok(VerifiedSignature {
        publisher: envelope.publisher,
        key_id: envelope.key_id,
        fingerprint: envelope.fingerprint,
        public_key: envelope.public_key,
        signed_at: envelope.signed_at,
        manifest_sha256: manifest_sha256.to_string(),
        content_digest: content_digest.to_string(),
    })
}

struct ParsedEnvelope {
    publisher: String,
    key_id: String,
    fingerprint: String,
    public_key: [u8; 32],
    signed_at: String,
    verifying_key: VerifyingKey,
    signature: Signature,
}

fn parse_signature(raw: &[u8], now_epoch: i64) -> Result<ParsedEnvelope, SignatureRejection> {
    if raw.len() > MAX_SIGNATURE_BYTES {
        return Err(SignatureRejection::TooLarge);
    }
    let envelope: RawEnvelope =
        serde_json::from_slice(raw).map_err(|_| SignatureRejection::Malformed)?;
    if envelope.format_version != 1 || envelope.algorithm != "ed25519" {
        return Err(SignatureRejection::Unsupported);
    }
    let publisher = envelope.publisher.trim();
    if publisher.is_empty()
        || publisher.len() > 64
        || !publisher.bytes().all(|b| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-')
        })
    {
        return Err(SignatureRejection::InvalidPublisher);
    }
    let public_key: [u8; 32] = decode_base64url(&envelope.public_key)
        .and_then(|bytes| bytes.try_into().ok())
        .ok_or(SignatureRejection::InvalidKey)?;
    let fingerprint = fingerprint(&public_key);
    if envelope.key_id != format!("sha256:{fingerprint}") {
        return Err(SignatureRejection::InvalidKey);
    }
    let signature_bytes =
        decode_base64url(&envelope.signature).ok_or(SignatureRejection::InvalidSignature)?;
    let signature: [u8; 64] = signature_bytes
        .try_into()
        .map_err(|_| SignatureRejection::InvalidSignature)?;
    let signed_at_epoch =
        parse_utc_epoch(&envelope.signed_at).ok_or(SignatureRejection::InvalidSignedAt)?;
    if signed_at_epoch < MIN_SIGNED_AT_EPOCH
        || signed_at_epoch > now_epoch.saturating_add(MAX_SIGNED_AT_SKEW)
    {
        return Err(SignatureRejection::InvalidSignedAt);
    }
    let verifying_key =
        VerifyingKey::from_bytes(&public_key).map_err(|_| SignatureRejection::InvalidKey)?;
    Ok(ParsedEnvelope {
        publisher: publisher.to_string(),
        key_id: envelope.key_id,
        fingerprint,
        public_key,
        signed_at: envelope.signed_at,
        verifying_key,
        signature: Signature::from_bytes(&signature),
    })
}

fn decode_base64url(text: &str) -> Option<Vec<u8>> {
    URL_SAFE_NO_PAD
        .decode(text)
        .or_else(|_| URL_SAFE.decode(text))
        .ok()
}

pub(crate) fn fingerprint(public_key: &[u8]) -> String {
    let digest = Sha256::digest(public_key);
    hex::encode(&digest[..16])
}

/// 对除根目录 `signature.json` 外的文件按路径字节序排序后逐行拼接再整体哈希。
pub(crate) fn content_digest_records(files: &[FileDigest]) -> Result<String, SignatureRejection> {
    let mut included: Vec<&FileDigest> = files
        .iter()
        .filter(|file| file.path != SIGNATURE_FILE)
        .collect();
    included.sort_by(|a, b| a.path.as_bytes().cmp(b.path.as_bytes()));
    let mut previous: Option<&str> = None;
    let mut outer = Sha256::new();
    for file in included {
        if file.path.is_empty() || previous == Some(file.path.as_str()) {
            return Err(SignatureRejection::InvalidPath);
        }
        previous = Some(file.path.as_str());
        outer.update(file.path.as_bytes());
        outer.update([0u8]);
        outer.update(file.sha256.as_bytes());
        outer.update([0u8]);
        outer.update(file.size.to_string().as_bytes());
        outer.update(b"\n");
    }
    Ok(hex::encode(outer.finalize()))
}

pub(crate) fn signing_message(
    manifest_sha256: &str,
    content_digest: &str,
    id: &str,
    version: &str,
) -> String {
    format!("{SIGNING_PREFIX}\n{manifest_sha256}\n{content_digest}\n{id}@{version}")
}

#[cfg(test)]
fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

/// 只接受 `YYYY-MM-DDTHH:MM:SSZ`（UTC），避免为合理性检查引入日期库。
fn parse_utc_epoch(text: &str) -> Option<i64> {
    let bytes = text.as_bytes();
    if bytes.len() != 20
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[10] != b'T'
        || bytes[13] != b':'
        || bytes[16] != b':'
        || bytes[19] != b'Z'
    {
        return None;
    }
    let year: i64 = text[0..4].parse().ok()?;
    let month: i64 = text[5..7].parse().ok()?;
    let day: i64 = text[8..10].parse().ok()?;
    let hour: i64 = text[11..13].parse().ok()?;
    let minute: i64 = text[14..16].parse().ok()?;
    let second: i64 = text[17..19].parse().ok()?;
    if !(1..=12).contains(&month)
        || day < 1
        || day > days_in_month(year, month)
        || hour > 23
        || minute > 59
        || second > 59
    {
        return None;
    }
    Some(days_from_civil(year, month, day) * 86_400 + hour * 3_600 + minute * 60 + second)
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        2 => 28,
        _ => 0,
    }
}

/// Howard Hinnant 的 civil → days 算法，1970-01-01 为 0。
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let month_prime = (month + 9) % 12;
    let day_of_year = (153 * month_prime + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};
    use serde_json::json;

    const NOW: i64 = 1_793_000_000; // 2026-10-24 左右，固定时钟
    const MANIFEST: &[u8] = br#"{"id":"acme.notes","version":"1.2.0"}"#;

    fn key(seed: u8) -> SigningKey {
        SigningKey::from_bytes(&[seed; 32])
    }

    fn files() -> Vec<(&'static str, &'static [u8])> {
        vec![
            ("manifest.json", MANIFEST),
            ("dist/notes.js", b"export const notes = 1\n"),
            ("assets/logo.bin", b"\x00\x01\x02"),
        ]
    }

    fn digest_records<'a>(owned: &'a [(&'static str, &'static [u8])]) -> Vec<FileDigest> {
        owned
            .iter()
            .map(|(path, bytes)| FileDigest {
                path: path.to_string(),
                sha256: sha256_hex(bytes),
                size: bytes.len() as u64,
            })
            .collect()
    }

    fn envelope(
        signing_key: &SigningKey,
        publisher: &str,
        id: &str,
        version: &str,
        owned: &[(&'static str, &'static [u8])],
        signed_at: &str,
    ) -> Vec<u8> {
        let public_key = signing_key.verifying_key().to_bytes();
        let manifest_sha256 = sha256_hex(MANIFEST);
        let digest = content_digest_records(&digest_records(owned)).unwrap();
        let message = signing_message(&manifest_sha256, &digest, id, version);
        let signature = signing_key.sign(message.as_bytes());
        serde_json::to_vec(&json!({
            "formatVersion": 1,
            "algorithm": "ed25519",
            "publisher": publisher,
            "keyId": format!("sha256:{}", fingerprint(&public_key)),
            "publicKey": URL_SAFE_NO_PAD.encode(public_key),
            "signature": URL_SAFE_NO_PAD.encode(signature.to_bytes()),
            "signedAt": signed_at,
        }))
        .unwrap()
    }

    fn verify(
        signature_json: &[u8],
        id: &str,
        version: &str,
        owned: &[(&'static str, &'static [u8])],
    ) -> Result<VerifiedSignature, SignatureRejection> {
        let digest = content_digest_records(&digest_records(owned))?;
        verify_with_content_digest(
            &sha256_hex(MANIFEST),
            &digest,
            id,
            version,
            signature_json,
            NOW,
        )
    }

    #[test]
    fn verifies_valid_package_and_reports_fingerprint() {
        let signing_key = key(7);
        let owned = files();
        let raw = envelope(
            &signing_key,
            "acme",
            "acme.notes",
            "1.2.0",
            &owned,
            "2026-10-01T00:00:00Z",
        );
        let verified = verify(&raw, "acme.notes", "1.2.0", &owned).unwrap();
        assert_eq!(verified.publisher, "acme");
        assert_eq!(verified.fingerprint.len(), 32);
        assert_eq!(verified.key_id, format!("sha256:{}", verified.fingerprint));
        assert_eq!(verified.public_key, signing_key.verifying_key().to_bytes());
        assert_eq!(verified.manifest_sha256, sha256_hex(MANIFEST));
        assert_eq!(verified.content_digest.len(), 64);
    }

    #[test]
    fn rejects_tampered_file() {
        let signing_key = key(7);
        let mut owned = files();
        let raw = envelope(
            &signing_key,
            "acme",
            "acme.notes",
            "1.2.0",
            &owned,
            "2026-10-01T00:00:00Z",
        );
        owned[1].1 = b"export const notes = 2\n";
        assert_eq!(
            verify(&raw, "acme.notes", "1.2.0", &owned),
            Err(SignatureRejection::InvalidSignature)
        );
    }

    #[test]
    fn digest_ignores_signature_file_and_input_order() {
        let owned = files();
        let digest = content_digest_records(&digest_records(&owned)).unwrap();
        let mut reordered = vec![
            FileDigest {
                path: "assets/logo.bin".to_string(),
                sha256: sha256_hex(b"\x00\x01\x02"),
                size: 3,
            },
            FileDigest {
                path: SIGNATURE_FILE.to_string(),
                sha256: sha256_hex(b"not part of digest"),
                size: 18,
            },
            FileDigest {
                path: "dist/notes.js".to_string(),
                sha256: sha256_hex(b"export const notes = 1\n"),
                size: 23,
            },
            FileDigest {
                path: "manifest.json".to_string(),
                sha256: sha256_hex(MANIFEST),
                size: MANIFEST.len() as u64,
            },
        ];
        assert_eq!(content_digest_records(&reordered).unwrap(), digest);
        reordered[3].path = "manifest-copy.json".to_string();
        assert_ne!(content_digest_records(&reordered).unwrap(), digest);
    }

    #[test]
    fn rejects_signature_for_other_id_or_version() {
        let signing_key = key(7);
        let owned = files();
        let raw = envelope(
            &signing_key,
            "acme",
            "acme.notes",
            "1.2.0",
            &owned,
            "2026-10-01T00:00:00Z",
        );
        assert_eq!(
            verify(&raw, "acme.notes", "1.3.0", &owned),
            Err(SignatureRejection::InvalidSignature)
        );
        assert_eq!(
            verify(&raw, "other.notes", "1.2.0", &owned),
            Err(SignatureRejection::InvalidSignature)
        );
    }

    #[test]
    fn rejects_signature_from_other_key() {
        let owned = files();
        let raw = envelope(
            &key(7),
            "acme",
            "acme.notes",
            "1.2.0",
            &owned,
            "2026-10-01T00:00:00Z",
        );
        let forged = envelope(
            &key(9),
            "acme",
            "acme.notes",
            "1.2.0",
            &owned,
            "2026-10-01T00:00:00Z",
        );
        let forged_value: serde_json::Value = serde_json::from_slice(&forged).unwrap();
        let mut raw_value: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        // 只换签名：公钥与 keyId 仍是 key(7)，签名由 key(9) 生成，必须验签失败。
        raw_value["signature"] = forged_value["signature"].clone();
        assert_eq!(
            verify(
                &serde_json::to_vec(&raw_value).unwrap(),
                "acme.notes",
                "1.2.0",
                &owned
            ),
            Err(SignatureRejection::InvalidSignature)
        );
    }

    #[test]
    fn rejects_oversized_or_malformed_envelope() {
        let oversized = vec![b' '; MAX_SIGNATURE_BYTES + 1];
        assert_eq!(
            verify(&oversized, "acme.notes", "1.2.0", &files()),
            Err(SignatureRejection::TooLarge)
        );
        assert_eq!(
            verify(b"{not json", "acme.notes", "1.2.0", &files()),
            Err(SignatureRejection::Malformed)
        );
    }

    #[test]
    fn rejects_bad_envelope_fields() {
        let signing_key = key(7);
        let owned = files();
        let raw = envelope(
            &signing_key,
            "acme",
            "acme.notes",
            "1.2.0",
            &owned,
            "2026-10-01T00:00:00Z",
        );
        let base: serde_json::Value = serde_json::from_slice(&raw).unwrap();

        let with = |field: &str, value: serde_json::Value| {
            let mut copy = base.clone();
            copy[field] = value;
            serde_json::to_vec(&copy).unwrap()
        };

        assert_eq!(
            verify(
                &with("formatVersion", json!(2)),
                "acme.notes",
                "1.2.0",
                &owned
            ),
            Err(SignatureRejection::Unsupported)
        );
        assert_eq!(
            verify(
                &with("algorithm", json!("rsa")),
                "acme.notes",
                "1.2.0",
                &owned
            ),
            Err(SignatureRejection::Unsupported)
        );
        assert_eq!(
            verify(
                &with("publisher", json!("Acme!")),
                "acme.notes",
                "1.2.0",
                &owned
            ),
            Err(SignatureRejection::InvalidPublisher)
        );
        assert_eq!(
            verify(
                &with("keyId", json!("sha256:0000")),
                "acme.notes",
                "1.2.0",
                &owned
            ),
            Err(SignatureRejection::InvalidKey)
        );
        assert_eq!(
            verify(
                &with("publicKey", json!("AAAA")),
                "acme.notes",
                "1.2.0",
                &owned
            ),
            Err(SignatureRejection::InvalidKey)
        );
        assert_eq!(
            verify(
                &with("signature", json!("AAAA")),
                "acme.notes",
                "1.2.0",
                &owned
            ),
            Err(SignatureRejection::InvalidSignature)
        );
        assert_eq!(
            verify(
                &with("signedAt", json!("2026-13-01T00:00:00Z")),
                "acme.notes",
                "1.2.0",
                &owned
            ),
            Err(SignatureRejection::InvalidSignedAt)
        );
        assert_eq!(
            verify(
                &with("signedAt", json!("2019-12-31T23:59:59Z")),
                "acme.notes",
                "1.2.0",
                &owned
            ),
            Err(SignatureRejection::InvalidSignedAt)
        );
        assert_eq!(
            verify(
                &with("signedAt", json!("2027-01-01T00:00:00Z")),
                "acme.notes",
                "1.2.0",
                &owned
            ),
            Err(SignatureRejection::InvalidSignedAt)
        );
    }

    #[test]
    fn rejects_duplicate_or_empty_paths() {
        let files = [
            FileDigest {
                path: "a.txt".to_string(),
                sha256: sha256_hex(b"1"),
                size: 1,
            },
            FileDigest {
                path: "a.txt".to_string(),
                sha256: sha256_hex(b"2"),
                size: 1,
            },
        ];
        assert_eq!(
            content_digest_records(&files),
            Err(SignatureRejection::InvalidPath)
        );
        let empty = [FileDigest {
            path: String::new(),
            sha256: sha256_hex(b"1"),
            size: 1,
        }];
        assert_eq!(
            content_digest_records(&empty),
            Err(SignatureRejection::InvalidPath)
        );
    }

    #[test]
    fn signed_at_parser_handles_leap_days_and_epoch() {
        assert_eq!(parse_utc_epoch("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_utc_epoch("2024-02-29T12:00:00Z"), Some(1_709_208_000));
        assert_eq!(parse_utc_epoch("2023-02-29T12:00:00Z"), None);
        assert_eq!(parse_utc_epoch("2026-10-01T24:00:00Z"), None);
        assert_eq!(parse_utc_epoch("2026-10-01T00:00:00+08:00"), None);
    }
}
