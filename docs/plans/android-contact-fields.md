# Android contact field implementation plan

Follow the [contact design](../design/android-contact-fields.md). The paths below use `$M` for `android/app/src/main/java/org/schwier/leoposta`, `$T` for its test equivalent and `$D` for androidTest. Work on a clean, isolated branch. Run commands from the repository root.

## Shared examples and rendering

1. Add `docs/contracts/contact-fields.json` with `photo`, `first`, `second`, `phone`, `otherPhone`, `birthday`, `name`, and `cases`. Each example has `version`, `uid`, `base`, `kept` and `added`. Cover v3 and v4 with one synthetic 1-pixel PNG. In `src/__tests__/contactFieldsContract.test.ts` call `contactToVCFObj` with both addresses and numbers, birthday, photo and original UID. Unfold the result. Require all kept and added properties. Verify `cardExtras`, replace an unrelated field, then remove the first address and the photo. Run `npm test -- src/__tests__/contactFieldsContract.test.ts`.
2. In `$T/ContactCardTest.kt` use the same examples. Require exact retained and new properties, 75-octet physical lines, the two decoded addresses and numbers, normalized birthday and photo. Use `EMAIL#1` and `TEL#1` to append. Test editing, deletion of a grouped value and its own Apple label only, editing URI values, equal value rows, invalid dates, unknown properties, an external PHOTO, GIF and malformed data, distinct inline pictures, explicit removal, redaction and byte limits. Run `android/gradlew -p android :app:testReleaseUnitTest --tests '*ContactCardTest'` and record the first failure.
3. In `$M/ContactCard.kt` add immutable `ContactPhoto` with `val mime: String`, `fun bytes(): ByteArray`, `fun dataUri(): String`, `companion object { fun from(mime: String, bytes: ByteArray): ContactPhoto }`. Accept only a bounded static JPEG or PNG signature, 40,000 characters including URI header. Never fetch a remote resource. Require canonical Base64 and matching MIME and signature. Parse standard vCard 3 inline ENCODING=b or BASE64 with TYPE=JPEG, JPG or PNG, or vCard 4 data URIs. Support escaped delimiters from Radicale. Use `internal fun DavDocument.contactPhoto(): ContactPhoto?` for a supported preview. Avoid exception text containing the image. Protect mutation and logs.
4. In the same file add `internal sealed interface ContactPhotoEdit` with `object Keep`, `object Remove` and `class Replace(val photo: ContactPhoto)`. Provide `internal fun renderContact(base: DavDocument?, fields: Map<String, String>, photo: ContactPhotoEdit): String`. Delegate to the existing document renderer or `newDav` for creation. Keep all unedited photos. Replace or remove all inline or external PHOTO fields only when explicitly requested. Bound output containing a newly chosen photo to 64 KiB. Preserve nested records and fold with `fileWire`. In `$M/DavDocument.kt` align new EMAIL, TEL and BDAY formats with the shared examples, retain the original URI prefixes and untouched values, and remove only labels belonging to a removed row. Do not change calendar or task behaviour. Repeat the focused command plus `--tests '*Dav*Test'`.
5. Add a real photo test in `android/integration/davLive.java`. Add a `Dav.put` overload in `$M/Dav.kt` taking `photo: ContactPhotoEdit`. Existing callers delegate with Keep. Use `renderContact` for contacts and preserve the original conditional request logic. Confirm the Java integration runner compiles with `android/integration/dav.sh`. Provide explicit OkHttp builder overloads of fetch and put so a lifecycle-scoped `ContactBook` view model can use the normal client in production and a separate client for a test-only loopback certificate in instrumentation. Install that view model in the test activity through ViewModelProvider, keeping the certificate out of app resources, Android settings and normal network requests.

## Images and authenticated navigation

