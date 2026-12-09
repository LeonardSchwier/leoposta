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
  8601). That is the one the receiving mail server adds last; the lower ones
  can come from anywhere. It extracts the `spf`, `dkim` and `dmarc` results.
  They are returned as `auth` with the message.
- The reading pane shows a small shield next to the sender: verified
  (`dmarc=pass`, or `dkim=pass` when there is no DMARC result), failed
  (`dmarc=fail`, or `spf=fail` together with `dkim=fail`), or nothing when
  the server added no result.
- A failed check shows a warning banner: "The sender could not be verified
  (DMARC failed). This mail may not be from <address>."
- Also flagged: a display name that contains a different address than the
  real sender (`"PayPal <service@paypal.example>" <x@evil.example>`).

## 4. Safe message rendering (`safeView`)

- HTML mail is shown **reformatted** by default: text, headings, lists,
  quotes, links and images in the app's own typography and colours; no
  fonts, colours, backgrounds, fixed widths or layout tables from the mail.
  This keeps phishing layouts and invisible text from looking official.
- One click on **Show Original Formatting** shows the sanitised original
  for this message; the preference switches the default.
- Plain-text mail is unchanged.

## Order and scope

Two pull requests: (1) tracking protection and link protection, (2) safe
view and authentication warnings. Both through the full gate.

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
