//! Attachment extraction from a parsed message.
//!
//! Ids are the parser's stable part ids (`PartId`), unique per message — the
//! Rust-side equivalent of the IMAP partSequence the JS backend uses. A future
//! download route maps id -> part bytes; for now `part_bytes` gives direct
//! access in-process.

use mail_parser::Message;

use crate::types::Attachment;

/// True when a part is an inline (CID) resource rather than a file attachment.
fn is_inline(part: &mail_parser::MessagePart<'_>) -> bool {
    let disp = part
        .headers()
        .get("content-disposition")
        .map(|h| String::from_utf8_lossy(h.raw_value()).to_lowercase())
        .unwrap_or_default();
    disp.trim_start().starts_with("inline")
}

pub fn attachments_of(msg: &Message<'_>) -> Vec<Attachment> {
    msg.parts()
        .filter(|p| p.attachment_name().is_some())
        .map(|part| {
            let filename = part
                .attachment_name()
                .map(|s| s.to_string())
                .unwrap_or_else(|| "attachment".to_string());
            let content_type = part
                .content_type()
                .map(|ct| match ct.subtype() {
                    Some(sub) => format!("{}/{}", ct.ctype(), sub),
                    None => ct.ctype().to_string(),
                })
                .unwrap_or_else(|| "application/octet-stream".to_string());
            Attachment {
                id: part.id().to_string(),
                filename,
                content_type,
                size: part.raw_body().len(),
                content_id: part.content_id().map(|s| s.to_string()),
                inline: is_inline(&part),
            }
        })
        .collect()
}

/// The raw bytes of one attachment part, looked up by id.
pub fn part_bytes<'m>(msg: &'m Message<'m>, id: &str) -> Option<&'m [u8]> {
    let wanted: u32 = id.parse().ok()?;
    msg.parts().find(|p| p.id() == wanted).map(|p| p.raw_body())
}

#[cfg(test)]
mod tests {
    use mail_parser::MessageParser;

    use super::*;

    const SAMPLE: &[u8] = b"From: a@example.com\r\nSubject: s\r\nMIME-Version: 1.0\r\n\
Content-Type: multipart/mixed; boundary=\"x\"\r\n\r\n\
--x\r\nContent-Type: text/plain\r\n\r\nhi\r\n\
--x\r\nContent-Type: image/png\r\nContent-Disposition: inline; filename=\"logo.png\"\r\nContent-ID: <logo@cid>\r\n\r\nPNGDATA\r\n\
--x\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename=\"a.txt\"\r\n\r\nATTACH\r\n--x--\r\n";

    #[test]
    fn marks_inline_vs_attachment_and_resolves_bytes() {
        let msg = MessageParser::default().parse(SAMPLE).unwrap();
        let atts = attachments_of(&msg);
        assert_eq!(atts.len(), 2);
        let inline = atts.iter().find(|a| a.filename == "logo.png").unwrap();
        assert!(inline.inline);
        assert_eq!(inline.content_id.as_deref(), Some("logo@cid"));
        assert_eq!(inline.content_type, "image/png");
        let file = atts.iter().find(|a| a.filename == "a.txt").unwrap();
        assert!(!file.inline);
        assert_eq!(part_bytes(&msg, &file.id), Some(&b"ATTACH"[..]));
        assert_eq!(part_bytes(&msg, "999"), None);
    }
}
