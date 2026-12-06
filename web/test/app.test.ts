// The HTTP server: request checks (host, origin, JSON), the page, and the API.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { createApp, normalizeExternalOrigin } from "../server/app.ts";
import { SaveStore } from "../server/store.ts";
import { makeSave, wallet } from "./helpers.ts";

const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public");
let dir = "";
let file = "";
let server: http.Server;
let port = 0;

async function freePort(): Promise<number>
{
    return new Promise((resolve) =>
    {
        const probe = net.createServer().listen(0, "127.0.0.1", () =>
        {
            const { port: free } = probe.address() as net.AddressInfo;
            probe.close(() => resolve(free));
        });
    });
}

interface Reply
{
    status: number;
    headers: http.IncomingHttpHeaders;
    body: string;
    json: Record<string, any>;
}

function request(method: string, route: string, options: { body?: unknown; headers?: Record<string, string>; port?: number } = {}): Promise<Reply>
{
    return new Promise((resolve, reject) =>
    {
        const body = options.body === undefined ? undefined : JSON.stringify(options.body);
        const targetPort = options.port ?? port;
        const req = http.request({
            host: "127.0.0.1",
            port: targetPort,
            method,
            path: route,
            headers: {
                Host: `localhost:${targetPort}`,
                ...(body ? { "Content-Type": "application/json", Origin: `http://localhost:${targetPort}` } : {}),
                ...options.headers,
            },
        }, (res) =>
        {
            let text = "";
            res.setEncoding("utf8");
            res.on("data", (chunk) => text += chunk);
            res.on("end", () =>
            {
                let json = {};

                try
                {
                    json = JSON.parse(text);
                }
                catch
                {
                    // not JSON
                }

                resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text, json });
            });
        });

        req.on("error", reject);
        req.end(body);
    });
}

before(async () =>
{
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "addrboy-web-app-"));
    file = path.join(dir, "AddrBoy.srm");
    await fs.writeFile(file, Buffer.concat([makeSave([wallet("Main wallet"), wallet("Alice", 3)]), Buffer.alloc(96 * 1024, 0xFF)]));

    port = await freePort();
    const store = new SaveStore(file);
    await store.refresh();
    server = createApp(store, { port, publicDir });
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
});

after(async () =>
{
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
});

test("serves the page with security headers; TypeScript is served as JavaScript", async () =>
{
    const page = await request("GET", "/");
    assert.equal(page.status, 200);
    assert.match(String(page.headers["content-security-policy"] ?? ""), /script-src 'self'/);
    assert.equal(page.headers["x-content-type-options"], "nosniff");
    assert.match(page.body, /<title>AddrBoy<\/title>/);

    for(const route of ["/app.js", "/addresses.js", "/qr.js"])
    {
        const script = await request("GET", route);
        assert.equal(script.status, 200, route);
        assert.match(script.headers["content-type"] ?? "", /javascript/);
        assert.doesNotMatch(script.body, /^\s*(interface|type) \w+/m, route);
    }

    assert.match((await request("GET", "/app.js")).body, /from "\.\/addresses\.js"/);
    assert.equal((await request("GET", "/favicon.svg")).status, 200);
    for(const theme of ["net-link", "pocket-lcd", "phosphor"])
    {
        const icon = await request("GET", `/favicon-${theme}.svg`);
        assert.equal(icon.status, 200);
        assert.match(icon.body, /Book Boy/);
    }
    assert.equal((await request("GET", "/fonts/addrboy-fixed.otf")).headers["content-type"], "font/otf");
    assert.equal((await request("GET", "/server/store.ts")).status, 404);
    assert.equal((await request("GET", "/../.env")).status, 404);
});

test("other host names are refused (DNS rebinding)", async () =>
{
    const reply = await request("GET", "/api/status", { headers: { Host: `evil.example:${port}` } });
    assert.equal(reply.status, 421);
    assert.equal(reply.json.book, undefined);
});

