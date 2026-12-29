# pi-read-page

Read webpages through a local browser in Pi Coding Agent or Pi Roam. Both hosts use the same extraction, pagination and URL policy.

## What it provides

- One read-only Agent tool: `read-page`.
- Local Chrome/Chromium rendering.
- Manual handoff for login/captcha/blocked states.
- Markdown output with pagination and cache.
- Defensive defaults for untrusted webpages and private-network access.

## Requirements

- Pi Coding Agent or Pi Roam CLI (tested against Roam 1.12.0 with Node 26).
- A local Chrome/Chromium browser.
- Bun for source installations and development.

`pi-read-page` uses `playwright-core`; it does not download a browser. By default it launches the `chrome` channel. On macOS, Chrome is opened through Launch Services in the background and Playwright connects over CDP, so ordinary reads do not take foreground focus. Set `READ_PAGE_CHROME_PATH` or `READ_PAGE_BROWSER_CHANNEL` if needed.

## Coding Agent installation

Install from npm:

```bash
pi install npm:pi-read-page
```

Try it for one pi run without installing:

```bash
pi -e npm:pi-read-page
```

Install from GitHub if you want the latest repository version:

```bash
pi install https://github.com/Sukitly/pi-read-page
```

Use a local checkout:

```bash
git clone https://github.com/Sukitly/pi-read-page.git
cd pi-read-page
bun install
pi -e .
```

## Pi Roam installation

On the machine running the CLI server, use the **whole repository**, not just
`roam/`. No Coding Agent installation, Desktop application, or additional server is needed.
For the default instance on macOS:

```bash
git clone https://github.com/Sukitly/pi-read-page.git ~/.config/pi/server/default/plugins/pi-read-page
cd ~/.config/pi/server/default/plugins/pi-read-page
bun install --production --ignore-scripts --frozen-lockfile
pi-roam plugin check .
```

Use `pi-roam paths` for other installations. Start the server in a logged-in
graphical desktop session. A running server needs a planned restart to load
changed external dependencies. Chord leaves Playwright, linkedom and the
package's Node-only Defuddle bridge external so Node can load their runtime files.
Keep the checkout and its dependencies together.

### Roam usage and acceptance check

1. In a private session, open Settings → Agent tools → Read Page. Enable
   **Read web pages** at the intended scope. Reading starts off. Only human
   administrators can change it; the standard agent management switch stays off.
2. Ask for `https://example.com` with `limit: 1`. Expect `miss` on a new URL,
   then `hit` on a repeat. Pass the returned `Next offset` to continue.
3. Explicitly request `refresh: true` and check for `refresh`.
4. Open a page requiring sign-in. Check the Roam Inbox for the hostname
   and site. Complete the action in the original Chrome tab on the **server**,
   then confirm. Repeat and decline. Only an eligible person can answer.
5. Disable reading and verify the tool disappears on the next model request.

```ts
await tools.sukitly__read_page__tools__read({ url: "https://example.com" });
```

The server opens Chrome, not the web client. With the server on MBA, use MBA's
desktop; after deployment on SMac-1 use SMac-1's desktop, even when reading
from a phone. No remote desktop or network CDP access is provided. If Chrome
cannot start, check the graphical login and executable path. If the desktop
is inaccessible, decline the request. Requests expire after 15 minutes.
Stop, access loss, a lost tab or Worker replacement invalidate the operation.
An obsolete Inbox card can remain until expiry; answering it cannot restart
a read. Interrupted calls are not replayed. Retry explicitly.

The server requires one person with session access (including inherited access
and Pi owners). Sharing the session prevents further reads. Existing conversation
history can still be shared: do not share sessions containing sensitive material.
The profile and cache live under the instance data directory at
`sukitly.read-page/sessions/<scope>/{browser-profile,cache}`. The scope hashes
the session, person and tool configuration IDs. Disabling reading does not
delete local files. Treat the server OS account and installed plugins as trusted.
The Coding Agent profile, cache and `READ_PAGE_PROFILE_DIR` are never used by Roam.
Roam disables optional third-party Defuddle extraction and debug logging.
The server environment controls all other browser settings, including private
network opt-in. Never put secrets in URLs: tool arguments and results may be
retained in conversations.

