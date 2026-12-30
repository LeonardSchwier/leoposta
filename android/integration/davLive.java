import org.schwier.leoposta.*;
import java.util.Map;

class DavLive {
    public static void main(String[] args) {
        Dav dav = Dav.INSTANCE;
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
        }
    }
}
