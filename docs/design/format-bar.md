# Formatting bar

## Behaviour

- Above the message body: bold, italic, underline, bulleted list, numbered list, link, text size, text colour, remove formatting.
- A command in plain text turns the body into formatted text and keeps the selection, as pasting formatted text does.
- Sizes are small, normal, large and very large. Colours are a fixed set of mid tones that is readable on light and dark. **Normal** and **Default** take size and colour away again.
- A plain e-mail address becomes a `mailto:` link. A link takes `http`, `https` or `mailto`. Without a selection the address is the link text.
- The buttons keep the selection in the body. Ctrl+B, Ctrl+I and Ctrl+U work as before.

## Sending

The sent mail goes through the same cleaning as pasted text. `font-size` is kept only as `small`, `large` or `x-large`.
