//! Contraintes du format JSON qui ne sont pas imposées par les dérivations Serde.

use std::fmt;
use std::marker::PhantomData;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::de::{
    value::MapAccessDeserializer, Error, IntoDeserializer, MapAccess, SeqAccess, Visitor,
};
use serde::{Deserialize, Deserializer};

use super::{invalid, ApiError, Capability, Item, MAX_WASM};

pub(super) fn parse<'de, T: Deserialize<'de>>(raw: &'de [u8]) -> Result<T, ApiError> {
    let mut decoder = serde_json::Deserializer::from_slice(raw);
    let value = object(&mut decoder).map_err(|_| invalid("Document d’extension invalide."))?;
    decoder
        .end()
        .map_err(|_| invalid("Données après le document d’extension."))?;
    Ok(value)
}

// Une structure Serde accepte aussi un tableau positionnel. Exiger un objet,
// sans passer par Value qui écraserait les clés dupliquées.
pub(super) fn object<'de, D, T>(decoder: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    struct Object<T>(PhantomData<T>);
    impl<'de, T: Deserialize<'de>> Visitor<'de> for Object<T> {
        type Value = T;

        fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
            f.write_str("un objet JSON")
        }

        fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<T, M::Error> {
            T::deserialize(MapAccessDeserializer::new(map))
        }
    }
    decoder.deserialize_map(Object(PhantomData))
}

fn list<'de, D, T>(decoder: D, max: usize) -> Result<Vec<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    struct List<T>(usize, PhantomData<T>);
    impl<'de, T: Deserialize<'de>> Visitor<'de> for List<T> {
        type Value = Vec<T>;

        fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
            write!(f, "au plus {} éléments", self.0)
        }

        fn visit_seq<S: SeqAccess<'de>>(self, mut seq: S) -> Result<Vec<T>, S::Error> {
            let mut values = Vec::new();
            while let Some(value) = seq.next_element()? {
                if values.len() == self.0 {
                    return Err(S::Error::custom("Trop d’éléments."));
                }
                values.push(value);
            }
            Ok(values)
        }
    }
    decoder.deserialize_seq(List(max, PhantomData))
}

pub(super) fn packages<'de, D: Deserializer<'de>>(decoder: D) -> Result<Vec<Item>, D::Error> {
    #[derive(Deserialize)]
    struct Entry(#[serde(deserialize_with = "object")] Item);
    let entries: Vec<Entry> = list(decoder, 100)?;
    Ok(entries.into_iter().map(|entry| entry.0).collect())
}

pub(super) fn permissions<'de, D: Deserializer<'de>>(
    decoder: D,
) -> Result<Vec<Capability>, D::Error> {
    let names: Vec<String> = list(decoder, 3)?;
    names
        .into_iter()
        .map(|name| Capability::deserialize(name.into_deserializer()))
        .collect()
}

// L’absence du champ est permise, mais jamais un `null` explicite.
pub(super) fn main_tab<'de, D: Deserializer<'de>>(decoder: D) -> Result<Option<bool>, D::Error> {
    bool::deserialize(decoder).map(Some)
}

pub(super) fn wasm<'de, D: Deserializer<'de>>(decoder: D) -> Result<Option<Vec<u8>>, D::Error> {
    let encoded = String::deserialize(decoder)?;
    if encoded.is_empty() || encoded.len() > MAX_WASM.div_ceil(3) * 4 {
        return Err(D::Error::custom("Taille du module invalide."));
    }
    let bytes = STANDARD.decode(encoded).map_err(D::Error::custom)?;
    if bytes.len() > MAX_WASM {
        return Err(D::Error::custom("Module trop volumineux."));
    }
    Ok(Some(bytes))
}
