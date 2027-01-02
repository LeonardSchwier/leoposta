# Starting IMAP monitoring

The foreground service has only a few seconds to show its notification.
On an Android 10 emulator a cold start expired while the service was
checking notification settings and preparing channels and actions. The
process died before the test could observe an incoming message.

Prepare the two channels and the private status notification in the app
process before asking Android to launch the service. Only a generic title,
the app launcher and the stop action belong in that notification. Never
attach the account, the mailbox or any credential. Both the main toggle
and changes to the folder selection use this path.

The activity and service callbacks run on the main thread. A queued
request represents the latest selection. If monitoring is disabled while
that request is in flight, persist the new setting immediately. Let the
service fulfil Android's foreground obligation and recheck the setting
and permission before doing account work. A system stop action can stop
an existing monitor without advertising a new start. Failed dispatches
must release the prepared notification. A restarted process can build a
replacement from application resources.

The [Android launch contract](https://developer.android.com/develop/background-work/services/fgs/launch)
and [startup failure guidance](https://developer.android.com/develop/background-work/services/fgs/troubleshooting)
apply to every start. Keep the existing periodic catch-up for a blocked
foreground launch. Android can delay that job.

Only an authentication failure for the current folder selection may
pause the account. Saving a selection invalidates older lookups, even
when the names stay the same. The same check applies to periodic work.
The in-memory tokens have no account details and are discarded on save
or account removal. Jobs read the stored choice on a fresh process.

Android sends start and stop parameters in separate [Binder calls](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/apex/jobscheduler/framework/java/android/app/job/IJobService.aidl).
Match the system's stop signal by [job ID](https://developer.android.com/reference/android/app/job/JobParameters#getJobId()).
There is one periodic catch-up ID. Within this process the worker retains
the original start object. Only that worker may commit a failure or
finish its own run. This keeps late callbacks separate when a later
run reuses the same ID.
