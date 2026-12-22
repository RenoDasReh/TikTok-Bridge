# flowdirector-tiktok-bridge

A small standalone program that watches one public TikTok LIVE and streams its events as JSON over a local WebSocket. Any program can consume it: stream tools, overlays, bots. FlowDirector uses it as a separate process.

It is built on [TikTok-Live-Connector](https://github.com/zerodytrash/TikTok-Live-Connector), an unofficial reverse-engineering project not affiliated with TikTok or ByteDance. TikTok may change its protocol at any time.

## Run

Requires Node.js 22 or newer.

```sh
npm install
npm run build
TIKTOK_USERNAME=someone BRIDGE_PORT=8787 npm start
```

| Variable | Required | Meaning |
|---|---|---|
| `TIKTOK_USERNAME` | yes | Account whose LIVE is watched, with or without `@` |
| `BRIDGE_PORT` | no | Port on `127.0.0.1`; `0` or unset picks a free one, printed on start |
| `EULER_API_KEY` | no | [Euler Stream](https://www.eulerstream.com) key, raises the signing limits |
| `BRIDGE_ALLOWED_ORIGINS` | no | Comma-separated browser origins allowed to connect (e.g. an overlay page). Clients without an `Origin` header are always allowed. |

The bridge only listens on `127.0.0.1`. It waits while the account is offline (checks once a minute) and reconnects after drops. It stops on `SIGINT`, `SIGTERM`, or a `{ "type": "shutdown" }` message from a parent process (Electron `utilityProcess`).

## Interface

`GET /health` returns `{ "ok": true, "protocol": 1, "username": "…", "status": "…" }`.

`ws://127.0.0.1:<port>/events` sends one JSON object per message. The full typed contract is in [`src/protocol.ts`](src/protocol.ts).

| `type` | Fields | Notes |
|---|---|---|
| `hello` | `protocol`, `username`, `status` | First message on every connection |
| `status` | `status`, `reason?`, `message?` | `status` is `idle`, `connecting`, `live`, `ended` or `error`; `reason` is `invalid_username`, `rate_limited` or `connection_failed` |
| `chat` | `user`, `text` | |
| `like` | `user`, `count`, `total` | `total` is TikTok's room total or `null` |
| `gift` | `user`, `giftId`, `name`, `diamonds`, `giftType`, `repeatCount`, `repeatEnd` | `giftType` 1 is a streak: one message per step, the last with `repeatEnd: true`. Count it once at the end. |
| `join` | `user` | |
| `viewers` | `count` | |

Every message has a `timestamp` (ms since epoch). `user` is `{ id, uniqueId, nickname, avatarUrl }`.

## Development

```sh
npm install
npm test          # node:test via tsx
npm run typecheck
npm run lint
npm run dev       # runs src/main.ts directly, reads .env (see .env.example)
```

## License

AGPL-3.0-only, see [LICENSE](LICENSE). The bundled TikTok-Live-Connector and tiktok-live-proto are licensed under AGPL-3.0 with additional terms by their authors; see their LICENSE files in `node_modules`, which the build ships as `THIRD_PARTY_LICENSES.txt` next to the bundle.
