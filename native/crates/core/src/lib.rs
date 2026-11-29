//! leoposta-core — pure mail logic for the native Rust implementation (WIP).
//! No I/O, no network: everything here is unit-testable with synthetic input.

pub mod attachments;
pub mod mime;
pub mod pgp;
pub mod sanitize;
pub mod types;

pub use types::*;
