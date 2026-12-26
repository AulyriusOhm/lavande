use crate::error::ApiError;

fn token(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.len() <= max
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

pub(super) fn id(value: &str) -> Result<(), ApiError> {
    if !token(value, 128) || matches!(value, "export" | "compose" | "import") {
        return Err(ApiError::bad_request("extension", "Identifiant invalide."));
    }
    Ok(())
}

pub(super) fn cursor(value: &str) -> bool {
    token(value, 512)
}

pub(super) fn domain(value: &str) -> bool {
    value.len() <= 253
        && value.contains('.')
        && value.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

fn dot_atom(value: &str, symbols: &[u8]) -> bool {
    (1..=64).contains(&value.len())
        && !value.starts_with('.')
        && !value.ends_with('.')
        && !value.contains("..")
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || symbols.contains(&b))
}

pub(super) fn local_part(value: &str) -> bool {
    dot_atom(value, b"_+-")
}

pub(super) fn recipient(value: &str) -> bool {
    value.len() <= 254
        && value
            .split_once('@')
            .is_some_and(|(local, host)| dot_atom(local, b"!#$%&'*+-/=?^_`{|}~") && domain(host))
}

pub(super) fn email(value: &str) -> bool {
    value.len() <= 254
        && value
            .split_once('@')
            .is_some_and(|(local, host)| local_part(local) && domain(host))
}

pub(super) fn line(value: &str, max: usize) -> Result<(), ApiError> {
    if value.chars().count() > max
        || value.contains(char::is_control)
        || value.contains(['\u{2028}', '\u{2029}'])
    {
        return Err(ApiError::bad_request(
            "extension",
            "Texte trop long ou invalide.",
        ));
    }
    Ok(())
}

pub(super) fn description(value: &str) -> Result<(), ApiError> {
    line(value, 512)
}

pub(super) fn multiline(value: &str) -> bool {
    !value
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
}
