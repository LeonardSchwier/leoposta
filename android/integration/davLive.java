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

    private static void noReplay(Dav dav, int port) {
        DavKind kind = DavKind.Contact;
        DavLogin login = new DavLogin("https://localhost:" + port + "/files/", "fixture", "pass");
        String text = "BEGIN:VCARD\r\nVERSION:4.0\r\nUID:one\r\nFN:Test\r\nEND:VCARD\r\n";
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

    public static void main(String[] args) {
        Dav dav = Dav.INSTANCE;
        noReplay(dav, Integer.parseInt(args[0]));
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
            if (kind == DavKind.Contact) contactFields(dav, login);
            if (kind != DavKind.Task) exchangeFiles(dav, login, kind);
        }
    }
}
