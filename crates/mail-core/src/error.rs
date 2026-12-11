use std::io;

use thiserror::Error;

#[derive(Debug, Error)]
pub enum MailError {
    #[error("store error: {0}")]
    Store(#[from] rusqlite::Error),
    #[error("store lock error: {0}")]
    Lock(String),
    #[error("mime error: {0}")]
    Mime(String),
    #[error("io error: {0}")]
    Io(#[from] io::Error),
    #[error("invalid data: {0}")]
    InvalidData(String),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("config error: {0}")]
    Config(String),
    #[error("calendar error: {0}")]
    Calendar(String),
    #[error("caldav error: {0}")]
    Caldav(String),
    #[error("carddav error: {0}")]
    Carddav(String),
    #[error("conflict: {0}")]
    Conflict(String),
    #[error("soap error: {0}")]
    Soap(String),
    #[error("google calendar error: {0}")]
    Gcal(String),
    #[error("auth error: {0}")]
    Auth(String),
    #[error("imap error: {0}")]
    Imap(String),
    #[error("smtp error: {0}")]
    Smtp(String),
    #[error("oauth error: {0}")]
    OAuth(String),
    /// The provider revoked the grant itself (`invalid_grant`): no retry can
    /// succeed, only a new consent produces a refresh token that works.
    #[error("oauth authorization expired: {0}")]
    OAuthRevoked(String),
    #[error("tls error: {0}")]
    Tls(String),
}

impl MailError {
    /// `true` lorsque le serveur a explicitement refusé les identifiants (mot
    /// de passe invalide ou jeton OAuth révoqué) et qu'une nouvelle tentative
    /// automatique avec le même secret n'a aucune chance d'aboutir — et risque
    /// au contraire de déclencher un blocage anti-bruteforce (fail2ban/Zimbra).
    ///
    /// Les refus passagers liés à la charge ou au throttling (ex. Microsoft
    /// « User is authenticated but not connected. ») restent exclus.
    pub fn is_credential_rejected(&self) -> bool {
        match self {
            MailError::OAuthRevoked(_) => true,
            MailError::Auth(message) => {
                let lower = message.to_ascii_lowercase();
                let transient = lower.contains("but not connected")
                    || lower.contains("temporarily")
                    || lower.contains("try again")
                    || lower.contains("rate limit")
                    || lower.contains("too many")
                    || lower.contains("unavailable")
                    || lower.contains("overloaded")
                    || lower.contains("busy");
                !transient
            }
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::MailError;

    #[test]
    fn credential_rejection_distinguishes_wrong_password_from_throttle() {
        assert!(MailError::OAuthRevoked("invalid_grant".into()).is_credential_rejected());
        assert!(
            MailError::Auth("NO [AUTHENTICATIONFAILED] Authentication failed".into())
                .is_credential_rejected()
        );
        assert!(MailError::Auth("LOGIN failed".into()).is_credential_rejected());
        assert!(
            !MailError::Auth("User is authenticated but not connected.".into())
                .is_credential_rejected()
        );
        assert!(
            !MailError::Auth("NO [UNAVAILABLE] Server temporarily unavailable".into())
                .is_credential_rejected()
        );
        assert!(!MailError::Tls("connection reset".into()).is_credential_rejected());
    }
}
