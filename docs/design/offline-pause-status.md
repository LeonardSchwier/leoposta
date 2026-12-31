# Account Health during an offline pause

Showing an accepted pause is independent of the progress of a background copy. The persisted user decision controls the status returned by the offline manager and every status update to clients. A sync may be finishing its logout, checks or DAV work. Its completion, error and disk reports cannot clear the user's choice. Clearing the choice reveals any underlying disk warning. A restart can show the paused state before the next sync. A rejected pause, resume or copy scope change leaves the previous choice in force for the current process as well as future sessions.

Keep the existing account matching, persisted file, progress reports and Resume action. Do not start a copy to find out if it is paused. Do not change IMAP, DAV or delivery scheduling. A paused account may still send changes as documented.
