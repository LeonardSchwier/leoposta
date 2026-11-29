//! Pure mapping helpers between IMAP types and leoposta-core types.
//! Everything here is unit-tested without a server.

use async_imap::types::{Fetch, Flag, Name};
use leoposta_core::{Folder, MailMessage};

/// IMAP flag -> the API's flag spelling (the JS side normalizes to the
/// backslashed form, e.g. `\Seen`).
pub fn normalize_flag(flag: &Flag<'_>) -> String {
    match flag {
        Flag::Seen => "\\Seen".to_string(),
        Flag::Flagged => "\\Flagged".to_string(),
        Flag::Deleted => "\\Deleted".to_string(),
        Flag::Answered => "\\Answered".to_string(),
        Flag::Draft => "\\Draft".to_string(),
        Flag::Recent => "\\Recent".to_string(),
        Flag::MayCreate => "\\*".to_string(),
        Flag::Custom(c) => c.to_string(),
    }
}

pub fn flags_of(fetch: &Fetch) -> Vec<String> {
    fetch.flags().map(|f| normalize_flag(&f)).collect()
}

/// Format an imap_proto address as "Name <mailbox@host>".
pub fn format_addr(addr: &imap_proto::Address<'_>) -> String {
    let mail = match (&addr.mailbox, &addr.host) {
        (Some(m), Some(h)) => format!("{}@{}", String::from_utf8_lossy(m), String::from_utf8_lossy(h)),
        _ => String::new(),
    };
    let name = addr.name.as_ref().map(|n| String::from_utf8_lossy(n)).unwrap_or_default();
    match (name.is_empty(), mail.is_empty()) {
        (true, true) => String::new(),
        (false, true) => name.to_string(),
        (true, false) => mail,
        (false, false) => format!("{} <{}>", name, mail),
    }
}

/// Build a list-level message summary from a FETCH response (no body).
pub fn summary_from_fetch(fetch: &Fetch, folder: &str) -> Option<MailMessage> {
    let uid = fetch.uid?;
    let env = fetch.envelope()?;
    let from = env
        .from
        .as_ref()
        .map(|addrs| addrs.iter().map(format_addr).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(", "))
        .unwrap_or_default();
    let to = env
        .to
        .as_ref()
        .map(|addrs| addrs.iter().map(format_addr).filter(|s| !s.is_empty()).collect::<Vec<_>>())
        .unwrap_or_default();
    let cc = env
        .cc
        .as_ref()
        .map(|addrs| addrs.iter().map(format_addr).filter(|s| !s.is_empty()).collect::<Vec<_>>())
        .unwrap_or_default();
    let date = env.date.as_ref().map(|d| String::from_utf8_lossy(d).to_string()).unwrap_or_default();
    let thread_id = env.in_reply_to.as_ref().map(|s| String::from_utf8_lossy(s).to_string());
    Some(MailMessage {
        id: uid.to_string(),
        thread_id,
        from,
        from_address: env.from.as_ref().and_then(|a| a.first()).map(|a| format_addr(a)),
        to,
        cc,
        subject: env.subject.as_ref().map(|s| String::from_utf8_lossy(s).to_string()).unwrap_or_else(|| "(No Subject)".into()),
        date,
        flags: flags_of(fetch),
        folder: folder.to_string(),
        has_attachment: false, // BODYSTRUCTURE walk comes with the next milestone
        ..Default::default()
    })
}

/// Newest first, like the JS list route.
pub fn sort_newest_first(messages: &mut [MailMessage]) {
    messages.sort_by(|a, b| b.date.cmp(&a.date));
}

/// The JS `messageRange(exists, limit, offset)`: window over `1..=exists`,
/// newest first. Returns (start_seq, end_seq) as IMAP sequence range, or None
/// when empty.
pub fn message_range(exists: u32, limit: u32, offset: u32) -> Option<(u32, u32)> {
    if exists == 0 {
        return None;
    }
    let limit = limit.clamp(1, 200);
    let end = exists - offset.min(exists - 1); // newest
    let start = end.saturating_sub(limit - 1).max(1);
    if start > end {
        return None;
    }
    Some((start, end))
}

pub fn folder_from_name(name: &Name, unseen: Option<u32>) -> Folder {
    let id = name.name().to_string();
    let delimiter = name.delimiter().map(|s| s.to_string());
    let attrs = name.attributes();
    let special_use = attrs.iter().find_map(|a| match a {
        async_imap::types::NameAttribute::All => Some("\\All".to_string()),
        async_imap::types::NameAttribute::Archive => Some("\\Archive".to_string()),
        async_imap::types::NameAttribute::Drafts => Some("\\Drafts".to_string()),
        async_imap::types::NameAttribute::Flagged => Some("\\Flagged".to_string()),
        async_imap::types::NameAttribute::Junk => Some("\\Junk".to_string()),
        async_imap::types::NameAttribute::Sent => Some("\\Sent".to_string()),
        async_imap::types::NameAttribute::Trash => Some("\\Trash".to_string()),
        async_imap::types::NameAttribute::Extension(s) => Some(s.to_string()),
        _ => None,
    });
    let noselect = attrs.iter().any(|a| matches!(a, async_imap::types::NameAttribute::NoSelect));
    let name_part = id.rsplit(delimiter.as_deref().unwrap_or("/")).next().unwrap_or(&id).to_string();
    Folder {
        name: name_part,
        id,
        parent_id: None,
        special_use,
        unseen,
        delimiter,
        noselect: Some(noselect),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn message_range_windows() {
        assert_eq!(message_range(0, 50, 0), None);
        assert_eq!(message_range(10, 50, 0), Some((1, 10)));
        assert_eq!(message_range(10, 3, 0), Some((8, 10)));
        assert_eq!(message_range(10, 3, 8), Some((1, 2)));
        assert_eq!(message_range(10, 200, 0), Some((1, 10)));
        assert_eq!(message_range(5, 3, 4), Some((1, 1)));
    }

    #[test]
    fn flag_normalization() {
        assert_eq!(normalize_flag(&Flag::Seen), "\\Seen");
        assert_eq!(normalize_flag(&Flag::Flagged), "\\Flagged");
        assert_eq!(normalize_flag(&Flag::Custom(std::borrow::Cow::Borrowed("work"))), "work");
    }

    #[test]
    fn sorting_is_newest_first() {
        let mut v = vec![
            MailMessage { id: "a".into(), date: "2026-01-01".into(), ..Default::default() },
            MailMessage { id: "b".into(), date: "2026-03-01".into(), ..Default::default() },
            MailMessage { id: "c".into(), date: "2026-02-01".into(), ..Default::default() },
        ];
        sort_newest_first(&mut v);
        assert_eq!(v.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["b", "c", "a"]);
    }
}
