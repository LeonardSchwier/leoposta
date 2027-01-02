import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.UUID;
import org.schwier.leoposta.*;

public class Delivery {
    static Account account() {
        return account("");
    }

    static Account account(String prefix) {
        return new Account(prefix + UUID.randomUUID() + "@example.test", "pass", "localhost", "localhost", 19893, 19465);
    }

    static void copies(Account account, String folder, int expected) {
        int actual = Mail.INSTANCE.list(account, folder).size();
        if (actual != expected) throw new AssertionError(folder + " expected " + expected + ", got " + actual);
    }

    static void rejectUploads(Account sender, Account target, List<Upload> uploads) {
        try {
            Mail.INSTANCE.send(sender, target.getEmail(), "Over limit", "test", null, null, null, uploads);
            throw new AssertionError("Over-limit uploads accepted");
        } catch (IllegalArgumentException expected) {
            copies(target, "INBOX", 0);
            copies(sender, Mailboxes.INSTANCE.special(sender, "Sent"), 0);
        }
    }

    static void lockWhileFiling() throws Exception {
        Account owner = account();
        Account organizer = account();
        var entered = java.nio.file.Path.of(System.getProperty("test.filingSignal"));
        if (java.nio.file.Files.exists(entered)) throw new AssertionError("Unexpected filing connection");
        Account sending = new Account(owner.getEmail(), "pass", "localhost", "localhost",
            Integer.parseInt(System.getProperty("test.filingPort")), 19465);
        String raw = String.join("\r\n", "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//EN", "METHOD:REQUEST",
            "BEGIN:VEVENT", "UID:local-meeting@example.test", "SEQUENCE:2", "DTSTAMP:20270102T090000Z",
            "DTSTART:20270210T090000Z", "DTEND:20270210T103000Z", "SUMMARY:Weekly planning",
            "ORGANIZER:mailto:" + organizer.getEmail(), "ATTENDEE:mailto:" + owner.getEmail(),
            "END:VEVENT", "END:VCALENDAR", "");
        var event = Invitation.Companion.read(raw.getBytes(java.nio.charset.StandardCharsets.UTF_8), "REQUEST",
            organizer.getEmail(), owner.getEmail());
        var reply = event.reply(InviteAnswer.ACCEPTED, java.time.Instant.parse("2027-01-03T10:11:12Z"));
        boolean filed = Mail.INSTANCE.sendInvitation(sending, reply, () -> {
            if (java.nio.file.Files.exists(entered)) throw new java.util.concurrent.CancellationException();
            return kotlin.Unit.INSTANCE;
        });
        if (!java.nio.file.Files.exists(entered)) throw new AssertionError("Did not reach the filing connection");
        copies(organizer, "INBOX", 1);
        copies(owner, Mailboxes.INSTANCE.special(owner, "Sent"), 0);
        if (filed) throw new AssertionError("Unexpected Sent confirmation after lock");
        System.out.println("PASS: lock during IMAP filing keeps one reply without starting APPEND");
    }

