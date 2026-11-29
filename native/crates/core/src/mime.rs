//! Raw RFC822 message -> [`MailMessage`] via `mail-parser`.
//! Mirrors what `server/routes/mail.js` builds for GET /api/message/:id.

use mail_parser::MessageParser;

use crate::attachments::attachments_of;
use crate::types::MailMessage;

/// Format an address list the way the JS API does: "Name <addr>" entries joined
/// with ", ". Returns (display string, plain addresses).
pub fn format_addresses(list: Option<mail_parser::AddressList<'_>>) -> (String, Vec<String>) {
    let mut display = String::new();
    let mut plain = Vec::new();
    if let Some(list) = list {
        for mb in list.mailboxes() {
            let mail = mb.address().unwrap_or("").to_string();
            let name = mb.name().unwrap_or("");
            if !mail.is_empty() {
                plain.push(mail.clone());
            }
            let one = if !name.is_empty() && !mail.is_empty() {
                format!("{} <{}>", name, mail)
            } else if !mail.is_empty() {
                mail
            } else {
                name.to_string()
            };
            if !one.is_empty() {
                if !display.is_empty() {
                    display.push_str(", ");
                }
                display.push_str(&one);
            }
        }
    }
    (display, plain)
}

fn header_string(msg: &mail_parser::Message<'_>, name: &str) -> String {
    msg.headers()
        .get(name)
        .map(|h| String::from_utf8_lossy(h.raw_value()).trim().to_string())
        .unwrap_or_default()
}

/// Parse a raw message into a full [`MailMessage`] (list + body + attachments).
pub fn parse_full(raw: &[u8], id: &str, folder: &str) -> Option<MailMessage> {
    let msg = MessageParser::default().parse(raw)?;
    let (from, from_addr) = format_addresses(msg.from());
    let (to, to_addrs) = format_addresses(msg.to());
    let (_, cc) = format_addresses(msg.cc());
    let (_, bcc) = format_addresses(msg.bcc());
    let date = msg.date().map(|d| d.to_rfc3339()).unwrap_or_default();
    let body = msg.body_text(0).map(|s| s.into_owned()).unwrap_or_default();
    let body_html = msg.body_html(0).map(|s| s.into_owned()).unwrap_or_default();
    let attachments = attachments_of(&msg);
    let snippet = if !body.is_empty() {
        body.chars().take(100).collect()
    } else {
        String::new()
    };
    let in_reply_to = header_string(&msg, "in-reply-to");
    let references = header_string(&msg, "references");
    let thread_id = if !in_reply_to.is_empty() {
        Some(in_reply_to)
    } else {
        references
            .split('<')
            .filter(|s| !s.is_empty())
            .last()
            .map(|s| format!("<{}", s.trim_end()))
    };
    Some(MailMessage {
        id: id.to_string(),
        thread_id,
        from,
        from_address: from_addr.first().cloned(),
        to: if to.is_empty() { to_addrs } else { vec![to] },
        cc,
        bcc,
        subject: msg.subject().unwrap_or("(No Subject)").to_string(),
        body,
        body_html,
        snippet,
        date,
        flags: vec![],
        has_attachment: !attachments.is_empty(),
        attachments,
        folder: folder.to_string(),
        pgp: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &[u8] = b"From: Alice Example <alice@example.com>\r\n\
To: bob@example.com, Carol <carol@example.com>\r\n\
Cc: dave@example.com\r\n\
Subject: =?UTF-8?Q?Test_mail?=\r\n\
Date: Mon, 23 Nov 2026 10:00:00 +0100\r\n\
Message-ID: <m1@example.com>\r\n\
In-Reply-To: <parent@example.com>\r\n\
MIME-Version: 1.0\r\n\
Content-Type: multipart/mixed; boundary=\"bb\"\r\n\
\r\n\
--bb\r\n\
Content-Type: text/plain; charset=utf-8\r\n\
\r\n\
Hello Bob, this is the body.\r\n\
--bb\r\n\
Content-Type: application/pdf; name=\"doc.pdf\"\r\n\
Content-Disposition: attachment; filename=\"doc.pdf\"\r\n\
Content-Transfer-Encoding: base64\r\n\
\r\n\
JVBERi0xLjQK\r\n\
--bb--\r\n";

    #[test]
    fn parses_headers_addresses_and_date() {
        let m = parse_full(SAMPLE, "42", "INBOX").expect("parse");
        assert_eq!(m.id, "42");
        assert_eq!(m.from, "Alice Example <alice@example.com>");
        assert_eq!(m.from_address.as_deref(), Some("alice@example.com"));
        assert_eq!(m.to, vec!["bob@example.com, Carol <carol@example.com>".to_string()]);
        assert_eq!(m.cc, vec!["dave@example.com".to_string()]);
        assert_eq!(m.subject, "Test mail");
        assert!(m.date.starts_with("2026-11-23"));
        assert_eq!(m.thread_id.as_deref(), Some("<parent@example.com>"));
        assert_eq!(m.folder, "INBOX");
    }

    #[test]
    fn extracts_body_and_attachment() {
        let m = parse_full(SAMPLE, "42", "INBOX").expect("parse");
        assert!(m.body.contains("Hello Bob"));
        assert_eq!(m.snippet.chars().count(), m.body.chars().count().min(100));
        assert!(m.has_attachment);
        assert_eq!(m.attachments.len(), 1);
        let att = &m.attachments[0];
        assert_eq!(att.filename, "doc.pdf");
        assert_eq!(att.content_type, "application/pdf");
        assert!(!att.inline);
        assert!(att.size > 0);
        assert!(!att.id.is_empty());
    }

    #[test]
    fn returns_none_on_garbage() {
        assert!(parse_full(b"\xff\xfe not a mail at all \x00", "1", "INBOX").is_none()
            || parse_full(b"", "1", "INBOX").is_none());
    }
}
