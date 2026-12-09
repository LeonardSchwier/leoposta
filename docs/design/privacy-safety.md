# Privacy & Safety

Asked for by the owner on 2026-12-09, after FairEmail's features of the same
names: safe message rendering, tracking protection, link protection and
authentication warnings, each one switchable in the preferences. The ideas
are FairEmail's; the code is our own (FairEmail is GPL-licensed).

Leoposta already sanitises HTML mail with DOMPurify (no scripts, no forms,
no CSS `url()`), blocks remote images until "Load images", and opens links
outside the app. This adds four layers on top. Each is a preference in
`/api/preferences` (default **on**) and a section "Privacy & Safety" in
Preferences.

## 1. Tracking protection (`trackingProtection`)

- **Tracking pixels stay blocked even after "Load images":** an image that
  is at most 2×2 px (width/height attributes or inline style), hidden
  (`display:none`, `visibility:hidden`, `opacity:0`) or served from a known
  open-tracking path or host (`src/lib/trackers.ts`: a short, documented
  list of patterns such as `/track/open`, `/wf/open`, `open.php`,
  `mailtrack.io`, `t.sidekickopen*`; matched on host and path, never on the
  mail text). It is removed, not only hidden, so it is never requested.
- **Tracking parameters are removed from links** when a link is opened or
  copied: `utm_*`, `fbclid`, `gclid`, `dclid`, `gbraid`, `wbraid`,
  `msclkid`, `yclid`, `mc_cid`, `mc_eid`, `_hsenc`, `_hsmi`, `mkt_tok`,
  `igshid`, `oly_anon_id`, `oly_enc_id`, `vero_id`, `wickedid`, `s_cid`,
  `ref_src`. Everything else in the URL stays as it is.
- A quiet line under the message header says how many trackers were
  blocked ("2 trackers blocked"), so the protection is visible.

## 2. Link protection (`linkProtection`)

Clicking a web link in a mail opens a small dialog first:

- the destination host, large, with the registrable part emphasised; the
  full (cleaned) URL below, selectable;
- warnings, each on its own line:
  - the link text shows a different site than the link goes to (text that
    looks like a URL or domain, compared by registrable domain);
  - an internationalised host (`xn--` or non-ASCII): both forms are shown;
  - an IP address instead of a name, user info (`user@host`) in the URL,
    plain `http:`;
  - a known redirector (`google.*/url?q=`, `*.safelinks.protection.outlook.com`)
    shows where it finally leads;
- buttons: **Open** (default), **Copy Link**, **Cancel**. `mailto:` links go
  to Compose without the dialog.

## 3. Authentication warnings (`authWarnings`)

- The server reads the **topmost** `Authentication-Results` header (RFC
  8601) and the `by` host of the topmost `Received` header. It returns the
  authserv-id, the `spf`, `dkim` (with `header.d`) and `dmarc` results as
  `auth` with the message. Comments, quoted strings and folding are
  handled; the header is read up to 8 KB, without backtracking regexes.
- **Trust.** A sender can put its own `Authentication-Results` header into
  a mail. A receiving server that checks mail removes foreign headers that
  carry its own authserv-id (RFC 8601 §5), so the header is trusted only
  when its authserv-id has the same registrable domain as the receiving
  server (`by` of the topmost `Received`). Only a trusted header can show
  "verified". A failure is shown from the topmost header in every case: a
  forged "fail" only harms the forger.
- Verdict:
  - verified: `dmarc=pass`; without a DMARC result, `dkim=pass` with a
    `header.d` of the same registrable domain as the From address;
  - failed: `dmarc=fail`; without a DMARC result, `spf=fail` (or
    `softfail`) and no `dkim=pass`;
  - nothing otherwise (no header, `none`, `temperror`, ...).
- The reading pane shows a small shield next to the sender when verified.
  A failed check shows a warning banner: "The sender could not be verified
  (DMARC failed). This mail may not be from <address>."
- Also flagged, from the headers alone: a display name that contains a
  different address than the real sender
  (`"service@paypal.example" <x@evil.example>`).

## 4. Safe message rendering (`safeView`)

- HTML mail is shown **reformatted** by default: text, headings, lists,
  quotes, links and images in the app's own typography and colours; no
  fonts, colours, backgrounds, fixed widths or layout tables from the mail.
  This keeps phishing layouts and invisible text from looking official.
- One click on **Show Original Formatting** shows the sanitised original
  for this message; the preference switches the default.
- Elements the mail hides (`hidden`, `display:none`, `visibility:hidden`,
  `opacity:0`, `font-size:0`, a zero height or width with
  `overflow:hidden`) are removed, not shown, once the styles are gone.
- Layout tables become blocks in reading order; a table with header cells
  (`th`) stays a plain table. Link and image URLs are read the way the
  browser reads them (tabs and line breaks removed, outer spaces and
  control characters trimmed) and only `http(s)`, `mailto:`, `tel:`,
  `cid:` and `data:image/` pass.
- Plain-text mail is unchanged.

## Order and scope

Three pull requests: (1) tracking protection and link protection, (2)
authentication warnings, (3) safe view. Each through the full gate.

## Tests

- Unit: tracker detection (sizes, hidden styles, patterns, false
  positives on normal small icons with real alt text are still blocked when
  1×1, never by size alone above 2 px), link cleaning, link analysis
  (mismatch, IDN, IP, user info, redirectors), Authentication-Results
  parsing (multiple headers, comments, folding, unknown values), the
  reformatter.
- Real stack: a tracking pixel is never requested even after "Load
  images" (request log of the page); the link dialog warns about a
  mismatching link and opens the cleaned URL; a `dmarc=fail` mail shows the
  banner and a `dmarc=pass` mail the shield; the safe view hides the mail's
  colours and "Show Original Formatting" brings them back; every switch
  turned off restores today's behaviour.
