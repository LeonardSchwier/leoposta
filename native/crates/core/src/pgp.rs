//! PGP detection and recursive decryption — the Rust port of the JS
//! `processPgp` (server/lib/pgp.js): nested (double-encrypted) messages are
//! peeled layer by layer; if an inner layer fails, the last good plaintext is
//! kept. Keys are supplied by the caller (store crate later); this module is
//! pure with respect to the filesystem.

use std::io::Read;

use pgp::composed::{Message, SignedSecretKey};
use pgp::types::Password;

use crate::mime;
use crate::types::{PgpStatus, MailMessage};

/// Same limit as the JS implementation (MAX_PGP_NESTING).
pub const MAX_PGP_NESTING: usize = 5;

const ARMOR_BEGIN: &str = "-----BEGIN PGP MESSAGE-----";
// RFC 9580 armor uses "KEY BLOCK"; match the prefix without trailing dashes.
const ARMOR_KEY_BEGIN_RE: &[&str] = &["-----BEGIN PGP PUBLIC KEY", "-----BEGIN PGP PRIVATE KEY"];

/// Extract the first armored block of the given kind from `input`.
pub fn extract_armored(input: &str, begin_marker: &str) -> Option<String> {
    let start = input.find(begin_marker)?;
    let end_marker = begin_marker.replace("BEGIN", "END");
    let end = input[start..].find(&end_marker)? + start + end_marker.len();
    // include the trailing dashes of the end line
    let mut e = end;
    while e < input.len() && input.as_bytes()[e] == b'-' {
        e += 1;
    }
    Some(input[start..e].to_string())
}

pub fn is_armored_key(input: &str) -> bool {
    ARMOR_KEY_BEGIN_RE.iter().any(|m| input.contains(m))
}

/// Looks like a MIME entity (RFC 3156 decrypted payload is usually one).
fn looks_like_mime(s: &str) -> bool {
    let t = s.trim_start();
    let lower = t.to_ascii_lowercase();
    lower.starts_with("content-type:")
}

/// Decrypt one armored layer with `key`. Returns the plaintext.
fn decrypt_layer(armored: &str, key: &SignedSecretKey, pass: &Password) -> Result<String, String> {
    let (msg, _) = Message::from_armor(std::io::Cursor::new(armored.as_bytes())).map_err(|e| e.to_string())?;
    let mut dec = msg.decrypt(pass, key).map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    dec.read_to_end(&mut buf).map_err(|e| e.to_string())?;
    String::from_utf8(buf).map_err(|e| e.to_string())
}

/// Mirror of the JS `processPgp(plainBody)`:
/// - `None` when the input has no PGP armor at all
/// - key blocks pass through as `{ is_key: true }`
/// - otherwise decrypt (recursively for nested encryption) and parse the
///   final plaintext as MIME when it looks like one.
pub fn process_pgp(input: &str, key: Option<&SignedSecretKey>, pass: &Password) -> Option<PgpStatus> {
    if is_armored_key(input) {
        return Some(PgpStatus {
            is_key: true,
            armored: extract_armored(input, "-----BEGIN PGP PRIVATE KEY")
                .or_else(|| extract_armored(input, "-----BEGIN PGP PUBLIC KEY")),
            ..Default::default()
        });
    }
    let armored = extract_armored(input, ARMOR_BEGIN)?;
    let key = match key {
        Some(k) => k,
        None => {
            return Some(PgpStatus {
                encrypted: true,
                decrypted: false,
                armored: Some(armored),
                error: Some("pgp_no_key".to_string()),
                ..Default::default()
            })
        }
    };
    let mut current = armored.clone();
    let mut plain = String::new();
    for depth in 0..=MAX_PGP_NESTING {
        match decrypt_layer(&current, key, pass) {
            Ok(p) => {
                plain = p;
                if depth < MAX_PGP_NESTING {
                    if let Some(inner) = extract_armored(&plain, ARMOR_BEGIN) {
                        current = inner;
                        continue;
                    }
                }
                break;
            }
            Err(e) => {
                if depth == 0 {
                    return Some(PgpStatus {
                        encrypted: true,
                        decrypted: false,
                        armored: Some(armored),
                        error: Some(e),
                        ..Default::default()
                    });
                }
                // keep the last successfully decrypted layer
                break;
            }
        }
    }
    let mut status = PgpStatus {
        encrypted: true,
        decrypted: true,
        signed: false,
        ..Default::default()
    };
    if looks_like_mime(&plain) {
        if let Some(m) = mime::parse_full(plain.as_bytes(), "", "") {
            status.text = Some(m.body);
            status.html = if m.body_html.is_empty() { None } else { Some(m.body_html) };
            status.attachments = m.attachments;
        } else {
            status.text = Some(plain.trim().to_string());
        }
    } else {
        // Inline: put the plaintext where the armored block was.
        status.text = Some(input.replace(&armored, plain.trim_end()));
    }
    Some(status)
}

/// Convenience: parse a full message and attach its PGP status.
pub fn parse_with_pgp(raw: &[u8], id: &str, folder: &str, key: Option<&SignedSecretKey>, pass: &Password) -> Option<MailMessage> {
    let text = String::from_utf8_lossy(raw);
    let pgp = process_pgp(&text, key, pass);
    let mut msg = mime::parse_full(raw, id, folder)?;
    msg.pgp = pgp;
    Some(msg)
}

