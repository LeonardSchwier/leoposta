Moves 14 suppressed timer calls out of six server tests (based on main, independent of #102).

- throttle: `await Promise.resolve()` replaces a 5 ms sleep.
- contacts.load: simulated REPORT latency uses `after` from `server/lib/timers.js`; the background-refresh poll uses `pause`; "load has started" waits on `calls.bookPropfind` instead of 50 ms.
- imappool: waits until the fake server reports zero open sockets instead of 100 ms.
- idle, scheduledApi, scheduler: `pause` from `server/lib/timers.js` for polling and quiet windows. idle no longer wraps `globalThis.setInterval`; that wrapper only cleared leaked intervals after the fact, which hid leaks.
- `timerModules` unchanged, no new suppressions. After merging origin/main: 17 calls in 11 files remain.

Not run: e2e (no e2e files touched).

## Evidence

```
$ npm run lint

(exit 0)

$ npm run typecheck
1797076548144 START "/tmp/claude-1000/-home-dfschwier/2e81d3f8-3c96-4422-a028-12e4db4f1d02/scratchpad/lp-timers"
1797076548146 COMPLETED 503 FILES 0 ERRORS 3 WARNINGS 1 FILES_WITH_PROBLEMS
(exit 0)

$ npm test
 Test Files  103 passed (103)
      Tests  787 passed (787)
(exit 0)

$ npm run test:server
ℹ tests 794
ℹ pass 794
ℹ fail 0
(exit 0)

```

🤖 Generated with [Claude Code](https://claude.com/claude-code)