6. In `$D/ContactImagesTest.kt` exercise a programmatically created transparent PNG, a non-square source, truncated data, excessive dimensions, wrong formats, stream bounds and round-trip decoding with the Android framework. Test rejection before large allocation. Verify all images from the picker are re-encoded as bounded JPEG. Record an initial failing `android/gradlew -p android :app:assembleDebugAndroidTest`.
7. Implement `$M/ContactImages.kt` with `internal object ContactImages`, `fun read(stream: InputStream): ContactPhoto` to sanitize a chosen file and `fun preview(photo: ContactPhoto): Bitmap` for bounded static previews. Use a single decoding lane, Android ImageDecoder with bounds from the design, software allocation, target size, white background and JPEG quality reduction. Run the build and the explicit device test on a fresh isolated emulator. The caller opens and closes the stream off the UI thread after authentication.
8. Add tests in `$T/ContactEditTest.kt` for owner binding, late, cancelled and malformed picker results, calendar changes, changed collections, double taps and stale work. Use `$M/ContactEdit.kt` for `ContactEditSession : ViewModel`, `ContactDraft` and a one-use ticket. Reuse `DavFileTarget`. Hold a copy of the contact fields and the original resource only in memory. Store no account or DAV password, persist no picker grant. Run `android/gradlew -p android :app:testReleaseUnitTest --tests '*ContactEditTest'` before and after the implementation.
9. In `$M/ContactEditor.kt` register `ContactPhotoPicker` alongside `DavFilePickers` in `$M/MainActivity.kt`. Use `ActivityResultContracts.OpenDocument()` with image/jpeg and image/png. In `$M/Screens.kt` show the retained contact editor on return after unlocking. Check the current login matches before consuming the selected URI, processing the bounded image or saving. Invalidate stale results and require a fresh selection after cancellation. Return to the address book on save or cancel. Preserve the regular system authentication and guard against alert navigation.
10. Update `$M/DavScreen.kt` to use the retained state for contact creation and edits from all existing entry points. Keep event and task behaviour intact. Reuse the text fields, permit removing individual phones and emails and require confirmation for changing multiple photos. Render a bounded preview in the form and visible address book rows. Allow removal even when a photo cannot be previewed.

## Grouped properties on both clients

The Linux row removal in `src/lib/vcf.ts` currently drops every X-AB
property in a removed address's group. Add a real contact-fields journey
that removes an address while retaining the group's phone, extension,
special date and label. Check both name-based and indexed edits in the
shared contract tests. Cover deleted photo labels as well. After a red
run, collect the affected groups, then check for remaining associated
properties before removing only orphaned labels. Use the same rule in
`DavDocument.kt`. Repeat the unmodified tests against Radicale on both
clients, and confirm the precise lines retained on the server.

## Real provider checks

11. Add `tests/e2e-real/android-contact-fields.device.ts`, include it in `playwright.android.config.ts` and add a TLS fixture in `tests/e2e-real/android-device.ts`. Reserve emulator reverse port 19999 for `ContactFieldsTest`, argument `contactCert`. Use existing DAV fixture operations to create the account, book and v4 example. Verify the initial and final stored vCards without logging contact contents. Use `npx playwright test -c playwright.android.config.ts --list`.
12. Add `$D/ContactFieldsTest.kt` driving the contact form through the actual activity and credentials. Select only ephemeral files created on the isolated device, check the picker lifecycle, save two addresses and numbers, a birthday and photo. Verify editing, removal and v4 preservation, and keep a conflicting external change intact. Check the mail account and DAV selection after returning from the system. Clean up the fixture in a finally block. Run `npx playwright test -c playwright.android.config.ts android-contact-fields.device.ts` for slash and dot.
13. In `scripts/android-parity-run.test.js`, `scripts/android-parity-local.js` and `docs/android-parity.json` require the actual cases for `contacts.phones`, `contacts.birthday` and `contacts.photo`. Keep remaining differences explicit. Run `node --test scripts/android-parity*.test.js`. Update `android/README.md`, `ROADMAP.md`, CI summary and the development version. Review independently and repeat the complete verification procedure on the exact candidate, including the release-copy device proof.

### Inline photos sent to a DAV collection

