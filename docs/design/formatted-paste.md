# Formatted paste in Compose

Keep the text editor and text-only delivery for ordinary mail. On formatted paste,
preserve the selection and surrounding text, including the signature and quoted
message, and switch to an editable HTML body. Always send a readable plain part.
Offer Markdown conversion only when the parser recognizes formatting. The user
can also paste literally or cancel. Reuse this flow for replies and forwards.

Treat clipboard and reopened HTML as untrusted. Keep standard text formatting,
lists, tables and explicit web, email and phone links. Drop images, executable
content, external styling and layout overrides. Sanitize again on submission.
Drafts, offline mail, scheduled edits and Undo Send must retain the HTML part.
