# Confirming an emulator network change

The native mail tests connect to short-lived TLS relays on the test host.
For the offline cases the test driver removes the relevant ADB reverse
forwards. A device socket probe could begin while a forward was being
removed. The Android bridge process exited during this overlap and took
both test devices offline.

Use a separate test-only HTTPS connection to request each change. Keep
that connection's forward outside the mail routes for the entire test.
Limit it to host loopback, use the same short-lived test trust and
localhost identity, and accept only the exact current step with its
per-run value. Disable proxy use, redirects and automatic HTTP retries.
The control request carries no message or account data.

The device waits for the response. A success response requires all
requested forward changes and any server-side inspection to finish.
Then the existing device checks must independently confirm the actual
socket state before exercising the app. A step that arrives twice, out
of order or while another step runs fails the test. A failed operation
also fails the test. Wait for in-flight work before tearing down the
remaining forwards on any exit.

Keep the instrumentation markers in addition to the HTTPS exchange.
No changes to the production app, the provider TLS policy, the test
timeouts or the number of expected server operations are needed.
