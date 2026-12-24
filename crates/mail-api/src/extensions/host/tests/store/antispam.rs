use super::*;

fn permissions() -> Value {
    json!(["mail_scan", "spam_move", "spam_learn"])
}

async fn open(dir: &tempfile::TempDir) -> Arc<AppState> {
    Arc::new(
        AppState::open_with(
            dir.path(),
            TlsOptions::default(),
            Default::default(),
            SecretBackend::File,
        )
        .await
        .unwrap(),
    )
}

async fn action(app: &Router, sha: &str, request: Value, status: S) -> Value {
    call(
        app,
        "POST",
        "/store/rspamd/actions",
        json!({"sha256":sha, "request":request}),
        status,
    )
    .await
}

#[tokio::test]
async fn official_consent_controls_runtime_settings_and_revocation() {
    let dir = tempfile::tempdir().unwrap();
    let state = open(&dir).await;
    let app = crate::extensions::router().with_state(state.clone());
    let mut events = state.events().subscribe();
    std::fs::write(
        dir.path().join(crate::decision::CONFIG_FILE),
        json!({
            "rspamd_enabled":true,"rspamd_url":"http://other.invalid", "rspamd_threshold":45,
            "rspamd_move_to_spam":true,"rspamd_learn_on_move":true
        })
        .to_string(),
    )
    .unwrap();
    assert!(!state.decision_config().unwrap().rspamd_enabled);
    assert!(crate::rspamd::probe(&state).await.is_err());
    let snapshot = call(&app, "GET", "/store", Value::Null, S::OK).await;
    assert_eq!(snapshot["installed"], json!([]));
    let offer = snapshot["available"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["manifest"]["id"] == "rspamd")
        .unwrap();
    let sha = offer["sha256"].as_str().unwrap();
    let install = json!({"action":"install","id":"rspamd","sourceId":"official","sha256":sha});
    let toggle = |enabled| json!({"action":"enable","id":"rspamd","enabled":enabled,"permissions":permissions(),"sha256":sha});
    let read = json!({"action":"settings"});
    change(&app, install.clone(), S::OK).await;
    assert!(!state.decision_config().unwrap().rspamd_enabled);
    action(&app, sha, json!({"action":"probe"}), S::FORBIDDEN).await;
    let mut insufficient = toggle(true);
    insufficient["permissions"] = json!(["mail_scan"]);
    change(&app, insufficient, S::CONFLICT).await;
    assert!(events.try_recv().is_err());
    change(&app, toggle(true), S::OK).await;
    assert_eq!(events.try_recv().unwrap().1.kind, "decision-config-updated");
    let config = state.decision_config().unwrap();
    assert!(config.rspamd_enabled && config.rspamd_phishing_alerts);
    assert_eq!(config.rspamd_url, "http://127.0.0.1:11333");
    assert_eq!(config.rspamd_threshold, 6.0);
    assert!(!config.rspamd_move_to_spam && !config.rspamd_learn_on_move);
    let defaults = action(&app, sha, read.clone(), S::OK).await;
    assert_eq!(
        defaults,
        json!({"threshold":6.0,"moveToSpam":false,"learnOnMove":false,"phishingAlerts":true})
    );
    action(
        &app,
        sha,
        json!({"action":"probe","url":"http://other.invalid"}),
        S::BAD_REQUEST,
    )
    .await;
    let mut prefs =
        json!({"threshold":51.0,"moveToSpam":true,"phishingAlerts":false,"learnOnMove":true});
    action(
        &app,
        sha,
        json!({"action":"save","settings":prefs}),
        S::BAD_REQUEST,
    )
    .await;
    assert_eq!(action(&app, sha, read.clone(), S::OK).await, defaults);
    prefs["threshold"] = json!(9.5);
    assert_eq!(
        action(&app, sha, json!({"action":"save","settings":prefs}), S::OK).await,
        prefs
    );
    let widget = open(&dir).await;
    let config = widget.decision_config().unwrap();
    assert_eq!(config.rspamd_threshold, 9.5);
    assert!(
        config.rspamd_move_to_spam && config.rspamd_learn_on_move && !config.rspamd_phishing_alerts
    );
    assert_eq!(events.try_recv().unwrap().1.kind, "decision-config-updated");
    let processing = state.rspamd_gate.read().await;
    let revoke = change(&app, toggle(false), S::OK);
    tokio::pin!(revoke);
    tokio::select! {
        biased;
        _ = &mut revoke => panic!("désactivation terminée au milieu d’un traitement"),
        _ = std::future::ready(()) => {}
    }
    drop(processing);
    revoke.await;
    assert_eq!(events.try_recv().unwrap().1.kind, "decision-config-updated");
    assert!(!state.decision_config().unwrap().rspamd_enabled);
    assert!(!widget.decision_config().unwrap().rspamd_enabled);
    action(&app, sha, read.clone(), S::FORBIDDEN).await;
    change(&app, toggle(true), S::OK).await;
    assert_eq!(action(&app, sha, read.clone(), S::OK).await, prefs);
    change(
        &app,
        json!({"action":"uninstall","id":"rspamd","sha256":sha}),
        S::OK,
    )
    .await;
    assert!(!state.decision_config().unwrap().rspamd_enabled);
    change(&app, install, S::OK).await;
    change(&app, toggle(true), S::OK).await;
    assert_eq!(action(&app, sha, read, S::OK).await, defaults);
    assert!(state.decision_config().unwrap().rspamd_enabled);
    let path = dir.path().join("extension-store-v2.json");
    let mut disk: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    disk["installed"]["rspamd"]["envelope"] = json!("altéré");
    std::fs::write(path, disk.to_string()).unwrap();
    assert!(!state.decision_config().unwrap().rspamd_enabled);
}

#[tokio::test]
async fn mail_access_is_reserved_to_the_official_adapter() {
    let (_dir, app) = setup().await;
    let key = signer();
    let manifest = json!({"id":"rspamd","name":"Anti-spam & phishing","version":"1.0.0","author":"Lavande","category":"Sécurité","description":"Test","sdk":2,"permissions":permissions(),"panel":{"kind":"rspamd"}});
    for (field, value) in [
        ("id", json!("other")),
        (
            "panel",
            json!({"kind":"rspamd","url":"https://example.org"}),
        ),
        ("permissions", json!(["mail_scan"])),
        (
            "permissions",
            json!(["spam_move", "mail_scan", "spam_learn"]),
        ),
    ] {
        let mut bad = manifest.clone();
        bad[field] = value;
        let file = signed(&key, json!({"format":"lavande-ext/2","manifest":bad}));
        assert!(crate::extensions::package::verify_package(file.as_bytes(), None).is_err());
    }
    let raw = signed(&key, json!({"format":"lavande-ext/2","manifest":manifest}));
    assert!(crate::extensions::package::verify_package(raw.as_bytes(), None).is_ok());
    change(
        &app,
        json!({"action":"inspect_file","file":raw}),
        S::BAD_REQUEST,
    )
    .await;
    change(&app, json!({"action":"install_file","file":raw,"sha256":sha256(raw.as_bytes()),"publicKey":STANDARD.encode(key.public_key().as_ref())}), S::BAD_REQUEST).await;
}
