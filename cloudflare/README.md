# Cloudflare Workers for uk.lodolite.studio

Two small Workers live here. Neither is required to serve the static page:
GitHub Pages already hosts the build, and without these Workers the page boots
inline/single-CPU and the guest has no network on `uk.lodolite.studio`.

## 1. `headers/` — cross-origin isolation in front of GitHub Pages

`uk.lodolite.studio/*` is already proxied through Cloudflare to GitHub Pages.
This Worker passes the request through and adds:

- `Cross-Origin-Opener-Policy: same-origin`
- `Cross-Origin-Embedder-Policy: require-corp`

That makes the page cross-origin isolated, which enables `SharedArrayBuffer`,
Worker mode and multi-CPU SMP. Without it the page falls back to inline,
single-CPU mode.

```sh
npx wrangler login          # or export CLOUDFLARE_API_TOKEN=...
cd cloudflare/headers
npx wrangler deploy
```

`wrangler.toml` routes `uk.lodolite.studio/*` in zone `lodolite.studio`.
If the route conflicts with anything, an alternative with no Worker at all is
a **Transform Rule** (Rules → Transform Rules → Modify Response Header) adding
the same two headers on `uk.lodolite.studio`.

## 2. `wisp/` — Wisp v1 endpoint at `wisp.lodolite.studio`

The page's guest network (`wispBackend()` in `js/core/net-wisp.ts`) multiplexes
the guest's TCP connections over one WebSocket. The upstream Wisp server only
allows its own origins, so this Worker gives `uk.lodolite.studio` its own
endpoint.

```sh
cd cloudflare/wisp
npx wrangler deploy         # creates the custom domain/DNS for wisp.lodolite.studio
```

`wrangler.toml` sets `ALLOWED_ORIGINS`; browser handshakes with another
`Origin` get 403. Requests without `Origin` (Node CLI, tests) are allowed.
The Worker uses `cloudflare:sockets` for outbound TCP:

- TCP only — UDP CONNECTs are refused with Wisp close reason `0x48`, like the
  project's Wisp server. Guest DNS/DHCP still work (handled in `NetStack`).
- No DNS resolution in the Worker beyond `connect({ hostname, port })`; the
  guest's fake `198.18.0.0/15` addresses are mapped back to names by the client
  before CONNECT.
- Long-lived WebSockets and TCP sockets require a Workers plan that allows
  them; check the account's limits.

After deploying, the site build uses it via `KW_WISP` in
`.github/workflows/pages.yml`:

```yaml
KW_WISP: "wss://wisp.lodolite.studio/"
```

or at runtime with `?wisp=wss://wisp.lodolite.studio/`.

## Cloudflare compression and `.zip`

Cloudflare gzips `application/octet-stream` responses on this zone, which
breaks the browser's `206 Range` handling for the `.erofs` images. The Pages
workflow therefore builds with `KW_DISTRO_SUFFIX=.zip` so images are served
uncompressed. If you add a **Compression Rule** excluding `/distros/*` (or
disabling compression for `application/octet-stream` on `uk.lodolite.studio`),
you can drop `KW_DISTRO_SUFFIX` from the workflow and the `servedName` suffix
stays empty.
