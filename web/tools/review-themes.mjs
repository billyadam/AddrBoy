// Optional real-browser review. Dependencies and browser binaries live outside the app.
// See ../README.md. Fixtures, screenshots and results only use the review directory.

import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { createApp } from "../server/app.ts";
import { SaveStore } from "../server/store.ts";
import { loadSave } from "../server/save_format.ts";
import { makeSave, wallet } from "../test/helpers.ts";

const require = createRequire(process.env.ADDRBOY_REVIEW_TOOLS
    ? path.resolve(process.env.ADDRBOY_REVIEW_TOOLS, "package.json") : import.meta.url);
const { chromium } = require("playwright");
const { default: AxeBuilder } = require("@axe-core/playwright");
const jsQR = require("jsqr");

const root = process.argv[2] ? path.resolve(process.argv[2]) : await fs.mkdtemp(path.join(os.tmpdir(), "addrboy-theme-review-"));
await fs.mkdir(path.join(root, "shots"), { recursive: true });
const file = path.join(root, "visual-test.srm");
const wallets = ["Main cold storage", "Daily hot wallet", "Exchange deposit", "External partner", "Long wallet name 20"]
    .map((name, index) => wallet(name, index % 4));
const padding = Buffer.alloc(96 * 1024, 0xA5);
await fs.writeFile(file, Buffer.concat([makeSave(wallets, undefined, { filter: 0, theme: 0, sort: 2 }), padding]));
const store = new SaveStore(file);
await store.refresh();
const port = await new Promise((resolve, reject) =>
{
    const probe = net.createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () =>
    {
        const { port } = probe.address();
        probe.close(() => resolve(port));
    });
});
const server = createApp(store, { port, publicDir: fileURLToPath(new URL("../public/", import.meta.url)) });
await new Promise((resolve, reject) =>
{
    server.on("error", reject);
    server.listen(port, "127.0.0.1", resolve);
});

let browser;
const errors = [];
const results = [];
const themes = [["Field Guide", "field-guide"], ["Net Link", "net-link"], ["Pocket LCD", "pocket-lcd"], ["Phosphor", "phosphor"]];

async function checkOverflow(page)
{
    const issues = await page.evaluate(() =>
    {
        const issues = [];
        if(document.documentElement.scrollWidth > innerWidth) issues.push("page horizontal overflow");
        for(const element of document.querySelectorAll("button, select, input, .address-text, .qr svg"))
        {
            const box = element.getBoundingClientRect();
            if(!box.width || !box.height) continue;
            if(box.right > innerWidth + 1 || box.left < -1) issues.push(element.id || element.className);
        }
        return issues;
    });
    assert.deepEqual(issues, [], "content fits at this viewport");
}

async function accessibility(page, screen)
{
    const report = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    return report.violations.map((item) => ({ id: item.id, impact: item.impact, screen,
        nodes: item.nodes.map((node) => ({ target: node.target, summary: node.failureSummary })) }));
}

try
{
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1080, height: 850 }, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://localhost:${port}`);
    await page.locator("#wallet-list .row").first().waitFor();

    for(const [index, [theme, id]] of themes.entries())
    {
        const violations = [];
        await page.setViewportSize({ width: 1080, height: 850 });
        await page.locator("#theme-select").selectOption({ label: theme });
        await page.waitForFunction((id) => document.documentElement.dataset.theme === id &&
            !document.querySelector("#theme-select").disabled, id);
        await page.evaluate(() => document.fonts.ready);
        assert.equal((await loadSave(await fs.readFile(file))).book.theme, index);
        assert.ok((await fs.readFile(file)).subarray(32768).equals(padding));
        await page.locator(".row-select").first().click();

        for(const [width, height] of [[1080, 850], [375, 812], [320, 740]])
        {
            await page.setViewportSize({ width, height });
            await checkOverflow(page);
            violations.push(...await accessibility(page, `book-${width}`));
            await page.screenshot({ path: path.join(root, "shots", `${id}-${width}.png`), fullPage: true });
        }

        // Keyboard focus uses the theme's selection treatment.
        await page.locator("#theme-select").focus();
        assert.equal(await page.locator("#theme-select").evaluate((element) =>
            getComputedStyle(element).outlineStyle !== "none"), true);

        // The receiving address is exact, even though it is visually grouped.
        const clipboard = [];
        await page.exposeFunction(`captureCopy${index}`, (text) => clipboard.push(text));
        await page.evaluate((index) => Object.defineProperty(navigator, "clipboard", {
            configurable: true, value: { writeText: (text) => window[`captureCopy${index}`](text) },
        }), index);
        await page.locator(".address .copy").first().click();
        assert.deepEqual(clipboard, [wallets[0].addresses[0]]);

        await page.locator(".address .qr-button").first().click();
        await checkOverflow(page);
        violations.push(...await accessibility(page, "qr"));
        const pixels = await page.locator("#qr-code svg").evaluate(async (svg) =>
        {
            const source = new XMLSerializer().serializeToString(svg);
            const image = new Image();
            // data: images are allowed by the app's CSP; blob: images are not.
            image.src = `data:image/svg+xml,${encodeURIComponent(source)}`;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 600;
            const context = canvas.getContext("2d");
            context.drawImage(image, 0, 0, 600, 600);
            return Array.from(context.getImageData(0, 0, 600, 600).data);
        });
        assert.equal(jsQR(new Uint8ClampedArray(pixels), 600, 600)?.data, wallets[0].addresses[0]);
        await page.screenshot({ path: path.join(root, "shots", `${id}-qr.png`), fullPage: true });
        await page.getByRole("button", { name: "Done", exact: true }).click();

        await page.locator("#edit-button").click();
        await checkOverflow(page);
        violations.push(...await accessibility(page, "edit"));
        await page.screenshot({ path: path.join(root, "shots", `${id}-edit.png`), fullPage: true });
        await page.locator("#edit-cancel").click();
        await page.locator("#delete-button").click();
        violations.push(...await accessibility(page, "delete"));
        await page.locator("#delete-cancel").click();

        // Reloads and sync polls both follow the theme stored on disk.
        await page.reload();
        await page.waitForFunction((id) => document.documentElement.dataset.theme === id, id);
        const synced = themes[(index + 1) % themes.length];
        await store.refresh();
        await store.setTheme(store.revision, synced[0]);
        await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        await page.waitForFunction((id) => document.documentElement.dataset.theme === id, synced[1]);
        results.push({ theme, violations });
        console.log(`${theme}: layout, copy, QR, dialogs and sync checked; ${violations.length} accessibility violations`);
    }

    // Safe fallback when a synced file disappears.
    await fs.rename(file, `${file}.moved`);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.locator("#screen-message").waitFor({ state: "visible" });
    assert.equal(await page.locator("html").getAttribute("data-theme"), "field-guide");
    assert.deepEqual(errors, [], "no browser exceptions");
    await fs.writeFile(path.join(root, "results.json"), JSON.stringify({ results, errors }, null, 2));
    console.log(JSON.stringify({ root, results, errors }, null, 2));
    assert.equal(results.flatMap((result) => result.violations).length, 0, "no accessibility violations");
}
finally
{
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
}
