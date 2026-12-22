# Cloudflare Workers for uk.lodolite.studio

Two Workers live here. GitHub Pages still serves the static build; without
these Workers the page boots inline/single-CPU and the guest has no network on
`uk.lodolite.studio`.

## 1. `headers/` — cross-origin isolation + image validators in front of GitHub Pages

`uk.lodolite.studio/*` is proxied through Cloudflare to GitHub Pages. This
Worker passes the request through and adds:

- `Cross-Origin-Opener-Policy: same-origin`
- `Cross-Origin-Embedder-Policy: require-corp`

That makes the page cross-origin isolated, which enables `SharedArrayBuffer`,
Worker mode and multi-CPU SMP. Without it the page falls back to inline,
single-CPU mode.

It also fixes two distro-image problems on this zone:

- **ETag drift:** GitHub Pages' ETag is size+mtime, so every deploy changes the
  ETag of a content-addressed image while Cloudflare's edge still holds the
  old one. The page's range reader then sees two ETags for one image and fails
  with guest I/O errors. The Worker sets `ETag: "<content hash>"` (from the
  image name) and `Cache-Control: public, max-age=31536000, immutable`.
- **Cached full 200 answering Range requests:** Cloudflare's default cache for
  `.zip` can cache a full 200 and answer `Range` with it, which the page
  rejects ("server does not support Range requests"). For `/distros/*` the
  Worker adds a per-request query to the upstream fetch to bypass the edge
  cache; the browser cache (`force-cache` in the SDK) still keeps the ranges.
- **If-Range with the synthetic ETag:** the browser sends `If-Range` on cached
  range reads; the origin does not know the synthetic ETag and would answer
  200 (full) instead of 206. The Worker strips `If-Range` on the upstream
  distro fetch.

```sh
npx wrangler login          # or export CLOUDFLARE_API_TOKEN=...
cd cloudflare/headers
npx wrangler deploy
```

`wrangler.toml` routes `uk.lodolite.studio/*` in zone `lodolite.studio`.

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

Implementation notes:

- Outbound TCP uses `cloudflare:sockets` `connect()`. Workers deliver binary
  WebSocket messages as **Blob**, not ArrayBuffer; the Worker decodes those
  (and ArrayBuffer/views) in order.
- DATA can arrive right after CONNECT, before `socket.opened` resolves; early
  DATA is buffered per stream and flushed once the socket is open.
- **TCP only** — UDP CONNECTs are refused with Wisp close reason `0x48`, like
  the project's Wisp server. Guest DNS/DHCP still work (handled in `NetStack`).
- Cloudflare's TCP proxy refuses some destinations, notably plain HTTP to
  `example.com:80` ("trying to connect to a HTTP-based service"); TCP 443 and
  22 work (tested `deb.debian.org:443`, `google.com:443`, `github.com:22`).
  `deb.debian.org:80` also worked in testing.
- No DNS in the Worker beyond `connect({ hostname, port })`; the guest's fake
  `198.18.0.0/15` addresses are mapped back to names by the client before
  CONNECT.
- Long-lived WebSockets and TCP sockets require a Workers plan that allows
  them.

After deploying, the site build uses it via `KW_WISP` in
`.github/workflows/pages.yml`:

```yaml
KW_WISP: "wss://wisp.lodolite.studio/"
```

or at runtime with `?wisp=wss://wisp.lodolite.studio/`.

This fork also clears `DEFAULT_ROUTES` in `web/src/config.ts`: the project's
`mirror.unkernel.dev` answers `uk.lodolite.studio` with `403 Origin not
allowed`, so guest HTTP goes through the Wisp Worker by default (equivalent to
`?routes=0` upstream).

## Cloudflare compression and `.zip`

Cloudflare gzips `application/octet-stream` responses on this zone, which
breaks the browser's `206 Range` handling for `.erofs` images. The Pages
workflow builds with `KW_DISTRO_SUFFIX=.v3.zip` so images are served
uncompressed, and the `.v3` segment moves past browsers that cached a bad
earlier range response. If you add a **Compression Rule** excluding
`/distros/*` (or disabling compression for `application/octet-stream` on
`uk.lodolite.studio`), you can simplify the suffix.