    static void deliveryOutcomes() throws Exception {
        Mail mail = Mail.INSTANCE;
        Account sender = account();
        Account refused = account("refused-");
        Account dropped = account("dropped-once-");
        Account unfiled = account();
        String sent = Mailboxes.INSTANCE.special(sender, "Sent");
        try {
            mail.send(sender, refused.getEmail(), "Rejected", "test");
            throw new AssertionError("SMTP refusal ignored");
        } catch (Exception failure) {
            if (!(failure instanceof javax.mail.SendFailedException)) throw failure;
        }
        copies(refused, "INBOX", 0);
        copies(sender, sent, 0);
        try {
            mail.send(sender, dropped.getEmail(), "Lost acknowledgement", "test");
            throw new AssertionError("Missing SMTP confirmation ignored");
        } catch (Exception failure) {
            if (!(failure instanceof javax.mail.MessagingException)) throw failure;
        }
        copies(dropped, "INBOX", 1);
        copies(sender, sent, 0);
        if (mail.send(sender, unfiled.getEmail(), "Copy failure", "test", null, null, "Missing" + UUID.randomUUID())) {
            throw new AssertionError("Missing Sent folder reported as filed");
        }
        copies(unfiled, "INBOX", 1);
        copies(sender, sent, 0);
        System.out.println("PASS: SMTP refusal, lost acknowledgement and missing Sent folder");

        Account target = account();
        rejectUploads(sender, target, List.of(new Upload("size.bin", new byte[1048577])));
        rejectUploads(sender, target, Collections.nCopies(9, new Upload("nine.txt", new byte[]{0})));
        byte[] bytes = new byte[1048576];
        new Random(11).nextBytes(bytes);
        var uploads = new ArrayList<Upload>();
        int part = bytes.length / 8;
        for (int i = 0; i < 8; i++) {
            uploads.add(new Upload("part-" + i + ".bin", Arrays.copyOfRange(bytes, i * part, (i + 1) * part)));
        }
        String body = "Grüße aus dem lokalen Testpostfach – 📩";
        if (!mail.send(sender, target.getEmail(), "Anhang", body, null, null, null, uploads)) {
            throw new AssertionError("Attachment filing");
        }
        copies(sender, sent, 1);
        copies(target, "INBOX", 1);
        long uid = mail.list(target, "INBOX").get(0).getUid();
        if (!mail.read(target, "INBOX", uid).trim().equals(body)) throw new AssertionError("Unicode body");
        if (mail.attachments(target, "INBOX", uid).size() != 8) throw new AssertionError("Attachment count");
        var downloaded = new ByteArrayOutputStream();
        for (int i = 0; i < 8; i++) mail.download(target, "INBOX", uid, i, downloaded);
        if (!Arrays.equals(bytes, downloaded.toByteArray())) throw new AssertionError("Attachment bytes");
        System.out.println("PASS: attachment limits, eight files totaling 1 MiB and Unicode body");

        String parent = header(target, "INBOX", "Message-ID");
        if (!mail.send(target, sender.getEmail(), "Re: Anhang", "Danke", "INBOX", uid)) {
            throw new AssertionError("Reply filing");
        }
        copies(sender, "INBOX", 1);
        copies(target, Mailboxes.INSTANCE.special(target, "Sent"), 1);
        if (parent.isBlank() || !header(sender, "INBOX", "In-Reply-To").equals(parent)
            || !header(sender, "INBOX", "References").contains(parent)) throw new AssertionError("Reply threading");
        copies(refused, "INBOX", 0);
        copies(dropped, "INBOX", 1);
        copies(unfiled, "INBOX", 1);
        copies(sender, sent, 1);
        System.out.println("PASS: valid reply threading and no duplicate deliveries");
    }

    static void unrelatedParent() throws Exception {
        Account writer = account();
        Account recipient = account();
        var mail = Mail.INSTANCE;
        if (!mail.send(recipient, writer.getEmail(), "Unrelated mail", "Another conversation")) {
            throw new AssertionError("Unrelated parent fixture");
        }
        long uid = mail.list(writer, "INBOX").get(0).getUid();
        if (header(writer, "INBOX", "Message-ID").isBlank()) throw new AssertionError("Expected new parent");
        var draft = new Draft(recipient.getEmail(), "Old reply", "Original body", "INBOX", uid, List.of(),
            false, "", "", "", "<earlier@example.test>", false, "", null);
        var profile = new Senders(writer.getEmail(), "", "", "");
        var submission = SubmissionKt.prepareSubmission(draft, null, profile);
        if (!submission.send(writer, null)) throw new AssertionError("Unthreaded copy");
        copies(recipient, "INBOX", 1);
        for (String folder : List.of("INBOX", Mailboxes.INSTANCE.special(writer, "Sent"))) {
            var owner = folder.equals("INBOX") ? recipient : writer;
            if (!header(owner, folder, "In-Reply-To").isEmpty() || !header(owner, folder, "References").isEmpty()) {
                throw new AssertionError("Stored reply followed an unrelated UID");
            }
        }
    }