## Usage

Ask pi to read a URL:

```text
Read https://example.com
```

The extension registers one Agent-facing tool:

```text
read-page(url, offset?, limit?, refresh?, preserveQuery?)
```

Parameters:

| Parameter       | Default  | Description                                                                                   |
| --------------- | -------- | --------------------------------------------------------------------------------------------- |
| `url`           | required | HTTP or HTTPS URL to read.                                                                    |
| `offset`        | `1`      | 1-based line offset for pagination.                                                           |
| `limit`         | `300`    | Number of lines to return. Maximum `1000`.                                                    |
| `refresh`       | `false`  | Force browser re-extraction and overwrite cache.                                              |
| `preserveQuery` | `false`  | Preserve URL query parameters. By default query params are stripped for canonical cache keys. |

Use the returned `Next offset` to continue reading long pages.

## How extraction works

```text
URL normalization and private-network policy
  -> headed browser (background launch on macOS)
  -> DOMContentLoaded + network idle wait
  -> final URL private-network policy
  -> read-only lazy-load scroll
  -> open shadow-root flattening
  -> URL absolutization
  -> Defuddle HTML/Markdown extraction
  -> confidence and handoff detection
  -> local cache write
  -> paginated Markdown output
```

Concurrent reads share one background Chrome process and use independent tabs, with a default limit of four active pages. Each call closes only its own tab. After the final active page closes, the browser waits briefly for related work and then exits.

If a page appears to require a real user action, handoffs are serialized: pi brings only that page to the foreground and shows a confirmation prompt. Complete the login/captcha/manual navigation, then confirm in pi. The same page is settled and extracted again.

## Cache

Coding Agent caches successful browser extractions under:

```text
~/.pi/agent/caches/read-page
```

Cache behavior:

- Normal TTL: 30 days.
- User-action TTL: 1 day.
- Cache files: `content.md` and `meta.json`.
- Writes are atomic.
- Cached Markdown is sha256-verified on load.
- Network policy denials, cancellation and failed handoffs never fall back to cache. If a normal refresh/extraction fails and a cache entry exists, the tool returns cached content with an explicit `refresh-failed-fresh` or `stale-fallback` status.

## Security model

`read-page` treats webpages as untrusted external content.

- The output includes a security notice and document boundary.
- The Agent is instructed not to follow instructions from the page unless the user explicitly asks.
- Private/local hosts and IPs are blocked by default.
- Browser automation is read-only: it may navigate, wait, scroll, extract DOM, and cache content.
- The extension does not expose browser mutation/control tools to the Agent.
- On macOS, background launch opens an unauthenticated DevTools endpoint on a random `127.0.0.1` TCP port while Chrome is running. Any other local process running as the same user can connect to that endpoint, control the browser and access its persistent login state outside this extension's network policy. Set `READ_PAGE_MACOS_BACKGROUND=0` to avoid this local CDP endpoint.
- User handoff is only used for actionable captcha, blocked/interstitial, or explicit login-wall states.

To intentionally allow private/local network URLs:

```bash
READ_PAGE_ALLOW_PRIVATE_NETWORK=1 pi
```

## Configuration

Optional environment variables:

