# Join button for online meetings

## Behaviour

- The event editor and the invitation card show "Join <service>" with the host next to it.
- Services: Teams, Zoom, Google Meet, Webex, Jitsi (meet.jit.si, 8x8.vc), Nextcloud Talk.
- The link comes from the conference properties of the event, then its location, then its description.
- Only `https` without a user name or a port is offered. The host and the path must fit the service.
- Nextcloud Talk runs on any host, so it is offered only when no named service is found, and the shown host tells where the link goes.
- The invitation card uses the same link protection and tracking preferences as the rest of the message. Calendar editor links open directly.
- At most 200 links of up to 2000 characters are examined, once per event.
- A cancelled invitation has no button. The link opens in the system browser.

## Not included

Self-hosted Jitsi servers, and links that a mail gateway has rewritten.