    static void manualResend() throws Exception {
        unrelatedParent();
        Account writer = account();
        Account recipient = account("dropped-once-");
        String sent = Mailboxes.INSTANCE.special(writer, "Sent");
        String parent = "<parent@example.test>";
        UUID outbound = UUID.randomUUID();
        for (int attempt = 0; attempt < 2; attempt++) {
            try {
                boolean filed = Mail.INSTANCE.send(writer, recipient.getEmail(), "Reviewed mail", "Same message",
                    null, null, sent, List.of(), "", "", parent, "<previous@example.test>", false,
                    new Senders(writer.getEmail(), "", "", ""), "", outbound);
                if (attempt != 1 || !filed) throw new AssertionError("Unexpected resend status");
            } catch (Exception failure) {
                if (attempt != 0 || !(failure instanceof javax.mail.MessagingException)) throw failure;
            }
            copies(recipient, "INBOX", attempt + 1);
            copies(writer, sent, attempt);
        }
        String id = header(recipient, "INBOX", "Message-ID");
        if (!id.equals("<" + outbound + "@leoposta.invalid>") || id.equals(parent)
            || !id.equals(header(recipient, "INBOX", "Message-ID", 2))
            || !id.equals(header(writer, sent, "Message-ID"))) {
            throw new AssertionError("Reviewed message changed its outbound Message-ID");
        }
        for (int index = 1; index <= 2; index++) {
            if (!header(recipient, "INBOX", "In-Reply-To", index).equals(parent)
                || !header(recipient, "INBOX", "References", index).contains(parent)) {
                throw new AssertionError("Resend changed reply headers");
            }
        }
        for (var item : Mail.INSTANCE.list(recipient, "INBOX")) {
            if (!item.getSubject().equals("Reviewed mail") ||
                !Mail.INSTANCE.read(recipient, "INBOX", item.getUid()).trim().equals("Same message")) {
                throw new AssertionError("Resend changed the content");
            }
        }
        System.out.println("PASS: deliberate resend keeps the same outbound Message-ID and separate reply headers");
    }

    static String header(Account account, String folder, String name) throws Exception {
        return header(account, folder, name, 1);
    }

    static String header(Account account, String folder, String name, int index) throws Exception {
        try (var store = Mail.INSTANCE.connect(account, false)) {
            var box = store.getFolder(folder);
            box.open(javax.mail.Folder.READ_ONLY);
            try {
                var values = box.getMessage(index).getHeader(name);
                return values == null ? "" : String.join(",", values);
            } finally { box.close(false); }
        }
    }

