// Exercise the actual page script with deterministic fetches and a small DOM stand-in.
// Real browser layout, accessibility and QR decoding are checked by tools/review-themes.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { setImmediate } from "node:timers/promises";
import * as vm from "node:vm";
import * as addresses from "../public/addresses.ts";

type Listener = (event: { preventDefault(): void }) => unknown;
interface Request { route: string; body?: Record<string, unknown> }
interface Reply { status?: number; body: unknown }

const source = stripTypeScriptTypes(readFileSync(new URL("../public/app.ts", import.meta.url), "utf8")
    .replace(/^import .*;$/gm, ""));

async function browser()
{
    const elements = new Map<string, TestElement>();
    const requests: Request[] = [];
    const intervals: Array<() => void> = [];
    let respond = async (_request: Request): Promise<Reply> => ({ body: status() });

    class TestElement
    {
        hidden = false;
        open = false;
        disabled = false;
        textContent = "";
        value = "";
        src = "";
        dataset: Record<string, string> = {};
        attributes = new Map<string, string>();
        classList = { add() {}, remove() {}, toggle() {} };
        children: TestElement[] = [];
        listeners = new Map<string, Listener[]>();
        selectors = new Map<string, TestElement>();
        content = { firstElementChild: { cloneNode: () => new TestElement() } };

        addEventListener(type: string, listener: Listener): void
        {
            this.listeners.set(type, [...this.listeners.get(type) ?? [], listener]);
        }

        setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
        getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
        async emit(type: string): Promise<void>
        {
            for(const listener of this.listeners.get(type) ?? []) await listener({ preventDefault() {} });
        }
        showModal(): void { this.open = true; }
        close(): void { this.open = false; }
        focus(): void {}
        select(): void {}
        append(...children: Array<TestElement | string>): void
        {
            this.children.push(...children.map((child) => typeof child === "string"
                ? Object.assign(new TestElement(), { textContent: child }) : child));
        }
        replaceChildren(...children: TestElement[]): void { this.children = children; }
        querySelector(selector: string): TestElement
        {
            if(! this.selectors.has(selector)) this.selectors.set(selector, new TestElement());
            return this.selectors.get(selector)!;
        }
    }

    function get(id: string): TestElement
    {
        if(! elements.has(id)) elements.set(id, new TestElement());
        return elements.get(id)!;
    }

    const document = {
        documentElement: new TestElement(),
        getElementById: get,
        addEventListener() {},
        createElement: () => new TestElement(),
    };
    const context = vm.createContext({
        document, addresses, encodeBinary: () => null,
        setInterval: (run: () => void) => intervals.push(run),
        setTimeout() {},
        fetch: async (route: string, options?: { body?: string }) =>
        {
            const request = { route, body: options?.body ? JSON.parse(options.body) : undefined };
            requests.push(request);
            const reply = await respond(request);
            const status = reply.status ?? 200;
            return { ok: status >= 200 && status < 300, status, json: async () => reply.body };
        },
    });
    vm.runInContext(source, context);
    await setImmediate();
    requests.length = 0;
    const app = vm.runInContext("({ applyStatus, refreshStatus, ui, screens })", context) as {
        applyStatus(status: unknown): void;
        refreshStatus(): Promise<void>;
        ui: Record<string, TestElement>;
        screens: Record<string, TestElement>;
    };

    function status(revision = "original", theme: unknown = "Field Guide")
    {
        return {
            state: "ready", file: "AddrBoy.srm", size: 131072,
            book: {
                revision, today: "2026-12-06", sort: "custom", theme, count: 1, max: 64,
                wallets: [{ index: 0, name: "Main wallet", type: 0, addresses: Array(5).fill(null), recheck: false }],
            },
        };
    }

    return {
        ...app, requests, status, root: document.documentElement,
        respondWith: (handler: typeof respond) => { respond = handler; },
        async poll() { intervals[0](); await setImmediate(); },
    };
}

for(const [theme, id] of [["Field Guide", "field-guide"], ["Net Link", "net-link"],
    ["Pocket LCD", "pocket-lcd"], ["Phosphor", "phosphor"]])
{
    test(`${theme} follows the save, including updates from a synced file`, async () =>
    {
        const page = await browser();
        page.respondWith(async () => ({ body: page.status("synced", theme) }));
        await page.poll();
        assert.equal(page.root.dataset.theme, id);
        assert.equal(page.ui.themeSelect.value, theme);
        assert.equal(page.ui.themeName.textContent, theme);
        const icon = id === "field-guide" ? "/favicon.svg" : `/favicon-${id}.svg`;
        assert.equal(page.ui.favicon.getAttribute("href"), icon);
        assert.equal(page.ui.headerLogo.src, icon);
        page.applyStatus(page.status("changed-back"));
        assert.equal(page.root.dataset.theme, "field-guide");
    });
}

