//! SDK 2 : une instance isolée par appel, sans fonctions de l’hôte ni WASI.
//!
//! Wasmi 2.0.6 sans fonctionnalités par défaut exige `portable-dispatch` ici :
//! sans optimisation des appels terminaux, le dispatch récursif peut épuiser
//! la pile native avant le fuel, indépendamment des limites de pile Wasm.

use crate::error::ApiError;
use wasmi::{
    CompilationMode, Config, EnforcedLimits, Engine, Instance, Memory, Module, Store, StoreLimits,
    StoreLimitsBuilder, TrapCode, TypedFunc,
};

const MAX_MODULE: usize = 128 * 1024;
const MAX_TEXT: usize = 4096;
const MAX_PAGES: usize = 16;
const FUEL: u64 = 1_000_000;

struct Sandbox {
    store: Store<StoreLimits>,
    memory: Memory,
    run: TypedFunc<i32, i32>,
}

fn invalid(message: &'static str) -> ApiError {
    ApiError::bad_request("extension", message)
}

fn instantiate(bytes: &[u8]) -> Result<Sandbox, ApiError> {
    if bytes.len() > MAX_MODULE {
        return Err(invalid(
            "Module WebAssembly trop volumineux (128 Kio maximum).",
        ));
    }
    if !bytes.starts_with(b"\0asm\x01\0\0\0") {
        return Err(invalid("Binaire WebAssembly invalide."));
    }

    // La validation et les segments initiaux ne sont pas facturés en fuel.
    // Borner leur structure et interdire tout démarrage implicite à l’inspection.
    let mut config = Config::default();
    config
        .enforced_limits(EnforcedLimits::strict())
        .ignore_custom_sections(true)
        .allow_start_fn(false)
        .wasm_extended_const(false)
        .wasm_multi_memory(false)
        .wasm_custom_page_sizes(false)
        .set_max_recursion_depth(128)
        .set_max_stack_height(64 * 1024)
        .compilation_mode(CompilationMode::LazyTranslation)
        .consume_fuel(true);
    let engine = Engine::new(&config);
    let module = Module::new(&engine, bytes)
        .map_err(|_| invalid("Module WebAssembly invalide ou non autorisé."))?;
    if module.imports().next().is_some() {
        return Err(invalid("Les imports WebAssembly sont interdits."));
    }

    // Le limiteur s’applique dès l’allocation, même sans maximum déclaré.
    let limits = StoreLimitsBuilder::new()
        .instances(1)
        .memories(1)
        .memory_size(MAX_PAGES * 65_536)
        .tables(1)
        .table_elements(4096)
        .trap_on_grow_failure(true)
        .build();
    let mut store = Store::new(&engine, limits);
    store.limiter(|limits| limits);
    store.set_fuel(FUEL).map_err(|_| {
        ApiError::internal("extension", "Limite de calcul WebAssembly indisponible.")
    })?;
    let instance = Instance::new(&mut store, &module, &[])
        .map_err(|_| invalid("Initialisation WebAssembly impossible ou hors limites."))?;
    let memory = instance
        .get_memory(&store, "memory")
        .ok_or_else(|| invalid("Mémoire WebAssembly « memory » manquante."))?;
    let ty = memory.ty(&store);
    if ty.is_64() || ty.minimum() == 0 || ty.maximum().is_some_and(|n| n > MAX_PAGES as u64) {
        return Err(invalid(
            "Mémoire WebAssembly attendue : 1 à 16 pages de 64 Kio.",
        ));
    }
    let run = instance
        .get_typed_func::<i32, i32>(&store, "run")
        .map_err(|_| invalid("Fonction WebAssembly « run(i32) -> i32 » attendue."))?;
    Ok(Sandbox { store, memory, run })
}

pub(super) fn validate(bytes: &[u8]) -> Result<(), ApiError> {
    instantiate(bytes).map(|_| ())
}

pub(super) fn run(bytes: &[u8], input: &str) -> Result<String, ApiError> {
    if input.len() > MAX_TEXT {
        return Err(invalid(
            "Entrée WebAssembly trop longue (4096 octets maximum).",
        ));
    }
    let Sandbox {
        mut store,
        memory,
        run,
    } = instantiate(bytes)?;
    memory
        .write(&mut store, 0, input.as_bytes())
        .map_err(|_| invalid("Écriture de l’entrée WebAssembly impossible."))?;
    let len = run.call(&mut store, input.len() as i32).map_err(|err| {
        if err.as_trap_code() == Some(TrapCode::OutOfFuel) {
            invalid("Limite de calcul WebAssembly dépassée.")
        } else {
            invalid("Exécution WebAssembly interrompue.")
        }
    })?;
    if !(0..=MAX_TEXT as i32).contains(&len) {
        return Err(invalid("Longueur de sortie WebAssembly invalide."));
    }
    let output = memory
        .data(&store)
        .get(..len as usize)
        .ok_or_else(|| invalid("Sortie WebAssembly hors mémoire."))?;
    std::str::from_utf8(output)
        .map(str::to_owned)
        .map_err(|_| invalid("Sortie WebAssembly non UTF-8."))
}

#[cfg(test)]
mod tests;