    static javax.mail.Message contactMessage(String field, String address, String subject) throws Exception {
        String header = field.equals("From") ? "" : "From: sender@example.test\r\n";
        String raw = header + field + ": " + address + "\r\nSubject: " + subject +
            "\r\nDate: Tue, 20 May 2025 09:00:00 +0000\r\nMessage-ID: <" + UUID.randomUUID() + "@example.test>\r\n" +
            "\r\npeople@example.test in a body alone is irrelevant\r\n";
        return new javax.mail.internet.MimeMessage(javax.mail.Session.getInstance(new java.util.Properties()),
            new java.io.ByteArrayInputStream(raw.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
    }

    static void mailboxOrder() throws Exception {
        var owner = account();
        var mail = Mail.INSTANCE;
        int count = 125;
        var messages = new javax.mail.Message[count];
        var session = javax.mail.Session.getInstance(new java.util.Properties());
        for (int i = 0; i < count; i++) {
            var message = new javax.mail.internet.MimeMessage(session);
            message.setFrom("sender@example.test");
            message.setRecipients(javax.mail.Message.RecipientType.TO, owner.getEmail());
            message.setSubject("Folder date " + (i + 1));
            message.setSentDate(java.util.Date.from(java.time.Instant.parse("2025-01-01T00:00:00Z").plusSeconds(i * 86400L)));
            message.setText("Test message");
            message.setFlag(i % 2 == 0 ? javax.mail.Flags.Flag.FLAGGED : javax.mail.Flags.Flag.SEEN, true);
            message.saveChanges();
            messages[i] = message;
        }
        try (var store = mail.connect(owner, false)) {
            store.getFolder("INBOX").appendMessages(messages);
        }
        var original = mail.list(owner, "INBOX", count);
        if (original.size() != count || original.stream().map(Letter::getUid).distinct().count() != count) {
            throw new AssertionError("Missing or repeated source message");
        }
        for (boolean oldest : List.of(false, true)) {
            for (int limit : List.of(100, 200)) {
                var page = mail.list(owner, "INBOX", limit, oldest);
                var ordered = KeyboardListKt.orderedMail(page, "", oldest);
                if (ordered.size() != Math.min(limit, count)) throw new AssertionError("Wrong page size");
                for (int i = 0; i < ordered.size(); i++) {
                    var item = ordered.get(i);
                    int n = oldest ? i + 1 : count - i;
                    if (!item.getSubject().equals("Folder date " + n)) {
                        throw new AssertionError("Expected folder date " + n + ", got " + item.getSubject());
                    }
                    if (!original.get(count - n).equals(item) || item.getRead() != (n % 2 == 0) ||
                        item.getStarred() != (n % 2 == 1)) throw new AssertionError("Mailbox order changed a message");
                }
            }
        }
        if (!original.equals(mail.list(owner, "INBOX", count))) throw new AssertionError("Mailbox data changed");
        System.out.println("PASS: mailbox order starts at either end without changing identities or flags");
    }

    static void contactSearch() throws Exception {
        var a = account();
        var boxes = Mailboxes.INSTANCE;
        var mail = Mail.INSTANCE;
        var archive = boxes.special(a, "Archive");
        var sent = boxes.special(a, "Sent");
        var junk = boxes.special(a, "Junk");
        var trash = boxes.special(a, "Trash");
        String first = "people@example.test";
        String second = "team@example.test";
        try (var store = mail.connect(a, false)) {
            var inbox = new ArrayList<javax.mail.Message>();
            inbox.add(contactMessage("From", "Person <PEOPLE@example.test>", "Sender"));
            for (int i = 0; i < 501; ++i) inbox.add(contactMessage("From", "extra" + first, "Subset"));
            store.getFolder("INBOX").appendMessages(inbox.toArray(new javax.mail.Message[0]));
            store.getFolder(archive).appendMessages(new javax.mail.Message[]{
                contactMessage("Cc", second, "Carbon"), contactMessage("To", first, "Recipient")
            });
            store.getFolder(sent).appendMessages(new javax.mail.Message[]{contactMessage("Bcc", second, "Blind")});
            store.getFolder(junk).appendMessages(new javax.mail.Message[]{contactMessage("From", first, "Junk")});
            store.getFolder(trash).appendMessages(new javax.mail.Message[]{contactMessage("To", second, "Trash")});
        }
        var result = ContactMailProviderKt.contactMail(a, List.of(first, second), () -> kotlin.Unit.INSTANCE);
        if (result.getTotal() != 4 || !result.getFailed().isEmpty() || result.getHits().size() != 4) {
            throw new AssertionError("Wrong number of exact contact matches or incomplete search");
        }
        var expected = Map.of("Sender", "INBOX", "Recipient", archive, "Carbon", archive, "Blind", sent);
        var seen = new java.util.HashSet<String>();
        for (var hit : result.getHits()) {
            String subject = hit.getLetter().getSubject();
            if (!hit.getFolder().equals(expected.get(subject)) || !seen.add(subject))
                throw new AssertionError("Unexpected contact result or folder");
        }
        for (String folder : List.of("INBOX", archive, sent, junk, trash)) {
            var entries = mail.list(a, folder, 600);
            int count = folder.equals("INBOX") ? 502 : folder.equals(archive) ? 2 : 1;
            if (entries.size() != count || entries.stream().anyMatch(Letter::getRead)) {
                throw new AssertionError("A contact search changed the mailbox");
            }
        }
        System.out.println("PASS: exact contact mail across folders, private sent copy and unread state");
        Account limited = new Account(a.getEmail(), "pass", "localhost", "localhost",
            Integer.parseInt(System.getProperty("test.refuseInboxSearch")), 19465);
        var partial = ContactMailProviderKt.contactMail(limited, List.of(first, second), () -> kotlin.Unit.INSTANCE);
        if (!partial.getFailed().equals(List.of("INBOX")) || partial.getTotal() != 3 ||
            partial.getHits().stream().anyMatch(hit -> hit.getFolder().equals("INBOX"))) {
            throw new AssertionError("Server refusal did not produce the expected partial search");
        }
        System.out.println("PASS: IMAP search refusal reported for the affected folder only");
        var searchUser = account();
        String route = "route-only@example.test";
        try (var store = mail.connect(searchUser, false)) {
            store.getFolder("INBOX").appendMessages(new javax.mail.Message[]{
                contactMessage("To", route, "Recipient only"), contactMessage("Cc", route, "Carbon only")
            });
        }
        var rows = boxes.find(searchUser, "INBOX", route);
        if (rows.size() != 1 || !rows.get(0).getSubject().equals("Recipient only")) {
            throw new AssertionError("Wrong result searching only To");
        }
        var denied = new Account(searchUser.getEmail(), "pass", "localhost", "localhost",
            Integer.parseInt(System.getProperty("test.refuseInboxSearch")), 19465);
        try {
            boxes.find(denied, "INBOX", route);
            throw new AssertionError("Local fallback after rejected server search");
        } catch (Exception failure) {
            if (!(failure instanceof javax.mail.MessagingException) || !failure.toString().contains("Search unavailable")) {
                throw failure;
            }
        }
        var untouched = mail.list(searchUser, "INBOX", 100);
        if (untouched.size() != 2 || untouched.stream().anyMatch(Letter::getRead)) throw new AssertionError("Changed flags");
        System.out.println("PASS: folder search matches To and reports rejection without local fallback");
    }

    static void copySelection() throws Exception {
        var user = account();
        var mail = Mail.INSTANCE;
        var zone = java.util.TimeZone.getDefault();
        try (var store = mail.connect(user, false)) {
            var batch = new ArrayList<javax.mail.Message>();
            for (var day : List.of("2026-09-29", "2026-09-30", "2026-10-01")) {
                var base = (javax.mail.internet.MimeMessage) contactMessage("From", "sender@example.test", day);
                var delivered = java.util.Date.from(java.time.Instant.parse(day + "T12:00:00Z"));
                batch.add(new javax.mail.internet.MimeMessage(base) {
                    public java.util.Date getReceivedDate() { return delivered; }
                });
            }
            store.getFolder("INBOX").appendMessages(batch.toArray(new javax.mail.Message[0]));
        }
        try {
            for (var id : List.of("Pacific/Kiritimati", "America/Los_Angeles", "Europe/Berlin")) {
                java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone(id));
                try (var folder = MailCopyImap.open(user, "INBOX")) {
                    if (folder.getCount() != 3 || folder.getValidity() < 1) throw new AssertionError("Wrong mailbox");
                    var hits = folder.batch(1, 3, java.time.LocalDate.parse("2026-09-30"));
                    if (hits.size() != 2 || !hits.get(0).getLetter().getSubject().equals("2026-10-01") ||
                        !hits.get(1).getLetter().getSubject().equals("2026-09-30")) throw new AssertionError("Wrong delivery window");
                    for (var row : hits) {
                        var bytes = folder.read(row.getLetter().getUid());
                        if (bytes.length != row.getSize() || bytes.length == 0) throw new AssertionError("Wrong body size");
                    }
                    if (folder.batch(2, 3, null).size() != 2) throw new AssertionError("Wrong range");
                    folder.verify();
                }
            }
        } finally {
            java.util.TimeZone.setDefault(zone);
        }
        var denied = new Account(user.getEmail(), "pass", "localhost", "localhost",
            Integer.parseInt(System.getProperty("test.refuseInboxSearch")), 19465);
        try (var folder = MailCopyImap.open(denied, "INBOX")) {
            try {
                folder.batch(1, 3, java.time.LocalDate.parse("2026-09-30"));
                throw new AssertionError("Rejected delivery window used local fallback");
            } catch (Exception failure) {
                if (!(failure instanceof javax.mail.MessagingException) || !failure.toString().contains("Search unavailable")) throw failure;
            }
        }
        var untouched = mail.list(user, "INBOX", 100);
        if (untouched.size() != 3 || untouched.stream().anyMatch(Letter::getRead)) throw new AssertionError("Changed source");
        System.out.println("PASS: offline copy uses delivery dates in three zones and keeps the source unread");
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
        lockWhileFiling();
        deliveryOutcomes();
        manualResend();
        copySelection();
        mailboxOrder();
        contactSearch();
    }
}
