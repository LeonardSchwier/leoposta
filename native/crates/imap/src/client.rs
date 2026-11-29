//! The async IMAP session wrapper. TLS via rustls (ring), cleartext for the
//! dummy/test server. Mirrors the operations `server/routes/mail.js` exposes.

use std::net::ToSocketAddrs;
use std::sync::Arc;

use anyhow::{Context, Result};
use async_imap::Client;
use futures_util::{StreamExt, TryStreamExt};
use leoposta_core::{Folder, MailMessage};
use rustls::pki_types::ServerName;
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;

use crate::map;

#[derive(Debug, Clone)]
pub struct ImapConfig {
    pub host: String,
    pub port: u16,
    pub tls: bool,
    pub user: String,
    pub pass: String,
}

impl ImapConfig {
    /// From the same env vars the desktop bundle uses (LEOPOSTA_IMAP_*).
    pub fn from_env() -> Result<Self> {
        Ok(Self {
            host: std::env::var("LEOPOSTA_IMAP_HOST").context("LEOPOSTA_IMAP_HOST missing")?,
            port: std::env::var("LEOPOSTA_IMAP_PORT")
                .ok()
                .and_then(|p| p.parse().ok())
                .unwrap_or(993),
            tls: std::env::var("LEOPOSTA_IMAP_TLS").map(|v| v != "false" && v != "0").unwrap_or(true),
            user: std::env::var("LEOPOSTA_IMAP_USER").context("LEOPOSTA_IMAP_USER missing")?,
            pass: std::env::var("LEOPOSTA_IMAP_PASS").context("LEOPOSTA_IMAP_PASS missing")?,
        })
    }
}

/// Object-safe combination of tokio's async stream traits, so one session type
/// covers both the cleartext and the TLS stream.
pub trait AnyStream: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + std::fmt::Debug {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + std::fmt::Debug> AnyStream for T {}

pub struct ImapClient {
    session: async_imap::Session<Box<dyn AnyStream>>,
}

impl ImapClient {
    /// Connect, read the greeting, log in.
    pub async fn connect(cfg: &ImapConfig) -> Result<Self> {
        let addr = (cfg.host.as_str(), cfg.port)
            .to_socket_addrs()?
            .next()
            .context("cannot resolve host")?;
        let tcp = TcpStream::connect(addr).await.context("tcp connect failed")?;
        tcp.set_nodelay(true).ok();

        let boxed: Box<dyn AnyStream> = if cfg.tls {
            let mut roots = rustls::RootCertStore::empty();
            roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
            let connector = TlsConnector::from(Arc::new(
                rustls::ClientConfig::builder()
                    .with_root_certificates(roots)
                    .with_no_client_auth(),
            ));
            let server_name = ServerName::try_from(cfg.host.clone()).context("bad server name")?;
            let tls = connector.connect(server_name, tcp).await.context("tls handshake failed")?;
            Box::new(tls)
        } else {
            Box::new(tcp)
        };

        let mut client = Client::new(boxed);
        let _greeting = client.read_response().await.context("no greeting")?;
        let session = client
            .login(&cfg.user, &cfg.pass)
            .await
            .map_err(|(e, _c)| anyhow::anyhow!("login failed: {e}"))?;
        Ok(Self { session })
    }

    pub async fn list_folders(&mut self) -> Result<Vec<Folder>> {
        let mut names = self.session.list(Some(""), Some("*")).await?;
        let mut out = Vec::new();
        while let Some(name) = names.try_next().await? {
            out.push(map::folder_from_name(&name, None));
        }
        out.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(out)
    }

    /// Unseen count of a mailbox via STATUS (best effort).
    pub async fn unseen(&mut self, folder: &str) -> Option<u32> {
        self.session.status(folder, "(UNSEEN)").await.ok()?.unseen
    }

