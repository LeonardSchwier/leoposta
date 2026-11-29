//! leoposta-cli — dev CLI for the native Rust implementation (WIP).
//!
//! Config comes from env (same vars the desktop bundle uses):
//!   LEOPOSTA_IMAP_HOST / _PORT / _TLS / _USER / _PASS
//!
//! Usage:
//!   leoposta-cli folders
//!   leoposta-cli list [FOLDER] [LIMIT]
//!   leoposta-cli show FOLDER UID

use anyhow::{Context, Result};
use leoposta_imap::{ImapClient, ImapConfig};

#[tokio::main]
async fn main() -> Result<()> {
    let cfg = ImapConfig::from_env()?;
    let mut client = ImapClient::connect(&cfg).await?;
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(|s| s.as_str()) {
        Some("folders") => {
            let folders = client.list_folders().await?;
            println!("{}", serde_json::to_string_pretty(&folders)?);
        }
        Some("list") => {
            let folder = args.get(1).cloned().unwrap_or_else(|| "INBOX".into());
            let limit: u32 = args.get(2).and_then(|s| s.parse().ok()).unwrap_or(50);
            let (messages, unseen) = client.list_messages(&folder, limit, 0).await?;
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({ "folder": folder, "unseen": unseen, "messages": messages }))?
            );
        }
        Some("show") => {
            let folder = args.get(1).cloned().context("folder?")?;
            let uid = args.get(2).cloned().context("uid?")?;
            let msg = client.fetch_full(&folder, &uid, None).await?;
            println!("{}", serde_json::to_string_pretty(&msg)?);
        }
        _ => {
            eprintln!("usage: leoposta-cli <folders|list [FOLDER] [LIMIT]|show FOLDER UID>");
            std::process::exit(2);
        }
    }
    client.logout().await.ok();
    Ok(())
}
