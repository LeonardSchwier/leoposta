import org.schwier.leoposta.*;
import java.nio.charset.StandardCharsets;
import java.util.Map;

class DavLive {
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
            ? "BEGIN:VCARD\nVERSION:4.0\nUID:one\nFN:Test Grün\nNOTE:" + note + "\nEND:VCARD\n" +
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
                dav.put(login, kind, null, Map.of(title, "Duplicate", "EMAIL", "test@example.test", "NOTE", "kept"));
                DavResource other = dav.fetch(login, kind).stream()
                    .filter(row -> row.getDocument().field(title).equals("Duplicate")).findFirst().orElseThrow();
                dav.merge(login, second, other);
                var after = dav.fetch(login, kind);
                if (after.size() != 1) throw new AssertionError("Expected one card after the confirmed merge");
                DavDocument merged = after.get(0).getDocument();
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
            if (kind != DavKind.Task) exchangeFiles(dav, login, kind);
        }
    }
}