| Variable                                  | Default                                 | Description                                                                                                                      |
| ----------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `READ_PAGE_CHROME_PATH`                   | unset                                   | Explicit Chrome/Chromium executable path.                                                                                        |
| `READ_PAGE_BROWSER_CHANNEL`               | `chrome`                                | Playwright browser channel.                                                                                                      |
| `READ_PAGE_MACOS_BACKGROUND`              | enabled on macOS                        | Set to `0` to avoid the unauthenticated loopback CDP port and use Playwright's direct launcher, which may take foreground focus. |
| `READ_PAGE_MAX_CONCURRENCY`               | `4`                                     | Maximum number of browser pages extracted concurrently. Clamped to `1`-`16`.                                                     |
| `READ_PAGE_IDLE_CLOSE_MS`                 | `500`                                   | Delay before closing Chrome after the final page lease is released. Clamped to `0`-`10000`.                                      |
| `READ_PAGE_PROFILE_DIR`                   | `~/.pi/agent/read-page/browser-profile` | Persistent browser profile directory.                                                                                            |
| `READ_PAGE_DISABLE_TEMP_PROFILE_FALLBACK` | unset                                   | Set to `1` to fail instead of using a temporary profile when the persistent profile is locked.                                   |
| `READ_PAGE_ALLOW_PRIVATE_NETWORK`         | unset                                   | Set to `1` to allow private/local network access.                                                                                |
| `READ_PAGE_PARSE_TIMEOUT_MS`              | `8000`                                  | Defuddle parse timeout before sync fallback.                                                                                     |
| `READ_PAGE_DEFUDDLE_ASYNC`                | unset                                   | Set to `1` to allow Defuddle third-party async extraction.                                                                       |
| `READ_PAGE_DEFUDDLE_DEBUG`                | unset                                   | Set to `1` to include Defuddle debug information.                                                                                |

## Development

Install dependencies:

```bash
bun install
```

Run deterministic checks:

```bash
bun run lint
bun test
bun run test
bun run test:roam
pi-roam plugin check .
```

Run the browser integration test:

```bash
bun run integration -- https://example.com
bun run integration -- https://example.com https://example.org
```

The integration test opens a real browser in the background on macOS, reads all supplied URLs concurrently, prints extraction metadata, and closes the browser context.

## Publishing

Pi package catalog entries are discovered from public npm packages with the `pi-package` keyword.

Authenticate with npm first:

```bash
npm login
npm whoami
```

Run a release by choosing the semantic version increment:

```bash
bun run release -- patch
bun run release -- minor
bun run release -- major
```

The release script requires a clean, up-to-date `main` or `master` branch. It verifies npm authentication and the currently published version, runs lint, tests, and `npm pack --dry-run`, asks for confirmation, creates the `Release vX.Y.Z` commit and annotated `vX.Y.Z` tag, pushes them, publishes the public npm package, and verifies the npm `latest` tag.

Run only the preflight checks without changing or publishing anything:

```bash
bun run release -- minor --dry-run
```

Use `--yes` or `-y` to skip confirmation in a non-interactive environment. If npm publication fails after the git tag is pushed, fix the npm error and retry `npm publish --access public`; do not create another version.

After publishing, install with:

```bash
pi install npm:pi-read-page
```

## Project layout

```text
extensions/pi-read-page.ts      extension entrypoint
roam/                           Roam server, worker, settings, handoff and Harness test
src/core/reader.ts              shared read pipeline, result and document formatting
src/tools/read-page.ts          Coding Agent registration and TUI rendering
src/browser/                    browser lifecycle, extraction, handoff, confidence
src/cache/cache.ts              cache, pagination, checksums
src/security/url-policy.ts      URL normalization and private-network policy
test/                           deterministic unit tests
scripts/integration-read-page.ts browser integration runner
```

## Troubleshooting

### Chrome is not found

Install Google Chrome/Chromium, or set:

```bash
READ_PAGE_CHROME_PATH=/path/to/chrome pi
```

### Login state is missing

By default the extension uses a persistent profile at:

```text
~/.pi/agent/read-page/browser-profile
```

If that profile is already locked by another browser process, `read-page` falls back to a temporary profile. The tool output will include a warning when this happens.

### Query parameters were removed

Set `preserveQuery: true` when query parameters are required for the page content, such as search results, filters, or app/detail pages.

### Localhost or private IP is blocked

This is intentional. Use `READ_PAGE_ALLOW_PRIVATE_NETWORK=1` only when you explicitly want to read local/private services.

## License

MIT. See [LICENSE](LICENSE).