#[cfg(test)]
mod tests {
    use pgp::composed::{
        ArmorOptions, EncryptionCaps, KeyType, MessageBuilder, SecretKeyParamsBuilder,
        SubkeyParamsBuilder,
    };
    use pgp::crypto::{ecc_curve::ECCCurve, sym::SymmetricKeyAlgorithm};
    use pgp::types::Password;
    use rand::SeedableRng;
    use rand_chacha::ChaCha8Rng;

    use super::*;

    fn test_key() -> (pgp::composed::SignedSecretKey, pgp::composed::SignedPublicKey) {
        let mut rng = ChaCha8Rng::seed_from_u64(42);
        let params = SecretKeyParamsBuilder::default()
            .key_type(KeyType::Ed25519Legacy)
            .primary_user_id("test@example.com".into())
            .subkey(
                SubkeyParamsBuilder::default()
                    .key_type(KeyType::ECDH(ECCCurve::Curve25519Legacy))
                    .can_encrypt(EncryptionCaps::All)
                    .build()
                    .unwrap(),
            )
            .build()
            .unwrap();
        let sk = params.generate(&mut rng).unwrap();
        let pk = sk.to_public_key();
        (sk, pk)
    }

    fn encrypt_to(rng: &mut ChaCha8Rng, pk: &pgp::composed::SignedPublicKey, plain: &str) -> String {
        let builder = MessageBuilder::from_bytes("", plain.as_bytes().to_vec());
        let mut builder = builder.seipd_v1(&mut *rng, SymmetricKeyAlgorithm::AES128);
        builder
            .encrypt_to_key(&mut *rng, &pk.public_subkeys[0].key)
            .unwrap();
        builder.to_armored_string(&mut *rng, ArmorOptions::default()).unwrap()
    }

    #[test]
    fn no_armor_returns_none() {
        assert!(process_pgp("just a plain mail body", None, &Password::empty()).is_none());
    }

    #[test]
    fn key_block_passes_through() {
        let (sk, _pk) = test_key();
        let armored_key = sk.to_armored_string(ArmorOptions::default()).unwrap();
        let st = process_pgp(&armored_key, Some(&sk), &Password::empty()).unwrap();
        assert!(st.is_key);
        assert!(!st.encrypted);
    }

    #[test]
    fn decrypts_single_layer() {
        let mut rng = ChaCha8Rng::seed_from_u64(7);
        let (sk, pk) = test_key();
        let armored = encrypt_to(&mut rng, &pk, "Content-Type: text/plain\r\n\r\nsecret body");
        let st = process_pgp(&armored, Some(&sk), &Password::empty()).unwrap();
        assert!(st.encrypted && st.decrypted);
        assert!(st.text.unwrap().contains("secret body"));
        assert!(st.error.is_none());
    }

    #[test]
    fn decrypts_nested_double_encryption_recursively() {
        let mut rng = ChaCha8Rng::seed_from_u64(9);
        let (sk, pk) = test_key();
        let inner = encrypt_to(&mut rng, &pk, "Content-Type: text/plain\r\n\r\ndeep secret body");
        let outer = encrypt_to(&mut rng, &pk, &inner);
        let st = process_pgp(&outer, Some(&sk), &Password::empty()).unwrap();
        assert!(st.decrypted, "error: {:?}", st.error);
        let text = st.text.unwrap();
        assert!(text.contains("deep secret body"), "got: {text}");
        assert!(!text.contains("BEGIN PGP MESSAGE"));
    }

    #[test]
    fn wrong_key_reports_error_not_panic() {
        let mut rng = ChaCha8Rng::seed_from_u64(11);
        let (_sk_a, pk_a) = test_key();
        let (sk_b, _pk_b) = {
            let mut rng2 = ChaCha8Rng::seed_from_u64(99);
            let params = SecretKeyParamsBuilder::default()
                .key_type(KeyType::Ed25519Legacy)
                .primary_user_id("other@example.com".into())
                .subkey(
                    SubkeyParamsBuilder::default()
                        .key_type(KeyType::ECDH(ECCCurve::Curve25519Legacy))
                        .can_encrypt(EncryptionCaps::All)
                        .build()
                        .unwrap(),
                )
                .build()
                .unwrap();
            let sk = params.generate(&mut rng2).unwrap();
            let pk = sk.to_public_key();
            (sk, pk)
        };
        let armored = encrypt_to(&mut rng, &pk_a, "hi");
        let st = process_pgp(&armored, Some(&sk_b), &Password::empty()).unwrap();
        assert!(!st.decrypted);
        assert!(st.error.is_some());
    }

    #[test]
    fn extract_armored_finds_block_with_trailing_dashes() {
        let block = "-----BEGIN PGP MESSAGE-----\nabc\n-----END PGP MESSAGE-----\nrest";
        let got = extract_armored(block, ARMOR_BEGIN).unwrap();
        assert!(got.ends_with("-----"));
        assert!(got.starts_with(ARMOR_BEGIN));
    }
}