test("status lists the wallets in display order", async () =>
{
    const reply = await request("GET", "/api/status");
    assert.equal(reply.status, 200);
    assert.equal(reply.json.state, "ready");
    assert.equal(reply.json.file, "AddrBoy.srm");
    assert.equal(reply.json.size, 128 * 1024);
    assert.deepEqual(reply.json.book.wallets.map((item: any) => item.name), ["Alice", "Main wallet"]);
    assert.equal(reply.json.book.wallets[1].addresses[0].kind, "N. SegWit");
    assert.equal(reply.headers["cache-control"], "no-store");
});

test("changes need a same-origin JSON POST", async () =>
{
    const { revision } = (await request("GET", "/api/status")).json.book;
    const body = { revision, index: 0 };

    assert.equal((await request("GET", "/api/wallets/delete")).status, 405);
    assert.equal((await request("POST", "/api/wallets/delete", { body, headers: { Origin: "http://evil.example" } })).status, 403);
    assert.equal((await request("POST", "/api/wallets/delete", { body, headers: { Origin: "" } })).status, 403);
    assert.equal((await request("POST", "/api/wallets/delete", { body, headers: { "Content-Type": "text/plain" } })).status, 415);
    assert.equal((await request("POST", "/api/wallets/delete", { body: [1] })).status, 400);
    assert.equal((await request("POST", "/api/wallets/nothing", { body })).status, 404);
    assert.equal((await request("POST", "/api/wallets/delete", { body: { revision, index: 0, filler: "x".repeat(20000) } })).status, 413);

    // Nothing was deleted.
    assert.equal((await request("GET", "/api/status")).json.book.count, 2);
});

test("add, edit, move, sort and delete through the API", async () =>
{
    let book = (await request("GET", "/api/status")).json.book;

    const added = await request("POST", "/api/wallets/add", {
        body: { revision: book.revision, name: "Daily", type: 1, addresses: ["", "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359", "", "", ""] },
    });
    assert.equal(added.status, 200);
    assert.equal(added.json.added, 2);
    book = added.json.book;
    assert.deepEqual(book.wallets.map((item: any) => item.name), ["Alice", "Daily", "Main wallet"]);
    assert.equal(book.wallets[1].addresses[1].checked, null);

    const refused = await request("POST", "/api/wallets/edit", {
        body: { revision: book.revision, index: 2, name: "Daily", type: 1, addresses: ["", "0xfb6916095ca1df60bB79Ce92cE3Ea74c37c5d359", "", "", ""] },
    });
    assert.equal(refused.status, 400);
    assert.match(refused.json.message, /^EVM: EIP-55 checksum mismatch$/);

    const stale = await request("POST", "/api/wallets/delete", { body: { revision: "0000", index: 0 } });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.error, "stale");

    book = (await request("POST", "/api/settings/sort", { body: { revision: book.revision, sort: "custom" } })).json.book;
    assert.deepEqual(book.wallets.map((item: any) => item.name), ["Main wallet", "Alice", "Daily"]);

    book = (await request("POST", "/api/wallets/move", { body: { revision: book.revision, index: 2, direction: -1 } })).json.book;
    assert.deepEqual(book.wallets.map((item: any) => item.name), ["Main wallet", "Daily", "Alice"]);

    book = (await request("POST", "/api/wallets/delete", { body: { revision: book.revision, index: 0 } })).json.book;
    assert.deepEqual(book.wallets.map((item: any) => item.name), ["Daily", "Alice"]);
    assert.equal((await fs.stat(file)).size, 128 * 1024);
});

test("theme changes use the revision checks and return the saved theme", async () =>
{
    let book = (await request("GET", "/api/status")).json.book;
    const invalid = await request("POST", "/api/settings/theme", { body: { revision: book.revision, theme: 1 } });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.error, "bad_theme");

    for(const theme of ["Net Link", "Pocket LCD", "Phosphor", "Field Guide"])
    {
        const previous = book;
        const reply = await request("POST", "/api/settings/theme", { body: { revision: book.revision, theme } });
        assert.equal(reply.status, 200);
        book = reply.json.book;
        assert.equal(book.theme, theme);
        assert.deepEqual(book.wallets, previous.wallets);
        assert.equal(book.sort, previous.sort);
        assert.equal((await request("POST", "/api/settings/theme", {
            body: { revision: previous.revision, theme: "Phosphor" },
        })).status, 409);
    }
});