14. The Direct PUT in `tests/e2e-real/android-contact-fields.device.ts` loses a vCard 4 inline photo before the editor opens. The Radicale GET ends at the unescaped data URI comma. Compare both encodings and use Linux's existing `storablePhoto` to seed a complete external card. Check the original bytes before launching Android. In `$D/NativeDocumentsTest.kt` and `tests/e2e-real/android-documents.device.ts` add the shared PNG to an otherwise unmodified input file and assert it after import and export.
15. In `android/integration/davLive.java` require the same photo on a raw imported version 4 card, after replacing it and after an unrelated edit. Exercise the real transport with `android/integration/dav.sh`. Test a grouped, folded and partly escaped PHOTO with a quoted parameter, remote URIs, unrelated fields and a nested component in `$T/DavFileRemoteTest.kt` and `$T/ContactCardTest.kt`. Check with `android/gradlew -p android :app:testDebugUnitTest --tests '*ContactCardTest' --tests '*DavFileRemoteTest'`.
16. In `$M/ContactCard.kt` protect just the delimiters of inline image data for storage and fold the result to 75 UTF-8 bytes. Share that conversion at the contact write, merge and file import boundaries in `$M/Dav.kt` and `$M/DavFileCards.kt`. Enforce byte limits after encoding. Refuse source deletion if the merged photo is missing. Run the tests again on both provider layouts and check the untouched VCF source.

17. Confirm review findings with missing MIME metadata after a merge, a retry after the first write went through but confirmation failed, and a size boundary in `$T/ContactCardTest.kt`. Check the stored photo including property metadata and preserve the source on verification failure in `$M/Dav.kt`. Normalize data delimiters in `$M/DavContacts.kt` before checking duplicates and before applying the 64 KiB limit. Change the live replacement to a different PNG. Confirm it survives an unrelated edit. Run against the two Docker-backed providers.
18. The photo system dialog reopened Downloads after a document export and could not show the image created under Pictures. Use the same MediaStore Downloads collection in `$D/ContactFieldsTest.kt` and check its actual display name. Require exact matching in `$D/SystemDocuments.kt`. Drive the actual image chooser, confirm the second unlock and verify the submitted JPEG on the server.

19. Reproduce the loss of nested property ownership in `$T/ContactCardTest.kt`. Unlike the Linux duplicate scanner, the Android loop in `$M/DavContacts.kt` skipped component boundaries and copied enclosed fields into the main contact. Reject nested components before any request. Cover a group that starts referencing the second contact after preview, including a reference that appears after the target PUT. Create a real synthetic distribution list in `android/integration/davLive.java`, verify both contacts are still intact on refusal, remove just the list and perform the ordinary merge. Exclude groups from duplicate candidates and show a blocked preview in `$M/DavCompose.kt`. Recheck membership in the fresh collection before writing and before conditional deletion. Run the focused contact, merge and file tests and the live provider harness on both layouts.

20. On a slow API 29 emulator the system picker remained in front after the
calendar fixture was tapped. Wait for the list and its accessibility tree
to settle. Revalidate the exact title, row, active window and bounds before
sending the two events of one short tap together. Require the picker to
return focus before checking the locked result. Keep the PIN, cancellation,
selected name, empty export and remote content checks in
`$D/NativeDocumentsTest.kt`. Repeat both the VCF and ICS journeys and the
photo selection on that emulator.

21. Start the photo selection on a fresh API 29 profile whose system
picker shows Recent. Verify that a file in Downloads can be selected
even when the recent files provider omits images. Resolve the system
labels on the test device. Check the drawer list and the active toolbar
separately. Select only the exact fixture in the expected window.

22. Reproduce the stalled VCF export and check the system provider and
window manager logs. In `$D/SystemDocuments.kt`, let the picker finish
before looking for the credential window. In `$D/DeviceCredential.kt`,
consume the focused display report completely and require the expected
system credential component twice before entering the fixture PIN.
Fail on an unresponsive system dialog. Exercise cancellation, fresh
authentication, import and export under both mailbox layouts and keep
all server and file content assertions.
