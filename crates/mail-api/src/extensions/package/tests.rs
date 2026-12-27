use ring::rand::SystemRandom;
use ring::signature::{Ed25519KeyPair, KeyPair};
use serde_json::{json, Value};

use super::*;

fn signer() -> Ed25519KeyPair {
    let pkcs8 = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
    Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap()
}

fn envelope(key: &Ed25519KeyPair, bytes: &[u8]) -> Value {
    json!({
        "publicKey": STANDARD.encode(key.public_key().as_ref()),
        "payload": STANDARD.encode(bytes),
        "signature": STANDARD.encode(key.sign(bytes).as_ref()),
    })
}

fn signed(key: &Ed25519KeyPair, doc: &Value) -> Vec<u8> {
    let bytes = serde_json::to_vec_pretty(doc).unwrap();
    serde_json::to_vec(&envelope(key, &bytes)).unwrap()
}

fn package() -> Value {
    json!({
        "format": "lavande-ext/2",
        "manifest": {
            "id": "exemple-2", "name": "Exemple", "author": "Élodie", "version": "1.10.0",
            "description": "Saluer", "category": "Texte", "sdk": 2, "permissions": [],
            "panel": {"kind": "template", "label": "Nom", "button": "Saluer", "template": "Bonjour {input} !"}
        }
    })
}

fn index() -> Value {
    json!({"format": "lavande-store/2", "name": "Dépôt", "packages": [
        {"manifest": package()["manifest"], "sha256": "a0".repeat(32)}
    ]})
}

#[test]
fn contrat_public_sdk_v2() {
    let corpus: Value =
        serde_json::from_str(include_str!("../../../../../docs/sdk-v2.json")).unwrap();
    let key = signer();
    for (group, accepted) in [("accepted", true), ("rejected", false)] {
        for patch in corpus[group].as_array().unwrap() {
            let mut manifest = corpus["base"].clone();
            manifest
                .as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            let mut store = index();
            store["packages"][0]["manifest"] = manifest.clone();
            let verified = verify_index(&signed(&key, &store), None);
            assert_eq!(verified.is_ok(), accepted, "{manifest}");
            if let Ok((_, catalog)) = verified {
                assert_eq!(
                    serde_json::to_value(&catalog.packages[0].manifest).unwrap(),
                    manifest
                );
            }
        }
    }
}

