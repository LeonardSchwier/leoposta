//! Minimal HTML sanitizer for mail bodies (WIP).
//!
//! The JS side uses DOMPurify (`src/lib/sanitizeHtml.ts`). For the native
//! build we start with a conservative, dependency-free tag scanner: dangerous
//! elements are dropped with their content, dangerous attributes (event
//! handlers, javascript:/data: URLs in href/src) are removed, everything else
//! passes through. Once the UI lands we can swap in a real parser (kuchiki).
//!
//! Never trust this blindly for hostile input yet — it is a WIP building
//! block, covered by unit tests for the cases we handle.

/// Elements removed together with their content.
const DROP_WITH_CONTENT: &[&str] = &["script", "style", "iframe", "object", "embed", "form", "base", "link", "meta"];
/// Void elements that are removed but have no content to drop.
const DROP_TAG: &[&str] = &["applet", "frame", "frameset", "noscript"];

/// True when an attribute value is a dangerous URL scheme.
fn is_dangerous_url(value: &str) -> bool {
    let v = value.trim().to_ascii_lowercase();
    let v = v.replace(['\t', '\n', '\r', ' '], "");
    v.starts_with("javascript:") || v.starts_with("vbscript:") || (v.starts_with("data:") && !v.starts_with("data:image/"))
}

/// True when an attribute name is an inline event handler (onclick, ...).
fn is_event_attr(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n.starts_with("on")
}

/// Find the end of a tag starting at `rest` (which begins with '<'),
/// quote-aware so `>` inside attribute values does not end the tag.
fn find_tag_end(rest: &str) -> Option<usize> {
    let bytes = rest.as_bytes();
    let mut quote: Option<u8> = None;
    let mut i = 1;
    while i < bytes.len() {
        let c = bytes[i];
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => {}
            None if c == b'"' || c == b'\'' => quote = Some(c),
            None if c == b'>' => return Some(i),
            None => {}
        }
        i += 1;
    }
    None
}

/// Sanitize an HTML fragment.
pub fn sanitize_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    // names of dropped-with-content elements currently open
    let mut drop_stack: Vec<String> = Vec::new();

    while let Some(pos) = rest.find('<') {
        // text between tags: keep only when not inside dropped content
        if drop_stack.is_empty() {
            out.push_str(&rest[..pos]);
        }
        rest = &rest[pos..];
        if rest.starts_with("<!--") {
            // keep comments out entirely (conditional comments were an IE XSS vector)
            match rest.find("-->") {
                Some(e) => rest = &rest[e + 3..],
                None => break,
            }
            continue;
        }
        if rest.starts_with("<!") || rest.starts_with("<?") {
            // doctype / processing instruction: drop the tag
            match find_tag_end(rest) {
                Some(e) => rest = &rest[e + 1..],
                None => break,
            }
            continue;
        }
        let Some(gt) = find_tag_end(rest) else { break };
        let tag = &rest[1..gt];
        rest = &rest[gt + 1..];

        let closing = tag.starts_with('/');
        let tag = tag.trim_start_matches('/');
        let self_closing = tag.ends_with('/');
        let tag = tag.trim_end_matches('/').trim();
        let mut parts = tag.splitn(2, char::is_whitespace);
        let name = parts.next().unwrap_or("").to_ascii_lowercase();
        let attrs = parts.next().unwrap_or("");

        if !drop_stack.is_empty() {
            // inside dropped content: only watch for the matching close tag
            if closing && drop_stack.last().map(|d| d.as_str()) == Some(name.as_str()) {
                drop_stack.pop();
            }
            continue;
        }
        if DROP_WITH_CONTENT.contains(&name.as_str()) {
            if !closing && !self_closing {
                drop_stack.push(name);
            }
            continue;
        }
        if DROP_TAG.contains(&name.as_str()) {
            continue;
        }

        // rebuild the tag with sanitized attributes
        let mut clean = String::with_capacity(tag.len() + 2);
        clean.push('<');
        if closing {
            clean.push('/');
        }
        clean.push_str(&name);
        for attr in split_attrs(attrs) {
            let Some(eq) = attr.find('=') else {
                // boolean attribute: keep only if harmless
                if !is_event_attr(attr.trim()) {
                    clean.push(' ');
                    clean.push_str(attr.trim());
                }
                continue;
            };
            let aname = attr[..eq].trim().to_ascii_lowercase();
            if is_event_attr(&aname) {
                continue;
            }
            let raw_val = attr[eq + 1..].trim();
            let (quote, val) = if let Some(v) = raw_val.strip_prefix('"').and_then(|v| v.strip_suffix('"')) {
                ('"', v)
            } else if let Some(v) = raw_val.strip_prefix('\'').and_then(|v| v.strip_suffix('\'')) {
                ('\'', v)
            } else {
                (' ', raw_val)
            };
            let url_attr = matches!(aname.as_str(), "href" | "src" | "xlink:href" | "formaction" | "background");
            if url_attr && is_dangerous_url(val) {
                continue;
            }
            if aname == "style" && (val.to_ascii_lowercase().contains("expression(") || val.contains("url(") || val.contains("@import")) {
                continue;
            }
            clean.push(' ');
            clean.push_str(&aname);
            clean.push('=');
            clean.push(quote);
            clean.push_str(val);
            clean.push(quote);
        }
        if self_closing && !closing {
            clean.push_str(" /");
        }
        clean.push('>');
        out.push_str(&clean);
    }
    out.push_str(rest);
    out
}

/// Split an attribute string into `name=value` chunks (quote-aware).
fn split_attrs(attrs: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0;
    let mut quote: Option<char> = None;
    for (i, c) in attrs.char_indices() {
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => {}
            None if c == '"' || c == '\'' => quote = Some(c),
            None if c.is_whitespace() => {
                if start < i {
                    out.push(&attrs[start..i]);
                }
                start = i + 1;
            }
            None => {}
        }
    }
    if start < attrs.len() {
        out.push(&attrs[start..]);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_script_with_content() {
        let out = sanitize_html("<p>hi</p><script>alert(1)</script><p>bye</p>");
        assert_eq!(out, "<p>hi</p><p>bye</p>");
    }

    #[test]
    fn strips_event_handlers_and_js_urls() {
        let out = sanitize_html("<a href=\"javascript:alert(1)\" onclick=\"x()\">c</a><img src='http://x/y.png' onerror='z'>");
        assert!(!out.contains("javascript:"));
        assert!(!out.contains("onclick"));
        assert!(!out.contains("onerror"));
        assert!(out.contains("http://x/y.png"));
    }

    #[test]
    fn keeps_benign_markup_and_quotes() {
        let out = sanitize_html("<b class=\"x\">bold</b> &amp; <a href=\"https://example.com/?a=1&b=2\">link</a>");
        assert!(out.contains("<b class=\"x\">bold</b>"));
        assert!(out.contains("https://example.com/?a=1&b=2"));
    }

    #[test]
    fn drops_iframe_and_style_and_comments() {
        let out = sanitize_html("<!-- c --><iframe src=\"https://evil\"></iframe><style>body{}</style><p>ok</p>");
        assert_eq!(out, "<p>ok</p>");
    }

    #[test]
    fn drops_data_urls_except_images() {
        assert!(!sanitize_html("<a href=\"data:text/html,<script>\">x</a>").contains("data:text/html"));
        assert!(sanitize_html("<img src=\"data:image/png;base64,AAAA\">").contains("data:image/png"));
    }
}
