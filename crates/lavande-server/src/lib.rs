//! Bibliothèque de l'hôte serveur : l'arbre des modules vit ici pour que le
//! binaire (`main.rs`, réduit au démarrage) et les tests d'intégration
//! partagent le même code — un binaire seul ne s'importe pas. C'est aussi ce
//! que la Phase 4c branchera sur les routes et les workers.

pub mod ai;
pub mod ai_api;
pub mod ai_workers;
pub mod auth;
pub mod backup;
pub mod calendar;
pub mod config;
pub mod db;
pub mod devices;
pub mod health;
pub mod planning;
pub mod prefs;
pub mod push;
pub mod state;
pub mod webmail;
pub mod widget_api;
