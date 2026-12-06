// Routes and request checks. Kept apart from main.ts so tests can start it on any port.
//
// Protections for a server on localhost (as AuthBoy's web interface):
//   - Host must be localhost / 127.0.0.1 with our port (blocks DNS rebinding).
//   - Requests that change something must be same-origin JSON POSTs (Origin checked).
//   - A strict Content-Security-Policy; nothing is loaded from other sites.
// The save holds public addresses only, so there's no password; what matters is that no other
// site can read or change them.

import * as http from "node:http";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { stripTypeScriptTypes } from "node:module";

import { SaveStore, StoreError } from "./store.ts";

const maxBodyBytes = 16 * 1024;

const securityHeaders: Record<string, string> = {
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
                               "connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
};

const staticFiles: Record<string, { file: string; type: string }> = {
    "/": { file: "index.html", type: "text/html; charset=utf-8" },
    "/app.js": { file: "app.ts", type: "text/javascript; charset=utf-8" },
    "/addresses.js": { file: "addresses.ts", type: "text/javascript; charset=utf-8" },
    "/qr.js": { file: "qr.ts", type: "text/javascript; charset=utf-8" },
    "/style.css": { file: "style.css", type: "text/css; charset=utf-8" },
    "/favicon.svg": { file: "favicon.svg", type: "image/svg+xml" },
};

export interface AppOptions
{
    port: number;
    publicDir: string;
}

function send(response: http.ServerResponse, status: number, body: unknown): void
{
    response.writeHead(status, {
        ...securityHeaders,
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
    });
    response.end(JSON.stringify(body));
}

async function readJson(request: http.IncomingMessage): Promise<Record<string, unknown>>
{
    if(! (request.headers["content-type"] ?? "").startsWith("application/json"))
    {
        throw new StoreError(415, "bad_request", "Expected JSON.");
    }

    const chunks: Buffer[] = [];
    let size = 0;

    for await (const chunk of request)
    {
        size += chunk.length;

        if(size > maxBodyBytes)
        {
            throw new StoreError(413, "bad_request", "Request too large.");
        }

        chunks.push(chunk);
    }

    try
    {
        const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));

        if(typeof value !== "object" || value === null || Array.isArray(value))
        {
            throw new Error();
        }

        return value;
    }
    catch
    {
        throw new StoreError(400, "bad_request", "Invalid JSON.");
    }
}

export function createApp(store: SaveStore, options: AppOptions): http.Server
{
    const allowedHosts = new Set([`localhost:${options.port}`, `127.0.0.1:${options.port}`]);
    const allowedOrigins = new Set([...allowedHosts].map((host) => `http://${host}`));
    const compiled = new Map<string, string>();

    async function serveStatic(response: http.ServerResponse, route: { file: string; type: string }): Promise<void>
    {
        let body = compiled.get(route.file);

        if(body === undefined)
        {
            const source = await fs.readFile(path.join(options.publicDir, route.file), "utf8");
            body = route.file.endsWith(".ts") ? stripTypeScriptTypes(source, { mode: "strip" }) : source;
            compiled.set(route.file, body);
        }

        response.writeHead(200, { ...securityHeaders, "Content-Type": route.type, "Cache-Control": "no-cache" });
        response.end(body);
    }

    // The status, plus the wallets when the save can be used.
    function status(): Record<string, unknown>
    {
        return {
            state: store.state,
            file: store.fileName,
            size: store.fileSize,
            ...(store.state === "ready" ? { book: store.view() } : {}),
        };
    }

    async function api(request: http.IncomingMessage, response: http.ServerResponse, route: string): Promise<void>
    {
        if(route === "/api/status" && request.method === "GET")
        {
            await store.refresh();
            send(response, 200, status());
            return;
        }

        if(request.method !== "POST")
        {
            throw new StoreError(405, "bad_request", "Method not allowed.");
        }

        const origin = request.headers.origin;

        if(! origin || ! allowedOrigins.has(origin))
        {
            throw new StoreError(403, "bad_origin", "Cross-site request refused.");
        }

        const body = await readJson(request);
        const revision = typeof body.revision === "string" ? body.revision : "";
        const wallet = { name: body.name, type: body.type, addresses: body.addresses };
        let extra: Record<string, unknown> = {};

        switch(route)
        {

        case "/api/wallets/add":
            extra = { added: await store.add(revision, wallet) };
            break;

        case "/api/wallets/edit":
            await store.edit(revision, body.index, wallet);
            break;

        case "/api/wallets/delete":
            await store.remove(revision, body.index);
            break;

        case "/api/wallets/move":
            await store.move(revision, body.index, body.direction);
            break;

        case "/api/settings/sort":
            await store.setSort(revision, body.sort);
            break;

        default:
            throw new StoreError(404, "not_found", "Not found.");
        }

        send(response, 200, { ...status(), ...extra });
    }

    return http.createServer(async (request, response) =>
    {
        try
        {
            if(! allowedHosts.has(request.headers.host ?? ""))
            {
                throw new StoreError(421, "bad_host", "Open this page at http://localhost:" + options.port);
            }

            const route = new URL(request.url ?? "/", "http://localhost").pathname;

            if(route.startsWith("/api/"))
            {
                await api(request, response, route);
                return;
            }

            const file = staticFiles[route];

            if(! file || (request.method !== "GET" && request.method !== "HEAD"))
            {
                throw new StoreError(404, "not_found", "Not found.");
            }

            await serveStatic(response, file);
        }
        catch(error)
        {
            if(response.headersSent)
            {
                response.destroy();
                return;
            }

            if(error instanceof StoreError)
            {
                send(response, error.status, { error: error.code, message: error.message });
                return;
            }

            console.error(error);
            send(response, 500, { error: "server_error", message: "Something went wrong; see the server log." });
        }
    });
}
