# AddrBoy web

A local web interface for the handheld's save file. It opens the `.srm` (or `.sav`) named in
`web/.env` automatically, shows the same wallets and addresses, and saves changes back into it in
the console's format. Copy the file to and from the handheld however you like (sync tool, SD
card, ...).

- Wallets in the console's sort order (A-Z, Z-A, Custom), with an ALL / COLD / HOT / EXCH / EXT
  filter for this page
- Each address in groups of four, its format (BTC), stored and checked dates, a Copy button, and
  QR Codes: the address itself, or the same explorer pages as the handheld's Choose QR
- New wallet, edit (name, type, the five addresses), delete, move (custom order), sort
- Addresses are checked while you type with the console's rules (EIP-55, BIP-173/350,
  Base58Check, SOL, SUI, APT); paste them with or without spaces
- The exchange recheck reminder, as on the handheld
- All four handheld themes across the page and dialogs: Field Guide, Net Link, Pocket LCD,
  and Phosphor, with a selector that saves the choice in the handheld's format
- Optional external origin for Tailscale Serve or another reverse proxy
- The handheld's filter stays as the console set it; the web filter is separate

Choose **Theme** above the wallets to change the saved theme. The handheld follows after you
sync the save back. Reloads and background sync checks follow the theme in the file, including
changes from another tab or the handheld. Theme changes use the same revision checks, backups,
and safe writes as wallet edits; failed writes keep the last saved appearance.

## Requirements

Node.js 24.7 or newer. Nothing else: no `npm install`, no build step.

## Setup

```sh
cd web
cp .env.example .env      # then edit SRM_PATH
npm start
```

Open <http://localhost:8788>. `.env`:

| Setting | Meaning |
|---|---|
| `SRM_PATH` | The save file (gpSP's 128 KB `.srm`, or a 32 KB `.sav`). Absolute, `~/...`, or relative to `web/`. |
| `PORT` | Port on `localhost` (default 8788, so it can run next to AuthBoy's web interface on 8787). |
| `EXTERNAL_ORIGIN` | Optional browser origin for a reverse proxy, including scheme and external port. |

For example, if a private Tailscale Serve endpoint forwards to `http://127.0.0.1:8788`, set its
browser origin in `web/.env`, then restart the server:

```dotenv
EXTERNAL_ORIGIN=https://your-server.your-tailnet.ts.net:4442
```

Use the hostname and port you actually open in the browser. The origin has no credentials,
path, query, or fragment. Local access continues to work, and the server still listens only
on `127.0.0.1`. The proxy must preserve the browser's `Host` and `Origin` headers. Forwarded
headers do not grant access. No CORS access is enabled.

AddrBoy has no login, so keep the proxy restricted to trusted users/devices (for example, with
Tailscale access controls or authentication at the proxy). Anyone with access to that endpoint
can view and change the address book. `EXTERNAL_ORIGIN` allows that origin; it does not
authenticate visitors.

A blank save (all `00` or all `FF`, as a new emulator or cartridge has) is opened as an empty
address book, as on the handheld. A save the handheld wouldn't read (damaged, or the old format 3)
is shown as such and never changed.

## New and changed addresses

The web page runs on a computer, which is where address-swapping malware lives. So:

- An address added or replaced here gets today's date (the computer's) as its stored date and
  **no checked date**. Exchange wallets then show the recheck reminder on the handheld until you
  confirm the address there (SELECT on Choose QR, then A).
- There's no "mark as checked" here: that stays on the handheld.
- An address that didn't change keeps both of its dates.
- **Check every new address on the handheld's screen before you use it.**

Names are limited to what the handheld's keyboard can type (letters, digits, spaces and
`- . _ '`), so every wallet stays editable there. An existing name with other characters (from
`tools/make_save`) is kept as long as you don't change it.

## Syncing with the handheld

The save holds the whole address book, so whichever copy is newer replaces the other one: there's
no merging.

- **Close the game on the handheld before copying a file to it.** RetroArch keeps the save in
  memory and writes it on exit (and every few seconds with SaveRAM autosave), which would replace
  the copied file.