    /// List a folder's messages, newest first (like GET /api/messages).
    pub async fn list_messages(&mut self, folder: &str, limit: u32, offset: u32) -> Result<(Vec<MailMessage>, Option<u32>)> {
        let mailbox = self.session.select(folder).await.context("SELECT failed")?;
        let exists = mailbox.exists;
        let unseen = self.unseen(folder).await;
        let mut messages = Vec::new();
        if let Some((start, end)) = map::message_range(exists, limit, offset) {
            let range = format!("{}:{}", start, end);
            let mut stream = self.session.fetch(range, "UID FLAGS ENVELOPE INTERNALDATE RFC822.SIZE").await?;
            while let Some(fetch) = stream.try_next().await? {
                if let Some(mut m) = map::summary_from_fetch(&fetch, folder) {
                    if m.date.is_empty() {
                        if let Some(d) = fetch.internal_date() {
                            m.date = d.to_rfc3339();
                        }
                    }
                    messages.push(m);
                }
            }
        }
        map::sort_newest_first(&mut messages);
        Ok((messages, unseen))
    }

    /// Fetch one full message source (RFC822) by UID and parse it.
    pub async fn fetch_full(
        &mut self,
        folder: &str,
        uid: &str,
        key: Option<&pgp::composed::SignedSecretKey>,
    ) -> Result<MailMessage> {
        self.session.select(folder).await.context("SELECT failed")?;
        let mut stream = self.session.uid_fetch(uid, "(UID FLAGS RFC822)").await?;
        let fetch = stream.try_next().await?.context("message not found")?;
        let raw = fetch.body().context("no body in fetch")?;
        let mut msg = leoposta_core::mime::parse_full(raw, uid, folder).context("parse failed")?;
        msg.flags = map::flags_of(&fetch);
        if msg.date.is_empty() {
            if let Some(d) = fetch.internal_date() {
                msg.date = d.to_rfc3339();
            }
        }
        if let Some(k) = key {
            let text = String::from_utf8_lossy(raw).into_owned();
            msg.pgp = leoposta_core::pgp::process_pgp(&text, Some(k), &pgp::types::Password::empty());
        }
        Ok(msg)
    }

    /// UID MOVE (RFC 6851) when the server supports it, else COPY+STORE \Deleted+EXPUNGE.
    pub async fn move_messages(&mut self, folder: &str, uids: &str, dest: &str) -> Result<()> {
        self.session.select(folder).await?;
        match self.session.uid_mv(uids, dest).await {
            Ok(_) => Ok(()),
            Err(_) => {
                self.session.uid_copy(uids, dest).await?;
                {
                    let st = self.session.uid_store(uids, "+FLAGS (\\Deleted)").await?;
                    tokio::pin!(st);
                    while st.try_next().await?.is_some() {}
                }
                let ex = self.session.expunge().await?;
                tokio::pin!(ex);
                while ex.try_next().await?.is_some() {}
                Ok(())
            }
        }
    }

    /// Delete = move to Trash (server decides; JS side does the same).
    pub async fn delete_messages(&mut self, folder: &str, uids: &str, trash: &str) -> Result<()> {
        self.move_messages(folder, uids, trash).await
    }

    pub async fn set_flags(&mut self, folder: &str, uids: &str, add: &[&str], remove: &[&str]) -> Result<()> {
        self.session.select(folder).await?;
        if !add.is_empty() {
            {
                let st = self.session.uid_store(uids, &format!("+FLAGS ({})", add.join(" "))).await?;
                tokio::pin!(st);
                while st.try_next().await?.is_some() {}
            }
        }
        if !remove.is_empty() {
            {
                let st = self.session.uid_store(uids, &format!("-FLAGS ({})", remove.join(" "))).await?;
                tokio::pin!(st);
                while st.try_next().await?.is_some() {}
            }
        }
        Ok(())
    }

    pub async fn logout(mut self) -> Result<()> {
        self.session.logout().await?;
        Ok(())
    }
}
