use super::*;
use crate::secrets::SecretBackend;
use lavande_mail::tls::TlsOptions;

#[test]
fn reject_ambiguous_origins_and_non_public_networks() {
    for input in [
        "https://localhost",
        "https://mail.local",
        "https://example.org:8443",
        "http://example.org",
        "https://example.org/path/..",
        "https://example.org/#ignored",
        "https://example.org@other.org",
        "https://example.org\\@other.org",
        "https://127.1",
        "https://[::1]",
        "https://user:pass@example.org",
        "https://example.org/?q=a",
        "https:example.org",
        "https:////example.org",
        "https://example.org//",
    ] {
        assert!(origin(input).is_err(), "{input}");
    }
    assert_eq!(
        origin("https://EXAMPLE.org:443/").unwrap().as_str(),
        "https://example.org/"
    );
    for ip in [
        "0.0.0.0",
        "127.0.0.1",
        "192.168.10.1",
        "172.16.0.1",
        "10.1.1.1",
        "100.64.2.1",
        "169.254.169.254",
        "224.0.0.1",
        "198.18.0.1",
        "240.0.0.1",
        "::1",
        "fe80::1",
        "fc00::1",
        "::ffff:127.0.0.1",
        "64:ff9b::a00:1",
        "2002:7f00:1::",
        "2001:db8::1",
    ] {
        assert!(!public(ip.parse().unwrap()), "{ip}");
    }
    let global = "1.1.1.1:443".parse().unwrap();
    assert!(public_only(&[
        global,
        "[2606:4700:4700::1111]:443".parse().unwrap()
    ]));
    assert!(!public_only(&[]));
    assert!(!public_only(&[global, "127.0.0.1:443".parse().unwrap()]));
}

#[tokio::test]
async fn credentials_do_not_grant_network_writes_or_other_origins() {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::open_with(
        dir.path(),
        TlsOptions::default(),
        Default::default(),
        SecretBackend::File,
    )
    .await
    .unwrap();
    let context = |capabilities| {
        Context::new(
            Manifest {
                id: "reader",
                name: "Reader",
                api_version: 1,
                capabilities,
            },
            &state,
        )
    };
    let denied = context(&[]);
    assert!(denied
        .prepare("https://example.org", "token".into())
        .is_err());
    assert!(denied.connection().await.is_err());
    assert!(denied.clear_credential().await.is_err());
    assert!(denied.save_settings(&123).is_err());
    let offline = context(&[Capability::Credentials]);
    let offline_service = offline
        .prepare("https://example.org", "test-token".into())
        .unwrap();
    assert_eq!(
        offline_service
            .request(Method::GET, "/", None)
            .await
            .unwrap_err()
            .status(),
        StatusCode::FORBIDDEN
    );
    let reader = context(&[Capability::Credentials, Capability::Network]);
    let connection = reader
        .prepare("https://example.org", "test-token".into())
        .unwrap();
    assert_eq!(connection.destination(), "https://example.org");
    for method in [Method::POST, Method::DELETE] {
        assert_eq!(
            connection
                .request(method, "/", None)
                .await
                .unwrap_err()
                .status(),
            StatusCode::FORBIDDEN
        );
    }
    for path in [
        "https://other.invalid",
        "//other.invalid/path",
        "/\\other.invalid",
        "//user@example.org/path",
        "/x#fragment",
    ] {
        assert_eq!(
            connection
                .request(Method::GET, path, None)
                .await
                .unwrap_err()
                .status(),
            StatusCode::BAD_REQUEST
        );
    }
}