- After changing wallets on the handheld, close the game before copying the file back, so the
  changes are in it.
- Don't edit on both sides between two syncs; the second copy wins.
- Save states contain the save memory: loading one (or RetroArch's auto-load state) brings back
  the wallets as they were then. Leave auto-load state off.

The page checks the file every 10 seconds and when you come back to the tab, so a synced file
shows up by itself. The server refuses to save over a file that changed since it last read it,
and a change made from an older view of the wallets (another tab, a sync) is refused with a
"select the wallet again" message rather than applied to the wrong wallet.

## What happens to the file

- Only the first 32 KB (AddrBoy's save memory) change. The rest of gpSP's 128 KB file is kept byte
  for byte, so the size never changes.
- Changes are written the way the handheld writes them: a changed wallet goes to a free record
  slot, then a new directory replaces the older of the two. The previous state stays readable
  until that last write.
- The file is written to a temporary file first, which then replaces the save. The previous
  version is kept next to it as `.srm.bak`.

## Security

- The server listens on `127.0.0.1` only and allows local hosts plus the explicitly configured
  external origin (DNS rebinding protection). Changes must be JSON POSTs from an allowed origin
  whose host matches the request's `Host`. It sends a strict Content-Security-Policy; nothing,
  including the console font, is loaded from other sites.
- The save holds public receiving addresses, so there's no password. What matters is that nobody
  else can change them, which is why the handheld stays the place to check them.

## How it works

The server re-implements the console's save code (`src/storage.cpp`), address checks
(`src/validation.cpp`), explorer links (`src/explorers.cpp`) and dates (`src/dates.cpp`). Node
runs the TypeScript directly (type stripping); the browser scripts are served the same way.

| Path | Contents |
|---|---|
| `public/addresses.ts` | Networks, address checks (with SHA-256 and Keccak-256), explorer links, dates. Used by the server and the page. |
| `server/save_format.ts` | The save format: directories, records, CRC32, loading, copy-on-write writes, display order |
| `server/store.ts` | The save file, changes, the date rules, safe writes |
| `server/app.ts`, `server/main.ts` | HTTP routes and request checks; start-up |
| `public/` | The page; `qr.ts` is AuthBoy web's port of the console's QR Code generator |
| `public/fonts/` | Locally served console font, attribution and optional regeneration instructions |

## Tests

```sh
npm test
```

The address checks use the same vectors as the console's host tests (`tests/core_test.cpp`: EIP-55
with every single-letter case change, BIP-173, BIP-350, Base58Check, SOL/SUI/APT). The save
format is checked at the console's struct offsets, with 64 wallets, generation wrap, format 3 and
damaged saves, and a write cut short at every byte of an edit, delete, move and preference change.

With `tools/make_save` built (`make -C tools`), a test also reads the save it writes from
`tools/wallets.example.json` with the ROM's own `storage.cpp`, and checks every wallet. Without it,
that test is skipped.

Tests also cover all four persisted theme IDs, preserved wallet records and file padding,
invalid and stale theme changes, external origin validation, Host/Origin mismatches, and delayed
theme responses and status polls. Browser behavior tests run the actual page script with a
small DOM stand-in and controlled network responses.

For the optional real-browser review, install tools and a browser outside the app:

```sh
npm install --prefix /tmp/addrboy-review-tools --no-save playwright @axe-core/playwright jsqr
PLAYWRIGHT_BROWSERS_PATH=/tmp/addrboy-review-browsers node /tmp/addrboy-review-tools/node_modules/playwright/cli.js install chromium --only-shell
ADDRBOY_REVIEW_TOOLS=/tmp/addrboy-review-tools PLAYWRIGHT_BROWSERS_PATH=/tmp/addrboy-review-browsers node tools/review-themes.mjs
```

The review creates a temporary save and screenshots. It checks each theme at desktop, 375 px
and 320 px widths, dialogs, keyboard focus, accessibility, exact copied addresses, decoded QR
contents, reloads and synced theme changes. It never opens the save configured in `web/.env`.
