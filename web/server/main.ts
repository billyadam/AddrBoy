// AddrBoy web: a local server for the handheld's save file.
//   npm start   (reads web/.env: SRM_PATH, PORT, EXTERNAL_ORIGIN)
//
// Listens on 127.0.0.1 only. The save file's path comes from SRM_PATH, so it opens the same file
// every time; nothing is chosen in the browser.

import { existsSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { createApp, normalizeExternalOrigin } from "./app.ts";
import { SaveStore, fileWritable } from "./store.ts";

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envFile = path.join(webDir, ".env");

if(existsSync(envFile))
{
    process.loadEnvFile(envFile);
}

function fail(message: string): never
{
    console.error(message);
    process.exit(1);
}

const srmPath = process.env.SRM_PATH?.trim();

if(! srmPath)
{
    fail(`SRM_PATH isn't set. Copy web/.env.example to web/.env and set the path of your .srm or .sav file.`);
}

const port = Number(process.env.PORT ?? 8788);

if(! Number.isInteger(port) || port < 1 || port > 65535)
{
    fail(`PORT must be a number from 1 to 65535 (got "${process.env.PORT}").`);
}

let externalOrigin = process.env.EXTERNAL_ORIGIN?.trim() || undefined;

if(externalOrigin)
{
    try
    {
        externalOrigin = normalizeExternalOrigin(externalOrigin);
    }
    catch(error)
    {
        fail((error as Error).message);
    }
}

const filePath = path.resolve(webDir, srmPath.replace(/^~(?=$|\/)/, process.env.HOME ?? "~"));
const store = new SaveStore(filePath);
await store.refresh();

const server = createApp(store, { port, publicDir: path.join(webDir, "public"), externalOrigin });

server.on("error", (error: NodeJS.ErrnoException) =>
{
    fail(error.code === "EADDRINUSE"
        ? `Port ${port} is in use (is AddrBoy web already running?). Set another PORT in web/.env.`
        : `Can't start the server: ${error.message}`);
});

server.listen(port, "127.0.0.1", async () =>
{
    console.log(`AddrBoy web: http://localhost:${port}`);

    if(externalOrigin)
    {
        console.log(`External:    ${externalOrigin}`);
    }

    console.log(`Save file:   ${filePath}`);
    console.log(`Status:      ${store.state}${store.fileSize ? ` (${store.fileSize / 1024} KB)` : ""}`);

    if(store.state !== "missing" && ! await fileWritable(filePath))
    {
        console.log("Warning:     the file or its folder isn't writable; changes will fail.");
    }
});

for(const signal of ["SIGINT", "SIGTERM"] as const)
{
    process.on(signal, () =>
    {
        server.close();
        process.exit(0);
    });
}