test("external origins are optional and must contain only an HTTP(S) origin", () =>
{
    for(const [value, expected] of [
        ["https://SERVER.example:4442/", "https://server.example:4442"],
        ["https://server.example:443", "https://server.example"],
        ["http://server.example:80/", "http://server.example"],
        ["http://[::1]:4442", "http://[::1]:4442"],
    ])
    {
        assert.equal(normalizeExternalOrigin(value), expected);
    }

    for(const value of ["", "example.com", "ftp://example.com", "https://user:pass@example.com",
        "https://example.com/path", "https://example.com/?q=1", "https://example.com/#hash", "null"])
    {
        assert.throws(() => normalizeExternalOrigin(value), /EXTERNAL_ORIGIN/);
        assert.throws(() => createApp(new SaveStore(file), { port, publicDir, externalOrigin: value }), /EXTERNAL_ORIGIN/);
    }
});

test("external access is refused unless explicitly configured; forwarded headers grant no access", async () =>
{
    const headers = { Host: "addrboy.example:4442", "X-Forwarded-Host": `localhost:${port}`, "X-Forwarded-Proto": "http" };
    assert.equal((await request("GET", "/", { headers })).status, 421);
    const book = (await request("GET", "/api/status")).json.book;
    assert.equal((await request("POST", "/api/settings/theme", {
        body: { revision: book.revision, theme: "Phosphor" },
        headers: { Origin: "https://addrboy.example:4442" },
    })).status, 403);
});

test("configured reverse proxy supports reads and same-origin writes while rejecting cross-host requests", async () =>
{
    const store = new SaveStore(file);
    await store.refresh();
    const externalOrigin = "https://addrboy.example:4442";
    const externalHost = "addrboy.example:4442";
    const proxyPort = await freePort();
    const proxy = createApp(store, { port: proxyPort, publicDir, externalOrigin: externalOrigin + "/" });
    await new Promise<void>((resolve) => proxy.listen(proxyPort, "127.0.0.1", resolve));

    try
    {
        assert.equal((await request("GET", "/", { port: proxyPort, headers: { Host: externalHost } })).status, 200);
        const status = await request("GET", "/api/status", { port: proxyPort, headers: { Host: externalHost } });
        const body = { revision: status.json.book.revision, theme: "Net Link" };

        for(const [Host, Origin] of [
            [externalHost, "https://evil.example"],
            [externalHost, "http://addrboy.example:4442"],
            [externalHost, "https://addrboy.example:4443"],
            [externalHost, "null"],
            [externalHost, ""],
            [externalHost, `http://localhost:${proxyPort}`],
            [`localhost:${proxyPort}`, externalOrigin],
            [`localhost:${proxyPort}`, `http://127.0.0.1:${proxyPort}`],
        ])
        {
            const refused = await request("POST", "/api/settings/theme", {
                port: proxyPort, body,
                headers: { Host, Origin, "X-Forwarded-Host": externalHost, "X-Forwarded-Proto": "https" },
            });
            assert.equal(refused.status, 403, `${Host} / ${Origin}`);
        }

        const wrongHost = await request("GET", "/api/status", { port: proxyPort, headers: { Host: "evil.example" } });
        assert.equal(wrongHost.status, 421);
        assert.match(wrongHost.json.message, /https:\/\/addrboy.example:4442/);

        const saved = await request("POST", "/api/settings/theme", {
            port: proxyPort, body, headers: { Host: externalHost, Origin: externalOrigin },
        });
        assert.equal(saved.status, 200);
        assert.equal(saved.json.book.theme, "Net Link");
        assert.equal(saved.headers["access-control-allow-origin"], undefined);
        assert.equal((await request("POST", "/api/settings/theme", {
            port: proxyPort, body: { revision: saved.json.book.revision, theme: "Field Guide" },
        })).status, 200, "local access still works");
    }
    finally
    {
        await new Promise((resolve) => proxy.close(resolve));
    }
});
