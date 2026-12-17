//! Service statique du bundle Webmail (SPA React). TLS et en-têtes HSTS/CSP
//! sont gérés par le reverse proxy.

use std::path::Path;

use tower_http::services::{ServeDir, ServeFile};

/// Sert `dir` avec repli SPA vers `index.html`, ou `None` si le bundle est absent.
pub fn fallback(dir: &Path) -> Option<ServeDir<ServeFile>> {
    let index = dir.join("index.html");
    if !index.is_file() {
        tracing::info!(
            dir = %dir.display(),
            "webmail absent : aucune route statique servie"
        );
        return None;
    }
    Some(
        ServeDir::new(dir)
            .precompressed_br()
            .precompressed_gzip()
            .fallback(ServeFile::new(index)),
    )
}

#[cfg(test)]
mod tests {
    use std::fs;

    use axum::body::{to_bytes, Body};
    use axum::http::{Request, StatusCode};
    use axum::Router;
    use tower::ServiceExt;

    const INDEX: &str = "<!doctype html><title>Lavande</title>";

    fn bundle() -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("répertoire temporaire");
        fs::write(dir.path().join("index.html"), INDEX).expect("index");
        fs::create_dir(dir.path().join("assets")).expect("répertoire assets");
        fs::write(dir.path().join("assets/app.js"), "console.log('lavande');").expect("asset");
        dir
    }

    async fn fetch(router: &Router, path: &str) -> (StatusCode, String) {
        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(path)
                    .body(Body::empty())
                    .expect("requête"),
            )
            .await
            .expect("réponse");
        let status = response.status();
        let body = to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("corps");
        (status, String::from_utf8(body.to_vec()).expect("utf-8"))
    }

    fn router(dir: &std::path::Path) -> Router {
        Router::new().fallback_service(super::fallback(dir).expect("bundle webmail"))
    }

    #[tokio::test]
    async fn la_racine_sert_l_index() {
        let dir = bundle();
        let (status, body) = fetch(&router(dir.path()), "/").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body, INDEX);
    }

    #[tokio::test]
    async fn une_route_inconnue_rend_l_index() {
        let dir = bundle();
        let (status, body) = fetch(&router(dir.path()), "/dossier/42").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body, INDEX);
    }

    #[tokio::test]
    async fn un_asset_existant_est_servi_tel_quel() {
        let dir = bundle();
        let (status, body) = fetch(&router(dir.path()), "/assets/app.js").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body, "console.log('lavande');");
    }

    #[test]
    fn sans_index_aucun_service_statique() {
        let dir = tempfile::tempdir().expect("répertoire temporaire");
        assert!(super::fallback(dir.path()).is_none());
    }
}
