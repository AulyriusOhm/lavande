//! TOTP RFC 6238 (SHA-1, 6 chiffres, période 30 s) + Base32 RFC 4648.
//!
//! Implémentation autonome sans dépendance supplémentaire : 20 octets aléatoires
//! encodés en Base32 sans remplissage, URI `otpauth://` standard compatible avec
//! Aegis, FreeOTP, Ente Auth, 1Password, Bitwarden et Google Authenticator.

use hmac::{Hmac, Mac};
use rand::RngCore;
use sha1::Sha1;

type HmacSha1 = Hmac<Sha1>;

const BASE32_ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const PERIOD_SECS: u64 = 30;
const DIGITS: u32 = 6;
const MODULO: u32 = 1_000_000;

/// Génère un secret TOTP de 160 bits (20 octets, recommandation RFC 4226 §4)
/// encodé en Base32 majuscule sans padding (`=` omis).
pub fn generate_secret() -> String {
    let mut bytes = [0u8; 20];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    base32_encode(&bytes)
}

/// Construit l'URI `otpauth://totp/…` pour affichage QR code.
pub fn otpauth_uri(email: &str, secret: &str) -> String {
    let encoded_label = url_encode(email);
    format!(
        "otpauth://totp/Lavande:{encoded_label}?secret={secret}&issuer=Lavande&algorithm=SHA1&digits={DIGITS}&period={PERIOD_SECS}"
    )
}

/// Vérifie un code à 6 chiffres à l'instant `now_secs` avec une tolérance de ±1
/// fenêtre (30 s avant / 30 s après) pour absorber une légère dérive d'horloge.
pub fn verify_code(secret_b32: &str, code: &str, now_secs: u64) -> bool {
    let normalized: String = code
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect();
    if normalized.len() != DIGITS as usize || !normalized.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let Some(secret) = base32_decode(secret_b32) else {
        return false;
    };
    let step = now_secs / PERIOD_SECS;
    for offset in [-1i64, 0, 1] {
        let candidate_step = match step.checked_add_signed(offset) {
            Some(s) => s,
            None => continue,
        };
        let expected = format!("{:06}", hotp(&secret, candidate_step));
        if constant_time_eq(normalized.as_bytes(), expected.as_bytes()) {
            return true;
        }
    }
    false
}

fn hotp(secret: &[u8], counter: u64) -> u32 {
    let mut mac = HmacSha1::new_from_slice(secret).expect("HMAC accepte toute taille de clé");
    mac.update(&counter.to_be_bytes());
    let digest = mac.finalize().into_bytes();
    let offset = (digest[19] & 0x0f) as usize;
    let binary = (((digest[offset] & 0x7f) as u32) << 24)
        | ((digest[offset + 1] as u32) << 16)
        | ((digest[offset + 2] as u32) << 8)
        | (digest[offset + 3] as u32);
    binary % MODULO
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn url_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~' | b'@') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

pub fn base32_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity((data.len() * 8).div_ceil(5));
    let mut buffer: u32 = 0;
    let mut bits: u8 = 0;
    for &byte in data {
        buffer = (buffer << 8) | (byte as u32);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            let idx = ((buffer >> bits) & 0x1f) as usize;
            out.push(BASE32_ALPHABET[idx] as char);
        }
    }
    if bits > 0 {
        let idx = ((buffer << (5 - bits)) & 0x1f) as usize;
        out.push(BASE32_ALPHABET[idx] as char);
    }
    out
}

pub fn base32_decode(input: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(input.len() * 5 / 8);
    let mut buffer: u32 = 0;
    let mut bits: u8 = 0;
    for ch in input.bytes() {
        if ch == b'=' || ch.is_ascii_whitespace() {
            continue;
        }
        let val = match ch.to_ascii_uppercase() {
            b'A'..=b'Z' => ch.to_ascii_uppercase() - b'A',
            b'2'..=b'7' => ch - b'2' + 26,
            _ => return None,
        };
        buffer = (buffer << 5) | (val as u32);
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push(((buffer >> bits) & 0xff) as u8);
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base32_roundtrip() {
        let raw = b"12345678901234567890";
        let encoded = base32_encode(raw);
        assert_eq!(encoded, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
        assert_eq!(base32_decode(&encoded).as_deref(), Some(raw.as_slice()));
    }

    /// Vecteurs officiels RFC 6238 (SHA-1, 6 derniers chiffres) :
    /// clé = "12345678901234567890".
    #[test]
    fn rfc6238_sha1_vectors() {
        let secret = base32_encode(b"12345678901234567890");
        // t = 59 -> 94287082 -> 287082
        assert!(verify_code(&secret, "287082", 59));
        // t = 1111111109 -> 07081804 -> 081804
        assert!(verify_code(&secret, "081804", 1_111_111_109));
        // t = 1234567890 -> 89005924 -> 005924
        assert!(verify_code(&secret, "005924", 1_234_567_890));
        // Tolérance d'une fenêtre (±30 s) et espaces/tirets tolérés
        assert!(verify_code(&secret, "005 924", 1_234_567_890 + 30));
        assert!(verify_code(&secret, "005-924", 1_234_567_890 - 30));
        // Au-delà de ±1 fenêtre -> refusé
        assert!(!verify_code(&secret, "005924", 1_234_567_890 + 90));
        assert!(!verify_code(&secret, "999999", 1_234_567_890));
    }

    #[test]
    fn secret_et_uri_sont_valides() {
        let secret = generate_secret();
        assert_eq!(secret.len(), 32);
        let uri = otpauth_uri("alice@exemple.fr", &secret);
        assert!(uri.starts_with("otpauth://totp/Lavande:alice@exemple.fr?secret="));
        assert!(uri.contains("&issuer=Lavande"));
    }
}
