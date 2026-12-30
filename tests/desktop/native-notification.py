import json
import os
import secrets
import smtplib
import subprocess
import sys
import time
from email.message import EmailMessage
from pathlib import Path

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, Gio, GLib


SERVICE = "org.freedesktop.Notifications"
OBJECT = "/org/freedesktop/Notifications"
NOTIFY = '<node><interface name="' + SERVICE + '"><method name="Notify">' + "".join(
    '<arg direction="in" type="' + kind + '"/>' for kind in ["s", "u", "s", "s", "s", "as", "a{sv}", "i"]
) + '<arg direction="out" type="u"/></method></interface></node>'

data = Path(os.environ["XDG_DATA_HOME"]) / "org.schwier.leoposta"
data.mkdir(parents=True)
offset = 10 * int(os.environ["E2E_STACK_ID"])
account = "notify-" + secrets.token_hex(8) + "@example.test"
smtp = 3587 + offset
events = []


def notify(bus, sender, path, interface, method, args, invocation):
    events.append((sender, args.unpack()))
    invocation.return_value(GLib.Variant("(u)", (len(events),)))


def deliver(subject):
    mail = EmailMessage()
    mail["Subject"] = subject
    mail["From"] = "Example Sender <sender@example.test>"
    mail["To"] = account
    mail.set_content("Test message")
    with smtplib.SMTP("127.0.0.1", smtp, timeout=10) as client:
        refused = client.send_message(mail)
        assert not refused


def find(name, node=None):
    if node is None:
        node = Atspi.get_desktop(0)
    if node.get_name().startswith(name) and node.get_n_actions() and node.get_state_set().contains(Atspi.StateType.ENABLED):
        return node
    for i in range(node.get_child_count()):
        child = node.get_child_at_index(i)
        if child:
            found = find(name, child)
            if found:
                return found
    return None


def wait(label, condition, timeout=30):
    deadline = time.monotonic() + timeout
    loop = GLib.MainLoop()
    while time.monotonic() < deadline:
        if app.poll() is not None:
            raise RuntimeError("Tauri exited before " + label)
        try:
            result = condition()
            if result:
                return result
        except GLib.Error:
            pass
        GLib.timeout_add(125, loop.quit)
        loop.run()
    raise TimeoutError(label)


def click(name):
    item = wait(name, lambda: find(name))
    activated = item.do_action(0)
    assert activated, name
    print("Activated", name, flush=True)


def run():
    click("Main Menu")
    click("Preferences")
    click("General")
    label = "Notify me about new mail"
    box = wait(label, lambda: find(label))
    assert not box.get_state_set().contains(Atspi.StateType.CHECKED)
    click(label)
    wait("notification preference enabled", lambda: (control := find(label)) and control.get_state_set().contains(Atspi.StateType.CHECKED))
    click("Close preferences")
    for n in range(5):
        deliver("Ready " + str(n))
        try:
            wait("watching INBOX", lambda: events, 3)
            break
        except TimeoutError:
            continue
    assert events and all(event[1][4].startswith("Ready ") for event in events)
    deliver("Lunch <today> & tomorrow")
    sender, message = wait("D-Bus notification", lambda: next((event for event in events if event[1][4] == "Lunch &lt;today&gt; &amp; tomorrow"), None))
    pid = bus.call_sync("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus",
                        "GetConnectionUnixProcessID", GLib.Variant("(s)", (sender,)), None,
                        Gio.DBusCallFlags.NONE, 5000, None).unpack()[0]
    assert pid == app.pid
    assert message[:4] == ("Leoposta", 0, "org.schwier.leoposta", "Example Sender")
    assert all(event[1][4] != "Already there" for event in events)
    print("PASS: Tauri preferences, SMTP to IMAP, native notification from the application on D-Bus")


bus = Gio.bus_get_sync(Gio.BusType.SESSION)
info = Gio.DBusNodeInfo.new_for_xml(NOTIFY)
bus.register_object(OBJECT, info.interfaces[0], notify, None, None)
reply = bus.call_sync("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "RequestName",
                      GLib.Variant("(su)", (SERVICE, 4)), None, Gio.DBusCallFlags.NONE, 5000, None)
assert reply.unpack() == (1,)
Atspi.init()
(data / "accounts.json").write_text(json.dumps([{
    "id": "test-notifications", "name": "Desktop test", "email": account,
    "imapHost": "127.0.0.1", "imapPort": 3143 + offset, "imapTls": False, "imapUser": account, "imapPass": "pass",
    "smtpHost": "127.0.0.1", "smtpPort": smtp, "smtpTls": False, "smtpUser": account, "smtpPass": "pass"
}]))
deliver("Already there")
app = subprocess.Popen([sys.argv[1]])
try:
    run()
finally:
    app.terminate()
    try:
        app.wait(timeout=10)
    except subprocess.TimeoutExpired:
        app.kill()
        app.wait()
    Atspi.exit()
