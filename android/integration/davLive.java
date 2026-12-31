import org.schwier.leoposta.*;
import java.nio.charset.StandardCharsets;
import java.util.Map;

class DavLive {
    private static final String INLINE_PHOTO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPQt38AAAHvAU+2SW4YAAAAAElFTkSuQmCC";

    private static final String SECOND_PHOTO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

    private static ContactPhoto changedPhoto() {
        return ContactPhoto.Companion.from("image/png", java.util.Base64.getDecoder().decode(SECOND_PHOTO.split(",")[1]));
    }

    private static void requirePhoto(DavDocument document, String expected, String step) {
        var image = ContactCardKt.contactPhoto(document);
        if (image == null || !image.dataUri().equals(expected)) throw new AssertionError(step);
    }
    private static void protectGroup(Dav dav, DavLogin login, DavResource keep, DavResource drop) {
        var kind = DavKind.Contact;
        var remote = new DavFileRemote(login, kind);
        var raw = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:team\r\nFN:Group\r\nX-ADDRESSBOOKSERVER-KIND:group\r\n" +
            "X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:" + drop.getDocument().field("UID") + "\r\nEND:VCARD\r\n";
        var list = DavFileCodec.INSTANCE.parse(kind, raw.getBytes(StandardCharsets.UTF_8));
        if (remote.submit(remote.preview(list)).getImported() != 1) throw new AssertionError("Group fixture missing");
        try {
            dav.merge(login, keep, drop);
            throw new AssertionError("Merge of a list member deleted the source");
        } catch (Exception conflict) {
            if (!(conflict instanceof DavConflict)) throw new IllegalStateException(conflict);
        }
        var fresh = dav.fetch(login, kind);
        for (var row : java.util.List.of(keep, drop)) {
            if (fresh.stream().noneMatch(r -> r.getHref().equals(row.getHref()) && r.getEtag().equals(row.getEtag())))
                throw new AssertionError("A list member changed");
        }
        var group = fresh.stream().filter(r -> r.getDocument().field("UID").equals("team")).findFirst().orElseThrow();
        dav.delete(login, group);
    }