#[test]
fn catalogue_et_paquet_signes_sur_les_octets_exacts() {
    let key = signer();
    let raw = signed(&key, &package());
    let mut store = index();
    store["packages"][0]["sha256"] = json!(sha256(&raw));
    let catalog = signed(&key, &store);
    let (public, index) = verify_index(&catalog, None).unwrap();
    assert_eq!(public, STANDARD.encode(key.public_key().as_ref()));
    assert_eq!(index.name, "Dépôt");
    let (actual, pkg) = verify_package(&raw, Some(&public)).unwrap();
    assert_eq!(actual, public);
    assert_eq!(index.packages[0].manifest, pkg.manifest);
    assert_eq!(index.packages[0].sha256, sha256(&raw));
    assert!(pkg.wasm.is_none());
    assert_eq!(
        serde_json::to_value(pkg.manifest).unwrap(),
        package()["manifest"]
    );
    assert_eq!(
        sha256(b"abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    assert!(verify_package(&catalog, None).is_err());
    assert!(verify_index(&raw, None).is_err());
    let other = STANDARD.encode(signer().public_key().as_ref());
    assert!(verify_index(&catalog, Some(&other)).is_err());
    assert!(verify_package(&raw, Some(&other)).is_err());
}

#[test]
fn main_tab_preserve_absence_et_booleens_dans_le_catalogue_et_le_paquet() {
    let key = signer();
    for expected in [None, Some(false), Some(true)] {
        let mut doc = package();
        if let Some(value) = expected {
            doc["manifest"]["mainTab"] = json!(value);
        }
        let raw = signed(&key, &doc);
        let mut store = index();
        store["packages"][0]["manifest"] = doc["manifest"].clone();
        store["packages"][0]["sha256"] = json!(sha256(&raw));
        let (public, catalog) = verify_index(&signed(&key, &store), None).unwrap();
        let (_, pkg) = verify_package(&raw, Some(&public)).unwrap();
        assert_eq!(catalog.packages[0].manifest, pkg.manifest);
        assert_eq!(pkg.manifest.main_tab, expected);
        assert_eq!(serde_json::to_value(pkg.manifest).unwrap(), doc["manifest"]);
    }
}

#[test]
fn main_tab_refuse_null_et_les_types_non_booleens() {
    let key = signer();
    for value in [
        Value::Null,
        json!(0),
        json!(1),
        json!("true"),
        json!([]),
        json!({}),
    ] {
        let mut doc = package();
        doc["manifest"]["mainTab"] = value.clone();
        let mut store = index();
        store["packages"][0]["manifest"]["mainTab"] = value;
        assert!(verify_package(&signed(&key, &doc), None).is_err());
        assert!(verify_index(&signed(&key, &store), None).is_err());
    }
}

#[test]
fn refuse_enveloppe_alteree_mal_encodee_ou_trop_grande() {
    let key = signer();
    let doc = package().to_string();
    let valid = envelope(&key, doc.as_bytes());
    for (field, value) in [
        ("publicKey", json!(STANDARD.encode([1; 31]))),
        ("signature", json!(STANDARD.encode([0; 64]))),
        (
            "signature",
            json!(valid["signature"].as_str().unwrap().trim_end_matches('=')),
        ),
        ("payload", json!(STANDARD.encode(format!(" {doc}")))),
        ("payload", json!("!!!!")),
        ("autre", json!(false)),
    ] {
        let mut changed = valid.clone();
        changed[field] = value;
        assert!(
            verify_package(changed.to_string().as_bytes(), None).is_err(),
            "{field}"
        );
    }
    let positional = json!([valid["publicKey"], valid["payload"], valid["signature"]]);
    assert!(verify_package(positional.to_string().as_bytes(), None).is_err());
    let mut raw = valid.to_string().into_bytes();
    raw.resize(MAX_ENVELOPE, b' ');
    verify_package(&raw, None).unwrap();
    raw.push(b' ');
    assert!(verify_package(&raw, None).is_err());
}

#[test]
fn refuse_champs_dupliques_inconnus_ou_du_mauvais_type() {
    let key = signer();
    let doc = package().to_string();
    for bad in [
        doc.replace("\"sdk\":2", "\"sdk\":2,\"sdk\":2"),
        doc.replace("\"label\":", "\"label\":\"A\",\"label\":"),
        format!("{doc}{{}}"),
    ] {
        let raw = envelope(&key, bad.as_bytes()).to_string();
        assert!(verify_package(raw.as_bytes(), None).is_err());
    }
    for (path, value) in [
        ("/format", json!("lavande-store/2")),
        ("/manifest/id", json!("greeting")),
        ("/manifest/id", json!("lavande-test")),
        ("/manifest/id", json!("9nom")),
        ("/manifest/id", json!("a/b")),
        ("/manifest/id", json!("a".repeat(49))),
        ("/manifest/author", json!("\nNom")),
        ("/manifest/name", json!("é".repeat(81))),
        ("/manifest/description", json!("x".repeat(301))),
        ("/manifest/category", json!("  ")),
        ("/manifest/sdk", json!(1)),
        ("/manifest/version", json!("01.2.3")),
        ("/manifest/permissions", json!(["network"])),
        (
            "/manifest/panel",
            json!(["template", "Nom", "OK", "{input}"]),
        ),
        ("/manifest/panel/kind", json!("script")),
        ("/manifest/panel/button", json!("")),
        ("/manifest/panel/label", json!("a".repeat(81))),
        ("/manifest/panel/template", json!("{input}{input}")),
        ("/manifest/panel/template", json!("{autre}")),
        ("/manifest/panel/template", json!("<b>{input}</b>")),
    ] {
        let mut doc = package();
        *doc.pointer_mut(path).unwrap() = value;
        assert!(verify_package(&signed(&key, &doc), None).is_err(), "{path}");
    }
    for path in ["", "/manifest", "/manifest/panel"] {
        let mut doc = package();
        doc.pointer_mut(path).unwrap()["autre"] = json!(true);
        assert!(verify_package(&signed(&key, &doc), None).is_err());
    }
}

#[test]
fn alias_limites_aux_routes_du_protocole_et_aux_permissions_exactes() {
    let key = signer();
    let mut doc = package();
    doc["manifest"]["permissions"] = json!(["credentials", "network", "remote_write"]);
    doc["manifest"]["panel"] = json!({
        "kind": "aliases", "infoPath": "/api/v1/umbra/info",
        "aliasesPath": "/api/v1/aliases", "activePath": "/api/v1/active-aliases"
    });
    let (_, pkg) = verify_package(&signed(&key, &doc), None).unwrap();
    assert_eq!(serde_json::to_value(pkg.manifest).unwrap(), doc["manifest"]);
    for (field, path) in [
        ("infoPath", "/api/v1/admin"),
        ("aliasesPath", "/api/v1/active-aliases"),
        ("activePath", "/api/v1/aliases"),
        ("infoPath", "/api/../admin/info"),
        ("infoPath", "/api/a..b/info"),
        ("infoPath", "/api/%2e%2e/info"),
        ("aliasesPath", "/api//aliases"),
        ("aliasesPath", "/api/v1/aliases/"),
        ("activePath", "https://example.org/api/v1/active-aliases"),
        ("activePath", "/api/v1?x=/active-aliases"),
    ] {
        let mut bad = doc.clone();
        bad["manifest"]["panel"][field] = json!(path);
        assert!(verify_package(&signed(&key, &bad), None).is_err(), "{path}");
    }
    for permissions in [
        json!([]),
        json!(["network", "credentials", "remote_write"]),
        json!(["credentials", "network", "remote_write", "settings"]),
        json!([{"credentials": null}, "network", "remote_write"]),
    ] {
        doc["manifest"]["permissions"] = permissions;
        assert!(verify_package(&signed(&key, &doc), None).is_err());
    }
}

#[test]
fn module_obligatoire_pour_wasm_seulement_et_borne_apres_decodage() {
    let key = signer();
    let mut doc = package();
    for value in [Value::Null, json!("YQ==")] {
        doc["wasm"] = value;
        assert!(verify_package(&signed(&key, &doc), None).is_err());
    }
    let mut doc = package();
    doc["manifest"]["panel"] = json!({"kind": "wasm", "label": "Texte", "button": "OK"});
    assert!(verify_package(&signed(&key, &doc), None).is_err());
    for encoded in [
        "".to_owned(),
        "YQ".to_owned(),
        "YR==".to_owned(),
        STANDARD.encode(vec![0; MAX_WASM + 1]),
    ] {
        doc["wasm"] = json!(encoded);
        assert!(verify_package(&signed(&key, &doc), None).is_err());
    }
    let bytes = vec![1; MAX_WASM];
    doc["wasm"] = json!(STANDARD.encode(&bytes));
    let (_, pkg) = verify_package(&signed(&key, &doc), None).unwrap();
    assert_eq!(pkg.wasm.unwrap(), bytes);
}

#[test]
fn catalogue_borne_sans_doublons_et_manifeste_valide() {
    let key = signer();
    for (path, value) in [
        ("/format", json!("lavande-ext/2")),
        ("/name", json!("a".repeat(81))),
        ("/packages/0/manifest/sdk", json!(3)),
        ("/packages/0/sha256", json!("A".repeat(64))),
        ("/packages/0/sha256", json!("a".repeat(63))),
    ] {
        let mut doc = index();
        *doc.pointer_mut(path).unwrap() = value;
        assert!(verify_index(&signed(&key, &doc), None).is_err(), "{path}");
    }
    let mut doc = index();
    let mut item = doc["packages"][0].clone();
    let entries = doc["packages"].as_array_mut().unwrap();
    for i in 1..100 {
        item["manifest"]["id"] = json!(format!("p{i}"));
        entries.push(item.clone());
    }
    verify_index(&signed(&key, &doc), None).unwrap();
    item["manifest"]["id"] = json!("dernier");
    doc["packages"].as_array_mut().unwrap().push(item);
    assert!(verify_index(&signed(&key, &doc), None).is_err());
    let mut doc = index();
    doc["packages"] = json!([doc["packages"][0], doc["packages"][0]]);
    assert!(verify_index(&signed(&key, &doc), None).is_err());
}

#[test]
fn versions_strictement_croissantes() {
    assert!(newer("1.10.0", "1.9.99"));
    assert!(newer("2.0.0", "1.99.99"));
    assert!(!newer("1.0.0", "1.0.0"));
    assert!(!newer("1.0.9", "1.0.10"));
    for bad in [
        "",
        "1.2",
        "1.2.3.4",
        "1..2",
        "+1.2.3",
        "1.02.3",
        "1.2.3-beta",
        "18446744073709551616.0.0",
    ] {
        assert!(!newer(bad, "0.0.0"));
        assert!(!newer("9.9.9", bad));
    }
}
