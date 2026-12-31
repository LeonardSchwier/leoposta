# Android contact fields and photos

## Goal

A contact edited in Leoposta should carry the same email addresses, phone numbers, birthday and embedded photo when opened by either client. Use the existing Linux [contact fields journey](../../tests/e2e-real/contact-fields.spec.ts) and the [shared contact examples](../contracts/contact-fields.json) as the behavioural contract. Keep CardDAV as the source of truth. This feature needs no address book permission, shared account data, external photo service or new Android permission.

## Contact fields

Keep each existing mail address or phone number in its own row. Preserve parameters on existing values, including the URI form of `tel:` and `mailto:`. A user can edit, add or remove a value without renumbering the original slots while editing. Removing one of two equal values must leave the other and its labels intact. Preserve unedited fields, unknown properties and unsupported data on unrelated edits. Keep the existing limit of 33 visible slots per property. Do not silently drop any additional values already present in the card.

Match Linux on new phone and email properties. Present a full birthday as YYYY-MM-DD. Reject invalid new dates. Preserve an unsupported existing date when the user has left it alone. Use the formats of [vCard 3.0](https://www.rfc-editor.org/rfc/rfc2426.html) and [vCard 4.0](https://www.rfc-editor.org/rfc/rfc6350.html) for new values. The shared examples include a grouped property, two addresses and two phone numbers, a birthday, a small inline PNG and an unknown field.

Both editors must preserve shared group metadata. Removing a grouped property
can remove its X-ABLabel and X-ABADR only when the group has no other
associated phone, address, photo, link, instant messaging identity, social
profile, relationship or special date. Never remove unrelated properties just
because their names start with X-AB. Match property and group names without
regard to case. Preserve URI delimiters in a phone extension when the number
changes. Check the unfolded wire form with a real provider.

## Photos

Offer **Foto wählen** and **Foto entfernen** in the contact editor. Preview supported existing images and the chosen image. Preserve a photo by default. Only an explicit replacement or removal can change a photo. When the card contains multiple photos, preserve them all on unrelated edits. Ask for explicit confirmation before replacing or removing them together. Never download an external image, open a URL or display the raw base64 value. Allow editing the rest of the contact if the picture is external, unsupported or malformed.

Use the native Android document picker. Accept a content URI only for the current editing operation. Read at most 5 MiB from the stream on a worker. Decode static JPEG or PNG with [ImageDecoder](https://developer.android.com/reference/android/graphics/ImageDecoder), reject corrupt or partial input, animation, unsupported types, dimensions over 8,192 in either direction and images with more than 16 million pixels. Limit concurrent decoding. Use a white background, fit the chosen image inside 256 × 256 without enlarging it, and encode to a fresh JPEG without the source metadata. Reduce size and quality if needed, as in [contactPhoto.ts](../../src/lib/contactPhoto.ts). The resulting data URI must fit 40,000 characters. For existing inline photos, accept only bounded JPEG and PNG payloads with matching signatures. Leave the card intact when a preview cannot be displayed. Do not retain source URIs, pictures or contact data in preferences, logs or saved state.

Keep the in-progress contact only in memory through the permission picker and any authentication window. The photo cannot be decoded into a different contact. Match the current account and selected collection again before processing an image or saving. On cancellation allow editing the previous fields. On removal or change of the active owner or collection invalidate the draft. A process restart can discard the editor. Re-entering the app must still require the regular authentication. Protect the editor from incoming mail notification navigation.

## Writes and evidence

Use an explicit save. Keep the existing strong entity tag check for edits and the create-only condition for new cards. Require a contact including a new photo to fit the 64 KiB vCard limit used by file exchange. A local validation error leaves the editor and server unchanged. Keep a server conflict visible. After a successful write list the fresh values from CardDAV. If the result cannot be confirmed, do not automatically repeat the write.

Check both clients against the shared examples. Run focused JVM tests for property preservation, validate the actual image processing on an emulator and inspect Radicale independently after Android creates, edits and removes a photo. Verify external and malformed pictures are left alone. Exercise a stale picker result, a real Android document selection, a renewed PIN and a server conflict. Keep the scope of each parity entry clear.

### Storage of embedded photos

A direct PUT of the vCard 4 [PHOTO data URI example](https://www.rfc-editor.org/rfc/rfc6350.html#section-6.2.4) can lose the entire image at the comma on a provider that parses it as a list. Follow the same wire convention as the Linux CardDAV route. Protect the semicolon and comma once during DAV storage of inline image data. Keep the ordinary editor representation, the selected source file, remote image URIs, other properties and nested components untouched. Check the stored size and fold logical lines. Confirm the photo on the surviving record before completing a contact merge.

The API 29 device journey owns only temporary MediaStore downloads. The image picker can start in a thumbnail grid. Select the list action by its DocumentsUI resource ID when present and recheck the full visible filename and window before tapping the verified item.