test("missing or unknown themes and unusable files safely use Field Guide", async () =>
{
    const page = await browser();
    for(const theme of ["Future Theme", "__proto__", "Classic Original", null, undefined])
    {
        page.applyStatus(page.status("unknown", theme));
        assert.equal(page.root.dataset.theme, "field-guide");
        assert.equal(page.ui.themeSelect.value, "Field Guide");
    }
    page.applyStatus({ state: "missing", file: "AddrBoy.srm", size: null });
    assert.equal(page.root.dataset.theme, "field-guide");
    assert.equal(page.screens.book.hidden, true);
});

test("theme saves use the current revision, wait for success and prevent duplicate requests", async () =>
{
    const page = await browser();
    let finish!: (reply: Reply) => void;
    page.respondWith(() => new Promise((resolve) => { finish = resolve; }));
    page.ui.themeSelect.value = "Phosphor";
    const saving = page.ui.themeSelect.emit("change");
    assert.equal(page.ui.themeSelect.disabled, true);
    assert.equal(page.root.dataset.theme, "field-guide");
    await page.ui.themeSelect.emit("change");
    assert.deepEqual(page.requests, [{ route: "/api/settings/theme", body: { theme: "Phosphor", revision: "original" } }]);
    finish({ body: page.status("saved", "Phosphor") });
    await saving;
    assert.equal(page.root.dataset.theme, "phosphor");
    assert.equal(page.ui.themeSelect.disabled, false);
});

test("a failed write restores the saved selection and reports the error", async () =>
{
    const page = await browser();
    page.respondWith(async () => ({ status: 500, body: { message: "Couldn't write the save", error: "write_failed" } }));
    page.ui.themeSelect.value = "Net Link";
    await page.ui.themeSelect.emit("change");
    assert.equal(page.ui.themeSelect.disabled, false);
    assert.equal(page.ui.themeSelect.value, "Field Guide");
    assert.equal(page.root.dataset.theme, "field-guide");
    assert.equal(page.ui.footerStatus.textContent, "Couldn't write the save");
});

for(const transition of ["sync", "missing"])
{
    test(`a delayed theme save cannot replace the page after ${transition}`, async () =>
    {
        const page = await browser();
        let finish!: (reply: Reply) => void;
        page.respondWith(() => new Promise((resolve) => { finish = resolve; }));
        page.ui.themeSelect.value = "Phosphor";
        const saving = page.ui.themeSelect.emit("change");
        page.applyStatus(transition === "sync" ? page.status("synced", "Pocket LCD")
            : { state: "missing", file: "AddrBoy.srm", size: null });
        finish({ body: page.status("saved", "Phosphor") });
        await saving;
        assert.equal(page.root.dataset.theme, transition === "sync" ? "pocket-lcd" : "field-guide");
        assert.equal(page.screens.book.hidden, transition === "missing");
        assert.equal(page.ui.themeSelect.disabled, false);
    });
}

test("a stale theme save refreshes the page with the actual saved theme", async () =>
{
    const page = await browser();
    page.respondWith(async (request) => request.route === "/api/settings/theme"
        ? { status: 409, body: { error: "stale", message: "Wallets changed" } }
        : { body: page.status("synced", "Net Link") });
    page.ui.themeSelect.value = "Phosphor";
    await page.ui.themeSelect.emit("change");
    await setImmediate();
    assert.equal(page.requests[1].route, "/api/status");
    assert.equal(page.root.dataset.theme, "net-link");
    assert.equal(page.ui.themeSelect.value, "Net Link");
});

test("an older status poll cannot roll back a successful theme save", async () =>
{
    const page = await browser();
    let finish!: (reply: Reply) => void;
    page.respondWith((request) => request.route === "/api/status"
        ? new Promise((resolve) => { finish = resolve; })
        : Promise.resolve({ body: page.status("saved", "Phosphor") }));
    const polling = page.refreshStatus();
    page.ui.themeSelect.value = "Phosphor";
    await page.ui.themeSelect.emit("change");
    finish({ body: page.status() });
    await polling;
    assert.equal(page.root.dataset.theme, "phosphor");
    assert.equal(page.ui.themeSelect.value, "Phosphor");
});