    private static void contactFields(Dav dav, DavLogin login) {
        DavKind kind = DavKind.Contact;
        var image = ContactPhoto.Companion.from("image/png", java.util.Base64.getDecoder().decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPQt38AAAHvAU+2SW4YAAAAAElFTkSuQmCC"));
        var fields = new java.util.LinkedHashMap<String, String>();
        fields.put("FN", "Example");
        fields.put("EMAIL#1", "two@example.test");
        fields.put("EMAIL", "one@example.test");
        fields.put("TEL#1", "222");
        fields.put("TEL", "111");
        fields.put("BDAY", "2001-05-06");
        dav.put(login, kind, null, fields, new ContactPhotoEdit.Replace(image));
        var created = dav.fetch(login, kind).get(0);
        var doc = created.getDocument();
        if (!doc.values("EMAIL").equals(java.util.List.of("one@example.test", "two@example.test")))
            throw new AssertionError("Email order changed, count " + doc.values("EMAIL").size() +
                ", first position " + doc.values("EMAIL").indexOf("one@example.test"));
        if (!doc.values("TEL").equals(java.util.List.of("111", "222")))
            throw new AssertionError("Phone order changed, count " + doc.values("TEL").size() +
                ", first position " + doc.values("TEL").indexOf("111"));
        if (!doc.field("BDAY").equals("2001-05-06")) throw new AssertionError("Contact birthday changed");
        if (!ContactCardKt.contactPhoto(doc).dataUri().equals(image.dataUri()))
            throw new AssertionError("Created photo missing");
        dav.put(login, kind, created, Map.of("ORG", "Example"));
        var edited = dav.fetch(login, kind).get(0);
        if (!ContactCardKt.contactPhoto(edited.getDocument()).dataUri().equals(image.dataUri()))
            throw new AssertionError("Photo lost during editing");
        try {
            dav.put(login, kind, created, Map.of("FN", "Stale edit"), ContactPhotoEdit.Remove.INSTANCE);
            throw new AssertionError("Stale contact write accepted");
        } catch (Exception conflict) {
            if (!(conflict instanceof DavConflict)) throw new IllegalStateException(conflict);
        }
        dav.put(login, kind, edited, Map.of("EMAIL", ""), ContactPhotoEdit.Remove.INSTANCE);
        var last = dav.fetch(login, kind).get(0);
        if (!last.getDocument().property("PHOTO").isEmpty() ||
            !last.getDocument().values("EMAIL").equals(java.util.List.of("two@example.test")) ||
            !last.getDocument().field("FN").equals("Example")) throw new AssertionError("Wrong result after photo removal");
        var grouped = last.getDocument().getRaw().replace("END:VCARD",
            "item3.EMAIL:extension@example.test\r\nitem3.X-ABDATE:2001-02-03\r\nitem3.X-ABLabel:Anniversary\r\n" +
            "item4.TEL;VALUE=uri:tel:+49123;ext=42\r\nEND:VCARD");
        var sample = new DavResource(last.getHref(), last.getEtag(), new DavDocument(grouped, kind));
        dav.put(login, kind, sample, Map.of("NOTE", "Groups"));
        var shared = dav.fetch(login, kind).get(0);
        if (!shared.getDocument().values("TEL").get(2).equals("+49123;ext=42") ||
            !shared.getDocument().field("X-ABLABEL").equals("Anniversary"))
            throw new AssertionError("Missing grouped fixture data");
        dav.put(login, kind, shared, Map.of("EMAIL#1", "", "TEL#2", "+49456;ext=42"));
        var changed = dav.fetch(login, kind).get(0);
        var saved = changed.getDocument();
        if (!saved.values("EMAIL").equals(java.util.List.of("two@example.test")) ||
            !saved.values("TEL").get(2).equals("+49456;ext=42") ||
            !saved.field("X-ABDATE").equals("2001-02-03") || !saved.field("X-ABLABEL").equals("Anniversary"))
            throw new AssertionError("Removing an email changed another property or dropped a shared label");
        dav.delete(login, changed);
        if (!dav.fetch(login, kind).isEmpty()) throw new AssertionError("Extra contact");
        System.out.println("Contact photo, multiple values, birthday and conflict checks passed");
    }

    private static void seedTask(DavLogin login, String uid, String body) throws Exception {
        var url = java.net.URI.create(login.getUrl()).resolve(uid + ".ics");
        var auth = (login.getUser() + ":" + login.getPassword()).getBytes(StandardCharsets.UTF_8);
        var calendar = "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test//EN\nBEGIN:VTODO\nUID:" + uid +
            "\nDTSTAMP:20260101T000000Z\n" + body + "END:VTODO\nEND:VCALENDAR\n";
        var request = java.net.http.HttpRequest.newBuilder(url)
            .timeout(java.time.Duration.ofSeconds(15))
            .header("Authorization", "Basic " + java.util.Base64.getEncoder().encodeToString(auth))
            .header("Content-Type", "text/calendar; charset=utf-8")
            .header("If-None-Match", "*")
            .PUT(java.net.http.HttpRequest.BodyPublishers.ofString(calendar.replace("\n", "\r\n"))).build();
        var result = java.net.http.HttpClient.newHttpClient().send(request, java.net.http.HttpResponse.BodyHandlers.discarding());
        if (result.statusCode() != 201) throw new AssertionError("Task fixture creation failed: " + result.statusCode());
    }

    private static DavResource task(Dav dav, DavLogin login, String uid) {
        return dav.fetch(login, DavKind.Task).stream()
            .filter(row -> row.getDocument().field("UID").equals(uid)).findFirst().orElseThrow();
    }

    private static void taskDetails(Dav dav, DavLogin login) throws Exception {
        DavKind kind = DavKind.Task;
        String uid = "plant-care";
        String stepUid = "fill-pot";
        seedTask(login, uid, """
            SUMMARY:Water plants
            DESCRIPTION:Keep\\, don’t discard
            DTSTART;VALUE=DATE:20260202
            DUE;VALUE=DATE:20260203
            RRULE:FREQ=WEEKLY;COUNT=4
            STATUS:NEEDS-ACTION
            SEQUENCE:7
            PRIORITY:6
            CATEGORIES:Garden
            X-OTHER-COLOR:Teal
            BEGIN:VALARM
            ACTION:DISPLAY
            DESCRIPTION:Leave alarm text alone
            TRIGGER;RELATED=END:-PT15M
            END:VALARM
            """);
        seedTask(login, stepUid, """
            SUMMARY:Fill pot
            RELATED-TO;RELTYPE=PARENT:plant-care
            STATUS:COMPLETED
            COMPLETED:20260202T080000Z
            PERCENT-COMPLETE:100
            X-STEP:keep
            """);
        var original = task(dav, login, uid);
        var step = task(dav, login, stepUid);
        if (!step.getDocument().field("STATUS").equals("COMPLETED")) throw new AssertionError("Missing completed step");
        dav.put(login, kind, original, Map.of("STATUS", "COMPLETED"));
        try {
            dav.put(login, kind, original, Map.of("SUMMARY", "Stale edit"));
            throw new AssertionError("Stale task write accepted");
        } catch (Exception conflict) {
            if (!(conflict instanceof DavConflict)) throw new IllegalStateException(conflict);
        }
        var advanced = task(dav, login, uid);
        var doc = advanced.getDocument();
        if (advanced.getEtag().equals(original.getEtag()) ||
            !doc.property("DTSTART").equals("DTSTART;VALUE=DATE:20260209") ||
            !doc.property("DUE").equals("DUE;VALUE=DATE:20260210") ||
            !doc.field("RRULE").equals("FREQ=WEEKLY;COUNT=3") ||
            !doc.field("STATUS").equals("NEEDS-ACTION") || !doc.field("SEQUENCE").equals("8") ||
            !doc.field("SUMMARY").equals("Water plants") || !doc.field("DESCRIPTION").equals("Keep, don’t discard") ||
            !doc.field("PRIORITY").equals("6") || !doc.field("CATEGORIES").equals("Garden") ||
            !doc.field("X-OTHER-COLOR").equals("Teal") || !doc.field("COMPLETED").isEmpty() ||
            !doc.field("PERCENT-COMPLETE").isEmpty()) throw new AssertionError("Incorrect weekly task advancement");
        var alarm = java.util.List.of("BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Leave alarm text alone",
            "TRIGGER;RELATED=END:-PT15M", "END:VALARM");
        if (!doc.getRaw().lines().toList().containsAll(alarm)) throw new AssertionError("Lost weekly alarm");
        dav.put(login, kind, step, Map.of("STATUS", "NEEDS-ACTION"));
        var reopened = task(dav, login, stepUid);
        var child = reopened.getDocument();
        if (!child.field("STATUS").equals("NEEDS-ACTION") || !child.field("RELATED-TO").equals(uid) ||
            !child.property("COMPLETED").isEmpty() || !child.property("PERCENT-COMPLETE").isEmpty() ||
            !child.field("X-STEP").equals("keep")) throw new AssertionError("Step was not reopened intact");
        dav.put(login, kind, advanced, Map.of("TASK-REMINDER", "30"));
        var edited = task(dav, login, uid);
        var triggers = edited.getDocument().getRaw().lines().filter(line -> line.startsWith("TRIGGER")).toList();
        if (!triggers.equals(java.util.List.of("TRIGGER;RELATED=END:-PT30M")) ||
            !edited.getDocument().getRaw().contains("DESCRIPTION:Leave alarm text alone"))
            throw new AssertionError("Wrong task reminder");
        dav.put(login, kind, null, Map.of("SUMMARY", "Check soil", "TASK-PARENT", uid));
        var rows = dav.fetch(login, kind);
        var added = rows.stream().filter(row -> row.getDocument().field("SUMMARY").equals("Check soil")).findFirst().orElseThrow();
        var newUid = added.getDocument().field("UID");
        if (rows.size() != 3 || newUid.isBlank() || newUid.equals(uid) || newUid.equals(stepUid) ||
            !added.getDocument().field("RELATED-TO").equals(uid)) throw new AssertionError("Wrong new task relationship");
        dav.delete(login, added);
        dav.delete(login, reopened);
        dav.delete(login, edited);
        if (!dav.fetch(login, kind).isEmpty()) throw new AssertionError("Unexpected task left over");
        System.out.println("Weekly task advancement, step reopening, reminder and stale write checks passed");
    }

    private static void offline(Dav dav, String[] values) {
        for (DavKind kind : DavKind.values()) {
            DavLogin login = new DavLogin("https://localhost:19894/fixture/" + kind.name() + "/", "fixture", "pass");
            var book = new OfflineDavBook(login.getUrl(), kind);
            var codec = new OfflineDavCodec(book);
            var writes = new java.util.concurrent.atomic.AtomicInteger();
            var disk = new java.util.concurrent.atomic.AtomicReference<OfflineDavCopy>();
            var lost = new IllegalStateException();
            String[] example = switch (kind) {
                case Contact -> java.util.Arrays.copyOfRange(values, 1, 5);
                case Event -> java.util.Arrays.copyOfRange(values, 5, 9);
                case Task -> java.util.Arrays.copyOfRange(values, 9, 13);
            };
            var fields = new java.util.LinkedHashMap<String, String>();
            fields.put(book.getTitleKey(), example[0]);
            if (kind == DavKind.Event) fields.put("DTSTART", "2027-02-03 09:00:00Z");
            else fields.put(book.getNotesKey(), example[2]);
            dav.put(login, kind, null, fields);
            var transfer = new OfflineDavTransfer(book, () -> kotlin.Unit.INSTANCE, () -> dav.fetch(login, kind),
                (row, change) -> {
                    if (disk.get().getChanges().get(0).getMark() != OfflineMark.Verify)
                        throw new AssertionError("Missing verification before transfer");
                    writes.incrementAndGet();
                    dav.put(login, kind, row, change);
                    if (kind == DavKind.Contact) throw lost;
                    return kotlin.Unit.INSTANCE;
                }, (old, next) -> {
                    var copy = codec.decode(codec.encode(next));
                    var last = disk.get();
                    if ((old == null) != (last == null) || (old != null && !old.getRevision().equals(last.getRevision())) ||
                            !disk.compareAndSet(last, copy)) throw new AssertionError("Stale revision");
                    return kotlin.Unit.INSTANCE;
                }, System::currentTimeMillis);
            transfer.refresh(null);
            var before = disk.get().getResources().get(0);
            String path = before.getHref();
            var local = book.edit(disk.get(), path, example[1], kind == DavKind.Event ? "" : example[3]);
            disk.set(codec.decode(codec.encode(local)));
            if (kind == DavKind.Event) dav.put(login, kind, before, Map.of("SUMMARY", example[3]));
            try {
                transfer.send(disk.get(), path);
                if (kind == DavKind.Contact) throw new AssertionError("Missing simulated lost receipt");
            } catch (IllegalStateException error) {
                if (error != lost || disk.get().getChanges().get(0).getMark() != OfflineMark.Verify) throw error;
            }
            transfer.refresh(disk.get());
            var changes = disk.get().getChanges();
            if (kind == DavKind.Event) {
                if (writes.get() != 0 || changes.size() != 1 || changes.get(0).getMark() != OfflineMark.Conflict ||
                        !example[1].equals(changes.get(0).getTitle())) throw new AssertionError("Calendar conflict lost");
            } else if (writes.get() != 1 || !changes.isEmpty()) throw new AssertionError("Unexpected offline replay");
            var remote = dav.fetch(login, kind);
            if (remote.size() != 1) throw new AssertionError("Unexpected duplicate");
            var item = remote.get(0);
            if (!Dav.INSTANCE.child(login.getUrl(), item.getHref()).toString().equals(path) ||
                    !item.getDocument().field("UID").equals(before.getDocument().field("UID")) ||
                    !item.getDocument().field(book.getTitleKey()).equals(kind == DavKind.Event ? example[3] : example[1]))
                throw new AssertionError("Unexpected offline destination or title");
            if (kind != DavKind.Event && !item.getDocument().field(book.getNotesKey()).equals(example[3]))
                throw new AssertionError("Offline notes changed");
            dav.delete(login, item);
        }
        System.out.println("Offline contact receipt, concurrent calendar edit and conditional task update passed");
    }

    private static void collections(Dav dav) {
        String base = "https://localhost:19894/fixture/";
        DavKind kind = DavKind.Task;
        DavLogin login = new DavLogin(base + "Task/", "fixture", "pass");
        var directory = dav.directory(login, kind, true);
        if (!directory.getHomes().equals(java.util.List.of(base)) ||
                directory.getCalendars().size() != 2 || directory.getCollections().size() != 1)
            throw new AssertionError("Wrong task directory");
        String title = "Reisen & Bücher <2027>";
        DavLogin next = dav.createTaskList(login, directory, base, title);
        if (!next.getUrl().startsWith(base) || !next.getUrl().endsWith("/"))
            throw new AssertionError("Wrong list location");
        String segment = next.getUrl().substring(base.length(), next.getUrl().length() - 1);
        if (java.util.UUID.fromString(segment).version() != 4) throw new AssertionError("Unexpected list identifier");
        var fresh = dav.directory(login, kind, true).getCollections();
        if (fresh.size() != 2 || fresh.stream().noneMatch(row ->
                row.getUrl().equals(next.getUrl()) && row.getTitle().equals(title)))
            throw new AssertionError("New list missing");
        var events = dav.directory(new DavLogin(base + "Event/", "fixture", "pass"), DavKind.Event, true);
        if (events.getCollections().size() != 1 ||
                !events.getCollections().get(0).getUrl().equals(base + "Event/"))
            throw new AssertionError("Task list offered for events");
        if (!dav.fetch(next, kind).isEmpty()) throw new AssertionError("Task list was not new");
        dav.put(next, kind, null, Map.of("SUMMARY", "Check timetable"));
        var only = dav.fetch(next, kind);
        if (only.size() != 1 || !only.get(0).getDocument().field("SUMMARY").equals("Check timetable") ||
                !dav.fetch(login, kind).isEmpty()) throw new AssertionError("Task stored in wrong list");
        System.out.println("Calendar homes, task-list creation and independent collection selection passed");
    }

    private static void noReplay(Dav dav, int port) {
        DavKind kind = DavKind.Contact;
        DavLogin login = new DavLogin("https://localhost:" + port + "/files/", "fixture", "pass");
        String text = "BEGIN:VCARD\r\nVERSION:4.0\r\nUID:one\r\nFN:Test\r\nEND:VCARD\r\n";
        var directory = new DavDirectory(java.util.List.of(), java.util.List.of(login.getUrl()), java.util.List.of());
        try {
            dav.createTaskList(login, directory, login.getUrl(), "Example");
            throw new AssertionError("Expected failed task-list creation");
        } catch (Exception expected) {
            if (!(expected instanceof IllegalStateException)) throw new AssertionError(expected);
        }
        var remote = new DavFileRemote(login, kind);
        var batch = DavFileCodec.INSTANCE.parse(kind, text.getBytes(StandardCharsets.UTF_8));
        if (!remote.submit(remote.preview(batch)).getUncertain()) throw new AssertionError("Expected failed import");
        var row = new DavResource("item.vcf", "\"etag\"", new DavDocument(text, kind));
        try {
            dav.put(login, kind, row, Map.of("FN", "Edit"));
            throw new AssertionError("Expected failed edit");
        } catch (Exception expected) {
            if (!(expected instanceof IllegalStateException)) throw new AssertionError(expected);
        }
        try {
            dav.delete(login, row);
            throw new AssertionError("Expected failed deletion");
        } catch (Exception expected) {
            if (!(expected instanceof IllegalStateException)) throw new AssertionError(expected);
        }
    }

    private static void exchangeFiles(Dav dav, DavLogin login, DavKind kind) {
        var codec = DavFileCodec.INSTANCE;
        var remote = new DavFileRemote(login, kind);
        try {
            remote.export();
            throw new AssertionError("Empty file offered");
        } catch (IllegalArgumentException expected) {
            if (!dav.fetch(login, kind).isEmpty()) throw expected;
        }
        String note = "a".repeat(68) + "🌿" + "b".repeat(72);
        String fixture = kind == DavKind.Contact
            ? "BEGIN:VCARD\nVERSION:4.0\nUID:one\nFN:Test Grün\nNOTE:" + note + "\nPHOTO:" + INLINE_PHOTO + "\nEND:VCARD\n" +
              "BEGIN:VCARD\nVERSION:3.0\nN:Muster;Erika;;;\nEND:VCARD\n"
            : """
              BEGIN:VCALENDAR
              VERSION:2.0
              PRODID:-//Test//EN
              BEGIN:VEVENT
              UID:one
              DTSTAMP:20261001T120000Z
              DTSTART:20261015T090000Z
              RRULE:FREQ=DAILY;COUNT=3
              SUMMARY:Test Grün
              END:VEVENT
              BEGIN:VEVENT
              UID:one
              DTSTAMP:20261001T120000Z
              RECURRENCE-ID:20261016T090000Z
              DTSTART:20261016T100000Z
              SUMMARY:Later
              END:VEVENT
              BEGIN:VEVENT
              UID:two
              DTSTAMP:20261001T120000Z
              DTSTART;VALUE=DATE:19990310
              SUMMARY:Old
              END:VEVENT
              END:VCALENDAR
              """;
        var parsed = codec.parse(kind, fixture.getBytes(StandardCharsets.UTF_8));
        var plan = remote.preview(parsed);
        if (plan.getCount() != 2 || !dav.fetch(login, kind).isEmpty()) throw new AssertionError("Unexpected preview");
        var result = remote.submit(plan);
        if (result.getImported() != 2 || result.getUncertain()) throw new AssertionError("Import failed");
        var rows = dav.fetch(login, kind);
        if (rows.size() != 2) throw new AssertionError("Wrong number of resources");
        var doc = rows.stream().map(DavResource::getDocument)
            .filter(d -> d.field("UID").equals("one")).findFirst().orElseThrow();
        if (kind == DavKind.Contact) {
            if (!note.equals(doc.field("NOTE"))) throw new AssertionError("Damaged UTF-8 note");
            requirePhoto(doc, INLINE_PHOTO, "Version 4 photo lost during import");
            var live = rows.stream().filter(r -> r.getDocument() == doc).findFirst().orElseThrow();
            dav.put(login, kind, live, Map.of("ORG", "Checked"), new ContactPhotoEdit.Replace(changedPhoto()));
            var changed = dav.fetch(login, kind).stream().filter(r -> r.getHref().equals(live.getHref())).findFirst().orElseThrow();
            requirePhoto(changed.getDocument(), SECOND_PHOTO, "Version 4 photo lost during update");
            dav.put(login, kind, changed, Map.of("ORG", "Edited"));
            var kept = dav.fetch(login, kind).stream().filter(r -> r.getHref().equals(live.getHref())).findFirst().orElseThrow();
            requirePhoto(kept.getDocument(), SECOND_PHOTO, "Version 4 photo lost during unrelated edit");
        } else if (!doc.instance(java.time.LocalDate.of(2026, 10, 16)).field("SUMMARY").equals("Later")) {
            throw new AssertionError("Exception missing");
        }
        byte[] export = remote.export();
        var reimport = remote.preview(codec.parse(kind, export));
        if (reimport.getCount() != 0 || reimport.getSkipped() != 2) throw new AssertionError("Bad round trip");
        var repeated = remote.preview(codec.parse(kind,
            fixture.replace("Test Grün", "Replacement").getBytes(StandardCharsets.UTF_8)));
        var again = remote.submit(repeated);
        if (again.getImported() != 0 || again.getSkipped() != 2) throw new AssertionError("Replayed import");
        if (!java.util.Arrays.equals(export, remote.export())) throw new AssertionError("Changed existing data");
        System.out.println(kind + " live file import, re-export and duplicate prevention passed");
    }

    private static MailEvent invitation(int sequence, String title) {
        String raw = String.join("\r\n", "BEGIN:VCALENDAR", "VERSION:2.0", "METHOD:REQUEST", "PRODID:-//Test//EN",
            "BEGIN:VEVENT", "UID:meeting-0915@example.test", "SEQUENCE:" + sequence, "DTSTAMP:20270102T090000Z",
            "DTSTART:20270210T090000Z", "DTEND:20270210T103000Z", "SUMMARY:" + title, "LOCATION:Room 4",
            "URL:https://meet.jit.si/WeeklyPlanning", "ORGANIZER:mailto:host@example.test",
            "ATTENDEE:mailto:guest@example.test", "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT15M",
            "DESCRIPTION:Private", "END:VALARM", "END:VEVENT", "END:VCALENDAR", "");
        var parsed = Invitation.Companion.read(raw.getBytes(StandardCharsets.UTF_8), "REQUEST",
            "host@example.test", "guest@example.test");
        return MailEvent.Companion.of(parsed);
    }

    private static void mailCalendar(Dav dav, DavLogin login) {
        var client = InviteCalendar.Companion.open(login);
        var now = java.time.Instant.parse("2027-01-03T10:11:12Z");
        kotlin.jvm.functions.Function0<kotlin.Unit> active = () -> kotlin.Unit.INSTANCE;
        var item = invitation(2, "Weekly planning");
        var first = client.preview(item, false, active);
        if (first.getChange() != MailChange.Add) throw new AssertionError("Missing new invitation");
        client.commit(first, now, active);
        var raw = dav.fetch(login, DavKind.Event).get(0).getDocument().getRaw();
        if (raw.contains("ATTENDEE") || raw.contains("ORGANIZER") || raw.contains("VALARM") || raw.contains("METHOD:"))
            throw new AssertionError("Personal appointment retained scheduling or alarm data");
        if (client.preview(item, false, active).getChange() != MailChange.Current)
            throw new AssertionError("Provider round trip did not preserve the invitation");
        var next = invitation(3, "Changed\\, weekly");
        var update = client.preview(next, false, active);
        if (update.getChange() != MailChange.Update) throw new AssertionError("Cannot update the private copy");
        client.commit(update, now.plusSeconds(60), active);
        if (client.preview(item, true, active).getChange() != MailChange.Protected)
            throw new AssertionError("Old reply can remove a newer calendar entry");
        var removal = client.preview(next, true, active);
        if (removal.getChange() != MailChange.Remove) throw new AssertionError("Missing conditional removal");
        client.commit(removal, now.plusSeconds(90), active);
        if (!dav.fetch(login, DavKind.Event).isEmpty()) throw new AssertionError("Personal copy not removed");
        client.commit(client.preview(next, false, active), now.plusSeconds(100), active);
        var beforeEdit = client.preview(next, true, active);
        var original = dav.fetch(login, DavKind.Event).get(0);
        dav.put(login, DavKind.Event, original, Map.of("SUMMARY", "Independent edit"));
        try {
            client.commit(beforeEdit, now.plusSeconds(120), active);
            throw new AssertionError("Old approval removed a newer event");
        } catch (Exception conflict) {
            if (!(conflict instanceof DavConflict)) throw new IllegalStateException(conflict);
        }
        if (client.preview(next, true, active).getChange() != MailChange.Protected)
            throw new AssertionError("Calendar edit was silently discarded");
        var edited = dav.fetch(login, DavKind.Event).get(0);
        if (!edited.getDocument().field("SUMMARY").equals("Independent edit")) throw new AssertionError();
        dav.delete(login, edited);
        System.out.println("Mail calendar personal copy, conditional update, removal and independent edit passed");
    }

    public static void main(String[] args) throws Exception {
        Dav dav = Dav.INSTANCE;
        noReplay(dav, Integer.parseInt(args[0]));
        offline(dav, args);
        for (DavKind kind : DavKind.values()) {
            DavLogin login = new DavLogin("https://localhost:19894/fixture/" + kind.name() + "/", "fixture", "pass");
            var collections = dav.discover(new DavLogin("https://localhost:19894/", "fixture", "pass"), kind);
            if (collections.size() != 1 || !collections.get(0).getUrl().equals(login.getUrl()))
                throw new AssertionError("Wrong collection discovery for " + kind);
            String title = kind == DavKind.Contact ? "FN" : "SUMMARY";
            Map<String, String> fields = switch (kind) {
                case Contact -> Map.of(title, "Fixture", "EMAIL", "test@example.test");
                case Event -> Map.of(title, "Fixture", "DTSTART", "2026-12-30 12:00", "DTEND", "2026-12-30 13:00");
                case Task -> Map.of(title, "Fixture", "DUE", "2026-12-31");
            };
            dav.put(login, kind, null, fields);
            DavResource first = dav.fetch(login, kind).get(0);
            if (!first.getDocument().field(title).equals("Fixture")) throw new AssertionError();
            dav.put(login, kind, first, Map.of(title, "Changed"));
            DavResource second = dav.fetch(login, kind).get(0);
            if (!second.getDocument().field(title).equals("Changed")) throw new AssertionError();
            try {
                dav.delete(login, first);
                throw new AssertionError("Stale delete allowed");
            } catch (Exception conflict) {
                if (!(conflict instanceof DavConflict)) throw new IllegalStateException(conflict);
            }
            if (kind == DavKind.Event) {
                dav.put(login, kind, second, Map.of("RRULE", "FREQ=DAILY"));
                DavResource repeated = dav.fetch(login, kind).get(0);
                var day = java.time.LocalDate.of(2026, 12, 31);
                dav.modifyInstance(login, repeated, day, Map.of("SUMMARY", "Only one"));
                DavResource changed = dav.fetch(login, kind).get(0);
                if (!changed.getDocument().instance(day).field(title).equals("Only one")) throw new AssertionError();
                dav.modifyInstance(login, changed, day, null);
                second = dav.fetch(login, kind).get(0);
                if (second.getDocument().occurrences(day, day.plusDays(1)).size() != 0) throw new AssertionError();
            }
            if (kind == DavKind.Contact) {
                dav.put(login, kind, null, Map.of(title, "Duplicate", "EMAIL", "test@example.test", "NOTE", "kept"),
                    new ContactPhotoEdit.Replace(changedPhoto()));
                DavResource other = dav.fetch(login, kind).stream()
                    .filter(row -> row.getDocument().field(title).equals("Duplicate")).findFirst().orElseThrow();
                protectGroup(dav, login, second, other);
                dav.merge(login, second, other);
                var after = dav.fetch(login, kind);
                if (after.size() != 1) throw new AssertionError("Expected one card after the confirmed merge");
                DavDocument merged = after.get(0).getDocument();
                requirePhoto(merged, SECOND_PHOTO, "Merge lost inline photo");
                if (!merged.field("UID").equals(second.getDocument().field("UID"))) throw new AssertionError("Wrong surviving UID");
                if (!merged.field("FN").equals("Changed")) throw new AssertionError("Primary name changed");
                if (!merged.field("NOTE").lines().toList().equals(java.util.List.of("FN: Duplicate", "kept")))
                    throw new AssertionError("Alternate name or note missing");
                if (!merged.values("EMAIL").equals(java.util.List.of("test@example.test"))) throw new AssertionError("Repeated address");
                second = after.get(0);
            }
            dav.delete(login, second);
            if (!dav.fetch(login, kind).isEmpty()) throw new AssertionError();
            System.out.println(kind + " create, edit, stale deletion rejection and delete passed");
            if (kind == DavKind.Event) mailCalendar(dav, login);
            if (kind == DavKind.Contact) contactFields(dav, login);
            if (kind == DavKind.Task) taskDetails(dav, login);
            else exchangeFiles(dav, login, kind);
        }
        collections(dav);
    }
}
