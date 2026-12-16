//! Le bundle Webmail (SPA React de `npm run build:webmail`) servi tel quel.
//!
//! Le serveur ne pose aucun en-tête de sécurité : c'est nginx qui termine le
//! TLS et impose HSTS/CSP (plan §9), et dupliquer ces réglages ici ferait
//! diverger deux configurations pour la même réponse.

use std::path::Path;

use tower_http::services::{ServeDir, ServeFile};

/// Sert `dir` avec repli SPA : le routeur du front vit dans le navigateur, donc
/// toute route inconnue (`/inbox/42`, un lien profond partagé) doit rendre
/// `index.html` plutôt qu'un 404. `None` quand le bundle n'est pas installé :
/// l'hôte sert alors l'API seule, ce qui reste un déploiement valide.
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
