use super::{run, validate, MAX_MODULE};

fn wasm(source: &str) -> Vec<u8> {
    wat::parse_str(source).unwrap()
}

fn module(declarations: &str, body: &str) -> Vec<u8> {
    wasm(&format!(
        r#"(module {declarations}
            (memory (export "memory") 1)
            (func (export "run") (param i32) (result i32) {body}))"#
    ))
}

fn refuse(bytes: &[u8]) {
    assert!(validate(bytes).is_err());
    assert!(run(bytes, "").is_err());
}

#[test]
fn aller_retour_en_octets_et_limites_inclusives() {
    let echo = module("", "local.get 0");
    validate(&echo).unwrap();
    let limite = "é".repeat(2048);
    for input in ["", "a\0🪻é", &limite] {
        assert_eq!(run(&echo, input).unwrap(), input);
    }
    assert!(run(&echo, &(limite + "a")).is_err());
}

#[test]
fn adresse_zero_et_memoire_neuve_a_chaque_appel() {
    let bytes = module(r#"(data (i32.const 0) "abc")"#, "i32.const 3");
    assert_eq!(run(&bytes, "xy").unwrap(), "xyc");
    assert_eq!(run(&bytes, "").unwrap(), "abc");
    let bytes = module("", "i32.const 0 i32.const 90 i32.store8 local.get 0");
    assert_eq!(run(&bytes, "abc").unwrap(), "Zbc");
}

#[test]
fn exige_un_binaire_valide_et_borne_avant_compilation() {
    refuse(&[]);
    refuse(br#"(module (memory (export "memory") 1) (func (export "run") (param i32) (result i32) local.get 0))"#);
    let bytes = module("", "local.get 0");
    refuse(&bytes[..bytes.len() - 1]);
    refuse(&module("(func (result i32) i64.const 0)", "local.get 0"));

    let padded = |n| {
        wasm(&format!(
            r#"(module (memory (export "memory") 2)
                (data (i32.const 0) "{}")
                (func (export "run") (param i32) (result i32) local.get 0))"#,
            "x".repeat(n)
        ))
    };
    let overhead = padded(MAX_MODULE).len() - MAX_MODULE;
    let exact = padded(MAX_MODULE - overhead);
    assert_eq!(exact.len(), MAX_MODULE);
    validate(&exact).unwrap();
    refuse(&padded(MAX_MODULE - overhead + 1));
}

#[test]
fn aucun_import_meme_inutilise() {
    for import in [
        r#"(import "wasi_snapshot_preview1" "fd_write" (func))"#,
        r#"(import "env" "log" (func (param i32)))"#,
        r#"(import "host" "secret" (global i32))"#,
        r#"(import "host" "table" (table 1 funcref))"#,
    ] {
        refuse(&module(import, "local.get 0"));
    }
    refuse(&wasm(
        r#"(module (import "env" "mem" (memory 1)) (export "memory" (memory 0))
            (func (export "run") (param i32) (result i32) local.get 0))"#,
    ));
}

#[test]
fn impose_les_exports_et_la_signature_exacte() {
    for export in [
        "",
        r#"(global (export "run") i32 (i32.const 0))"#,
        r#"(func (export "run") (result i32) i32.const 0)"#,
        r#"(func (export "run") (param i64) (result i32) i32.const 0)"#,
        r#"(func (export "run") (param i32) (result i64) i64.const 0)"#,
        r#"(func (export "run") (param i32))"#,
    ] {
        refuse(&wasm(&format!(
            r#"(module (memory (export "memory") 1) {export})"#
        )));
    }
    for memory in [
        "",
        "(memory 1)",
        r#"(global (export "memory") i32 (i32.const 0))"#,
        r#"(memory (export "memory") 0)"#,
        r#"(memory (export "memory") 17)"#,
        r#"(memory (export "memory") 1 17)"#,
        r#"(memory (export "memory") i64 1)"#,
        r#"(memory (export "memory") 1) (memory 1)"#,
    ] {
        refuse(&wasm(&format!(
            r#"(module {memory} (func (export "run") (param i32) (result i32) local.get 0))"#
        )));
    }
}

#[test]
fn interdit_start_meme_avant_activation() {
    for init in ["", "loop br 0 end", "i32.const 16 memory.grow drop"] {
        refuse(&module(
            &format!("(func $init {init}) (start $init)"),
            "local.get 0",
        ));
    }
}

#[test]
fn borne_tables_et_segments_des_l_initialisation() {
    for declaration in [
        "(table 4097 funcref)",
        "(table 1 funcref) (table 1 funcref)",
        "(table 1 funcref) (elem (i32.const 1) func 0)",
        r#"(data (i32.const 65535) "ab")"#,
    ] {
        refuse(&module(declaration, "local.get 0"));
    }
    refuse(&module(
        &"(global i32 (i32.const 0))".repeat(1001),
        "local.get 0",
    ));
}

#[test]
fn borne_la_croissance_meme_sans_maximum_declare() {
    let ok = module("", "i32.const 15 memory.grow drop memory.size");
    assert_eq!(run(&ok, "").unwrap().len(), 16);
    let mem = module("", "i32.const 16 memory.grow drop i32.const 0");
    let table = module(
        "(table 4096 funcref)",
        "ref.null func i32.const 1 table.grow drop i32.const 0",
    );
    for bytes in [mem, table] {
        validate(&bytes).unwrap();
        assert!(run(&bytes, "").is_err());
    }
}

#[test]
fn interrompt_la_boucle_la_recursion_et_les_acces_hors_memoire() {
    let boucle = module("", "loop br 0 end i32.const 0");
    validate(&boucle).unwrap();
    assert_eq!(
        run(&boucle, "").unwrap_err().message(),
        "Limite de calcul WebAssembly dépassée."
    );
    for body in [
        "local.get 0 call 0",
        "i32.const 65536 i32.load",
        "unreachable",
    ] {
        let bytes = module("", body);
        validate(&bytes).unwrap();
        assert!(run(&bytes, "").is_err());
    }
}

#[test]
fn rejette_longueur_invalide_et_utf8_tronque() {
    for len in [-1, 4097, i32::MAX] {
        assert!(run(&module("", &format!("i32.const {len}")), "").is_err());
    }
    assert!(run(&module("", "i32.const 1"), "é").is_err());
}
