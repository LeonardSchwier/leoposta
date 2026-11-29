//! leoposta-imap — async IMAP client for native leoposta (WIP, milestone 1:
//! connect/login, folder list, message list, full fetch, move, flags, delete).

pub mod client;
pub mod map;

pub use client::{ImapClient, ImapConfig};
