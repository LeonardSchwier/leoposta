# Waiting for an actionable DAV row

The contact editor journey failed on the first attempt to edit the
existing contact. The independent CardDAV check had verified the one
contact and its photo. REPORT returned a 207 response. The Compose
list contained the controls and a search field. At the time of the
search its scroll range was zero.

`DavScreen.kt` publishes the loaded count and enables New after the
DAV request. A separate `produceState` builds the filtered and sorted
rows on the default dispatcher. An enabled button or a count can
therefore precede a row. The original `performScrollToNode` in
`ContactFieldsTest.kt` could reach the end of the current list and
fail before the first projected row appeared.

In the device tests wait for the requested row in the scrolling list.
Search from the top and advance by overlapping viewports while there
is more to see. Wait when the column fits the screen. Keep the existing
deadline, require exactly one matching, visible node and preserve all
checks on the independent provider. Do not retry the network request
or repeat any user action. Apply the same rule to the task actions and
the collection switch that use this list.

A controlled Compose case starts with only an enabled New button.
Release the result rows after the first unsuccessful lookup and put
the target beyond the first small viewport. The action must fire once.
Use the normal screen and local CardDAV journey for the actual photo,
conflict and picker checks. No change to production code is required.
