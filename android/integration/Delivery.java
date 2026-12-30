import java.io.ByteArrayOutputStream;
import java.util.List;
import java.util.UUID;
import org.schwier.leoposta.*;

public class Delivery {
    static Account account() {
        return new Account(UUID.randomUUID() + "@example.test", "pass", "localhost", "localhost", 19893, 19465);
    }

    static String header(Account account, String folder, String name) throws Exception {
        try (var store = Mail.INSTANCE.connect(account, false)) {
            var box = store.getFolder(folder);
            box.open(javax.mail.Folder.READ_ONLY);
            try {
                var values = box.getMessage(1).getHeader(name);
                return values == null ? "" : String.join(",", values);
            } finally { box.close(false); }
        }
    }

    public static void main(String[] args) throws Exception {
        Account sender = account();
        Account target = account();
        Mail mail = Mail.INSTANCE;
        Account wrongName = new Account(sender.getEmail(), "pass", "127.0.0.1", "localhost", 19893, 19465);
        try (var unexpected = mail.connect(wrongName, false)) {
            throw new AssertionError("Certificate name mismatch accepted");
        } catch (Exception rejected) {
            Throwable cause = rejected;
            while (cause.getCause() != null) cause = cause.getCause();
            if (!(cause instanceof java.io.IOException) ||
                !cause.getMessage().contains("verify identity")) throw rejected;
        }
        System.out.println("PASS: certificate name mismatch rejected");
        Account upgrade = new Account(account().getEmail(), "pass", "localhost", "localhost", 19143, 19587, false, false);
        Account secureRecipient = account();
        if (!mail.send(upgrade, secureRecipient.getEmail(), "Secure upgrade", "test")
            || mail.list(secureRecipient, "INBOX").size() != 1) throw new AssertionError("STARTTLS delivery");
        System.out.println("PASS: STARTTLS for submission and IMAP filing");
        Account aliasRecipient = account();
        Account aliasSender = account();
        Senders configured = new Senders(aliasSender.getEmail(), "Test", "Shop <shop@example.test>", "mail.example.test");
        if (!mail.send(aliasSender, aliasRecipient.getEmail(), "Alias", "test", null, null, null, List.of(),
            "", "", null, "", false, configured, "shop@example.test")
            || !header(aliasRecipient, "INBOX", "From").contains("shop@example.test")) throw new AssertionError("Alias identity");
        System.out.println("PASS: configured sender alias delivered");
        String subject = "Mobile Grüße";
        String body = "Bis morgen.";
        Account copy = account();
        Account hidden = account();
        var file = new Upload("probe.txt", new byte[]{1, 2, 3});
        try (var store = mail.connect(target, true)) {
            var box = (com.sun.mail.imap.IMAPFolder) store.getFolder("INBOX");
            box.open(javax.mail.Folder.READ_ONLY);
            var arrival = new java.util.concurrent.CountDownLatch(1);
            box.addMessageCountListener(new javax.mail.event.MessageCountAdapter() {
                public void messagesAdded(javax.mail.event.MessageCountEvent e) { arrival.countDown(); }
            });
            var worker = java.util.concurrent.Executors.newSingleThreadExecutor();
            try {
                var idle = worker.submit(() -> { box.idle(true); return true; });
                if (!mail.send(sender, target.getEmail(), subject, body, null, null, null, List.of(file), copy.getEmail(), hidden.getEmail(), null, "" )) {
                    throw new AssertionError("Sent copy missing");
                }
                if (!arrival.await(20, java.util.concurrent.TimeUnit.SECONDS)) throw new AssertionError("IDLE arrival");
                idle.get(20, java.util.concurrent.TimeUnit.SECONDS);
            } finally {
                box.forceClose();
                worker.shutdownNow();
            }
        }
        String sent = Mailboxes.INSTANCE.special(sender, "Sent");
        if (!header(target, "INBOX", "Bcc").isEmpty() || !header(hidden, "INBOX", "Bcc").isEmpty()
            || !header(sender, sent, "Bcc").equals(hidden.getEmail())) throw new AssertionError("Blind copy isolation");
        String messageId = header(target, "INBOX", "Message-ID");
        if (messageId.isBlank() || !messageId.equals(header(sender, sent, "Message-ID"))) throw new AssertionError("Message ID");
        var inbox = mail.list(target, "INBOX");
        if (inbox.size() != 1 || !inbox.get(0).getSubject().equals(subject)) throw new AssertionError("Delivery");
        long uid = inbox.get(0).getUid();
        if (!inbox.get(0).getCc().equals(copy.getEmail())) throw new AssertionError("Cc field");
        if (mail.list(copy, "INBOX").size() != 1 || mail.list(hidden, "INBOX").size() != 1) throw new AssertionError("Envelope");
        if (inbox.get(0).getTo().contains(hidden.getEmail()) || inbox.get(0).getCc().contains(hidden.getEmail())) throw new AssertionError("Bcc disclosed");
        if (!mail.read(target, "INBOX", uid).trim().equals(body)) throw new AssertionError("Body");
        mail.flag(target, "INBOX", uid, true);
        if (!mail.list(target, "INBOX").get(0).getStarred()) throw new AssertionError("Flag");
        var downloaded = new ByteArrayOutputStream();
        mail.download(target, "INBOX", uid, 0, downloaded);
        if (!java.util.Arrays.equals(downloaded.toByteArray(), file.getBytes())) throw new AssertionError("File");
        var folders = Mailboxes.INSTANCE;
        folders.seen(target, "INBOX", uid, false);
        if (mail.list(target, "INBOX").get(0).getRead()) throw new AssertionError("Unread");
        var snapshot = folders.snapshot(target, "INBOX", uid);
        if (!snapshot.trim().equals(body) || mail.list(target, "INBOX").get(0).getRead()) {
            throw new AssertionError("Offline preview modified Seen status");
        }
        var first = folders.create(target, "Post Grüße");
        var renamed = folders.rename(target, first, "Ablage");
        mail.move(target, "INBOX", uid, renamed);
        if (!mail.list(target, "INBOX").isEmpty()) throw new AssertionError("Move source");
        long moved = mail.list(target, renamed).get(0).getUid();
        var archive = folders.special(target, "Archive");
        mail.move(target, renamed, moved, archive);
        folders.removeEmpty(target, renamed);
        if (mail.folders(target).contains(renamed)) throw new AssertionError("Delete folder");
        var hit = folders.find(target, archive, "morgen");
        if (hit.size() != 1) throw new AssertionError("Body search");
        String trash = folders.special(target, "Trash");
        mail.move(target, archive, hit.get(0).getUid(), trash);
        var deleted = mail.list(target, trash).get(0);
        folders.expungeTrash(target, trash, deleted.getUid());
        if (!mail.list(target, trash).isEmpty()) throw new AssertionError("Expunge");
        var actions = InboxActions.INSTANCE;
        long sourceUid = mail.list(hidden, "INBOX").get(0).getUid();
        var partial = actions.run(hidden, "INBOX", List.of(sourceUid ^ (1L << 32), sourceUid), InboxChange.Read, null);
        if (partial.getFailed() != 1 || !partial.getConfirmed().containsKey(sourceUid)
                || !mail.list(hidden, "INBOX").get(0).getRead()) throw new AssertionError("Partial read");
        var marked = actions.run(hidden, "INBOX", List.of(sourceUid), InboxChange.Star, null);
        if (marked.getFailed() != 0 || !mail.list(hidden, "INBOX").get(0).getStarred()) {
            throw new AssertionError("Bulk flag");
        }
        var archived = actions.run(hidden, "INBOX", List.of(sourceUid), InboxChange.Archive, null);
        if (!mail.list(hidden, "INBOX").isEmpty() || archived.undoKeys().size() != 1) {
            throw new AssertionError("Archive mapping");
        }
        var undone = actions.run(hidden, archived.getDestination(), archived.undoKeys(), InboxChange.Move, "INBOX");
        if (undone.getFailed() != 0 || !mail.list(hidden, archived.getDestination()).isEmpty()
                || !mail.list(hidden, "INBOX").get(0).getSubject().equals(subject)) throw new AssertionError("Undo");
        Account legacy = account();
        if (!mail.send(sender, legacy.getEmail(), "Legacy reply", body, null, null, null, List.of(),
            "", "", "legacy-id", "<prior@example.test>")) throw new AssertionError("Unthreaded delivery");
        if (!header(legacy, "INBOX", "In-Reply-To").isEmpty() || !header(legacy, "INBOX", "References").isEmpty()) {
            throw new AssertionError("Malformed parent copied");
        }
        System.out.println("PASS: UID mapping, partial read, bulk star, reversible archive");
        System.out.println("PASS: folder create/rename/delete, unread, move, archive, search, trash");
        System.out.println("PASS: IMAP IDLE, TLS delivery, Sent copy, read, star, download");
    }
}
