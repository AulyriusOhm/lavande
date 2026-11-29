//! Primitives du flux OIDC : aléa URL-safe, défi PKCE S256, condensat de
//! session et garde CSRF.
//!
//! Toutes pures, donc testables sans réseau ni base : le reste du module
//! `auth` n'est que la plomberie HTTP autour d'elles.

use axum::http::{header, HeaderMap, Method};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;
use sha2::{Digest, Sha256};

/// `bytes` octets du générateur du système en base64url sans remplissage :
/// l'alphabet tient dans une URL et un cookie sans échappement, et
/// `URL_SAFE_NO_PAD` est exactement ce que PKCE attend.
pub fn random_token(bytes: usize) -> String {
    let mut buffer = vec![0u8; bytes];
    rand::thread_rng().fill_bytes(&mut buffer);
    URL_SAFE_NO_PAD.encode(buffer)
}

/// Même source d'aléa que `random_token`, alphabet hexadécimal : les jetons
/// `lvd_…` et les identifiants d'appareil se recopient à la main ou dans un QR
/// sans ambiguïté, et un condensat hexadécimal se relit tel quel.
pub fn random_hex(bytes: usize) -> String {
    let mut buffer = vec![0u8; bytes];
    rand::thread_rng().fill_bytes(&mut buffer);
    buffer.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Défi PKCE S256 (RFC 7636 §4.2) : `base64url(sha256(verifier))` sans `=`.
pub fn challenge_s256(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// Condensat hexadécimal d'un jeton opaque avant stockage : la base ne contient
/// jamais le cookie lui-même, donc une copie de `server.db` n'ouvre aucune
/// session.
pub fn sha256_hex(value: &str) -> String {
    Sha256::digest(value.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Garde CSRF des requêtes authentifiées par le cookie (plan §5) : un cookie
/// `SameSite=Lax` suffit contre un formulaire POST venu d'un autre site, mais
/// pas contre une redirection de haut niveau ni un navigateur ancien. Le
/// navigateur du Webmail est donc le seul à pouvoir écrire.
///
/// `Sec-Fetch-Site` tranche sans configuration quand il est présent ;
/// `Origin` sert de repli, comparé à la base publique du service.
pub fn csrf_allows(method: &Method, headers: &HeaderMap, public_url: &str) -> bool {
    if matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS) {
        return true;
    }
    if header_is(headers, "sec-fetch-site", "same-origin") {
        return true;
    }
    match (
        header_str(headers, header::ORIGIN.as_str()),
        public_url.trim_end_matches('/'),
    ) {
        (Some(origin), public) => origin.trim_end_matches('/') == public,
        (None, _) => false,
    }
}

fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name)?.to_str().ok().map(str::trim)
}

fn header_is(headers: &HeaderMap, name: &str, expected: &str) -> bool {
    header_str(headers, name).is_some_and(|value| value.eq_ignore_ascii_case(expected))
}

#[cfg(test)]
mod tests {
    use super::{challenge_s256, csrf_allows, random_token, sha256_hex};
    use axum::http::{HeaderMap, HeaderValue, Method};

    fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for (name, value) in pairs {
            headers.insert(*name, HeaderValue::from_str(value).expect("valeur"));
        }
        headers
    }

    /// Vecteur de l'annexe B du RFC 7636.
    #[test]
    fn le_defi_pkce_reproduit_le_vecteur_du_rfc() {
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        assert_eq!(
            challenge_s256(verifier),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    /// Vecteur connu (SHA-256 de « abc ») : le stockage des sessions ne peut
    /// pas changer de fonction de condensation sans que ce test le dise.
    #[test]
    fn le_condensat_de_session_est_stable_et_hexadecimal() {
        let hash = sha256_hex("abc");
        assert_eq!(
            hash,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(hash.len(), 64);
        assert_eq!(hash, sha256_hex("abc"));
        assert_ne!(hash, sha256_hex("abc "));
    }

    #[test]
    fn les_jetons_aleatoires_sont_url_safe_et_distincts() {
        let token = random_token(32);
        assert_eq!(token.len(), 43);
        assert!(token
            .chars()
            .all(|caractere| caractere.is_ascii_alphanumeric() || matches!(caractere, '-' | '_')));
        assert_ne!(token, random_token(32));
    }

    #[test]
    fn une_lecture_n_a_pas_de_garde_csrf() {
        let empty = HeaderMap::new();
        for method in [Method::GET, Method::HEAD, Method::OPTIONS] {
            assert!(csrf_allows(&method, &empty, "https://lavande.int.lanro.eu"));
        }
    }

    #[test]
    fn une_ecriture_du_webmail_est_acceptee() {
        let same_origin = headers(&[("sec-fetch-site", "same-origin")]);
        assert!(csrf_allows(
            &Method::POST,
            &same_origin,
            "https://lavande.int.lanro.eu"
        ));
        let origin = headers(&[("origin", "https://lavande.int.lanro.eu")]);
        assert!(csrf_allows(
            &Method::DELETE,
            &origin,
            "https://lavande.int.lanro.eu/"
        ));
    }

    #[test]
    fn une_ecriture_etrangere_est_refusee() {
        let empty = HeaderMap::new();
        assert!(!csrf_allows(
            &Method::POST,
            &empty,
            "https://lavande.int.lanro.eu"
        ));
        let autre_origine = headers(&[("origin", "https://evil.exemple.fr")]);
        assert!(!csrf_allows(
            &Method::POST,
            &autre_origine,
            "https://lavande.int.lanro.eu"
        ));
        let cross_site = headers(&[("sec-fetch-site", "cross-site")]);
        assert!(!csrf_allows(
            &Method::PUT,
            &cross_site,
            "https://lavande.int.lanro.eu"
        ));
        let sous_domaine = headers(&[("origin", "https://lavande.int.lanro.eu.evil.fr")]);
        assert!(!csrf_allows(
            &Method::PATCH,
            &sous_domaine,
            "https://lavande.int.lanro.eu"
        ));
    }
}
