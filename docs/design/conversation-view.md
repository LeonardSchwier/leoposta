# Conversation view

## Behaviour

- A preference "Conversation view" (General, Reading), off by default. The message list does not change.
- With it on, the reading pane shows the other messages of the opened message's conversation, oldest first:
  earlier ones above the opened message, later ones below it. All are collapsed.
- A collapsed line shows sender, subject, folder and date. Expanding loads the message and renders it with the
  same sanitiser, simplified view, remote-image and tracker blocking and sender warnings as the opened message.
  Expanding an unread message marks it read. When the earlier messages
  appear, the pane scrolls so that the opened message stays where it was. Each expanded message has Reply, Reply All and Forward.
- Attachments of an expanded message can be downloaded. Protected parts (encrypted files, unsigned parts,
  invitations) and messages that cannot be decrypted are read in their folder; a note says so.
- Drafts have no conversation view.

## Which messages belong

- Only Message-ID, In-Reply-To and References count. The subject is never used.
- Searched folders: the current one, the inbox, Sent and Archive (or "All Mail"). Junk and Trash only when one
  of them is the current folder.
- Copies with the same Message-ID appear once. Drafts are left out.

## Bounds

- At most 4 folders and 2 search rounds (8 searches), 20 ids per search, 100 candidates per folder, 30 messages.
  When a limit cuts something, the pane says that only part is shown. A folder that refuses the search is named.
- One request per opened message, only with the preference on. Nothing runs in the background and nothing is
  cached. The pane does not update while it stays open; a new reply appears when the message is opened again.

## Offline

Not supported. The offline copy stores no References, and reading them from every stored message is not cheap.
The opened message is shown from the copy as before, with a note that the conversation needs the mail server.
