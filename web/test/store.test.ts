// The .srm file: what's written, what's kept, what's refused; and the date rules for edits.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import * as addresses from "../public/addresses.ts";
import * as format from "../server/save_format.ts";
import { SaveStore, StoreError } from "../server/store.ts";
import { blankSram, makeSave, ready, wallet } from "./helpers.ts";

let dir = "";
let file = "";
let today = new Date(2026, 11, 5);
const clock = () => today;

beforeEach(async () =>
{
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "addrboy-store-"));
    file = path.join(dir, "AddrBoy.srm");
    today = new Date(2026, 11, 5);
});

// gpSP's 128 KB .srm: the save in the first 32 KB, then other bytes that must be kept.
async function writeSrm(sram: Buffer): Promise<Buffer>
{
    const tail = Buffer.alloc(128 * 1024 - format.sramSize);
    tail.forEach((_, i) => tail[i] = (i * 7) & 0xFF);
    const bytes = Buffer.concat([sram, tail]);
    await fs.writeFile(file, bytes);
    return bytes;
}

async function open(): Promise<SaveStore>
{
    const store = new SaveStore(file, clock);
    await store.refresh();
    return store;
}

const input = (name: string, type: number, list: string[]) => ({ name, type, addresses: list });
const btc = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const evm = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";

async function rejects(promise: Promise<unknown>, code: string): Promise<void>
{
    await assert.rejects(promise, (error: unknown) => error instanceof StoreError && error.code === code);
}

test("file states: missing, invalid (too small), damaged and format 3 saves are never written", async () =>
{
    assert.equal((await open()).state, "missing");

    await fs.writeFile(file, Buffer.alloc(1000));
    assert.equal((await open()).state, "invalid");

    await writeSrm(blankSram(0x42));
    const damaged = await open();
    assert.equal(damaged.state, "damaged");
    await rejects(damaged.add(damaged.revision, input("A", 0, ["", "", "", "", ""])), "not_ready");
    assert.ok((await fs.readFile(file)).subarray(0, format.sramSize).every((byte) => byte === 0x42));

    const old = makeSave([wallet()], blankSram(0));
    for(const offset of [0, 128])
    {
        old[offset + 8] = 3;
        old.writeUInt32LE(format.crc32(old.subarray(offset, offset + 80)), offset + 80);
    }
    const bytes = await writeSrm(old);
    const incompatible = await open();
    assert.equal(incompatible.state, "incompatible");
    await rejects(incompatible.setSort(incompatible.revision, "za"), "not_ready");
    assert.ok((await fs.readFile(file)).equals(bytes));
});

test("a blank file becomes an address book; only the first 32 KB change, the previous file is kept as .bak", async () =>
{
    const before = await writeSrm(blankSram(0xFF));
    const store = await open();
    assert.equal(store.state, "ready");
    assert.equal(store.view().count, 0);

    const index = await store.add(store.revision, input("  Main wallet ", 1, [`${btc.slice(0, 4)} ${btc.slice(4)}`, evm, "", "", "0x1"]));
    assert.equal(index, 0);

    const after = await fs.readFile(file);
    assert.equal(after.length, before.length);
    assert.ok(after.subarray(format.sramSize).equals(before.subarray(format.sramSize)));
    assert.ok((await fs.readFile(`${file}.bak`)).equals(before));
    assert.deepEqual((await fs.readdir(dir)).sort(), ["AddrBoy.srm", "AddrBoy.srm.bak"]);

    const saved = ready(format.loadSave(after)).book.wallets[0];
    assert.equal(saved.name, "Main wallet");
    assert.equal(saved.type, 1);
    assert.deepEqual(saved.addresses, [btc, evm, "", "", "0x" + "0".repeat(63) + "1"]);
});

test("a 32 KB .sav works the same", async () =>
{
    await fs.writeFile(file, blankSram(0));
    const store = await open();
    await store.add(store.revision, input("A", 0, [btc, "", "", "", ""]));
    assert.equal((await fs.readFile(file)).length, format.sramSize);
});

test("new and replaced addresses are dated today and unchecked; unchanged ones keep their dates", async () =>
{
    const item = wallet("Deposit", 2);
    const stored = addresses.dayFromYmd(2026, 10, 1), checked = addresses.dayFromYmd(2026, 10, 20);
    item.stored = Array(5).fill(stored);
    item.checked = Array(5).fill(checked);
    await writeSrm(makeSave([item]));

    const store = await open();
    const todayDay = addresses.dayFromYmd(2026, 12, 5);
    const view = store.view().wallets[0];
    assert.equal(view.addresses[0]!.checked, "2026-10-20");
    assert.equal(view.addresses[0]!.checkedAge, 46);
    assert.equal(view.recheck, true);

    // BTC replaced, EVM unchanged (pasted in groups), SOL removed, SUI and APT unchanged.
    const list = [...item.addresses];
    list[0] = "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa";
    list[1] = evm.replace(/(.{4})/g, "$1 ");
    list[2] = "";
    await store.edit(store.revision, 0, input("Deposit", 2, list));

    const saved = ready(format.loadSave(await fs.readFile(file))).book.wallets[0];
    assert.deepEqual(saved.stored, [todayDay, stored, 0, stored, stored]);
    assert.deepEqual(saved.checked, [0, checked, 0, checked, checked]);
    assert.equal(saved.addresses[2], "");
});

test("the recheck reminder: exchange wallets only, more than 30 days or unknown", async () =>
{
    const fresh = wallet("Fresh", 2);
    fresh.stored = fresh.checked = Array(5).fill(addresses.dayFromYmd(2026, 11, 5));    // 30 days
    const old = wallet("Old", 2);
    old.stored = old.checked = Array(5).fill(addresses.dayFromYmd(2026, 11, 4));        // 31 days
    const cold = wallet("Cold", 0);
    await writeSrm(makeSave([fresh, old, cold]));

    const views = (await open()).view().wallets;
    assert.deepEqual(views.map((item) => [item.name, item.recheck]), [["Cold", false], ["Fresh", false], ["Old", true]]);
});

test("a date outside 2000-2099 stores unknown dates rather than a wrong one", async () =>
{
    await writeSrm(blankSram());
    today = new Date(2101, 0, 1);
    const store = await open();
    await store.add(store.revision, input("A", 0, [btc, "", "", "", ""]));
    assert.equal(store.view().today, null);
    assert.deepEqual(ready(format.loadSave(await fs.readFile(file))).book.wallets[0].stored, [0, 0, 0, 0, 0]);
});

test("refused input: names, types, addresses, a full book", async () =>
{
    await writeSrm(makeSave([wallet("Keep & spare")]));
    const store = await open();
    const empty = ["", "", "", "", ""];

    await rejects(store.add(store.revision, input("   ", 0, empty)), "bad_name");
    await rejects(store.add(store.revision, input("Twenty-one characters", 0, empty)), "bad_name");
    await rejects(store.add(store.revision, input("Tom & Jerry", 0, empty)), "bad_name");
    await rejects(store.add(store.revision, input("A", 4, empty)), "bad_type");
    await rejects(store.add(store.revision, input("A", 0, ["", "0x5AAeb6053F3E94C9b9A09f33669435E7Ef1BeAed", "", "", ""])), "bad_address");
    await rejects(store.add(store.revision, input("A", 0, ["", ""])), "bad_request");

    // An existing name the keyboard can't type stays editable as long as it isn't changed.
    await store.edit(store.revision, 0, input("Keep & spare", 3, wallet().addresses));
    assert.equal(store.view().wallets[0].type, 3);

    await writeSrm(makeSave(Array.from({ length: 64 }, (_, i) => wallet(`W${i}`))));
    const full = await open();
    await rejects(full.add(full.revision, input("One more", 0, empty)), "full");
});

test("stale revisions and files changed on disk are refused, never overwritten", async () =>
{
    await writeSrm(makeSave([wallet("A"), wallet("B")]));
    const store = await open();
    const revision = store.revision;

    await store.remove(revision, 0);
    await rejects(store.remove(revision, 0), "stale");

    // Another program (a sync) replaces the file: the store sees it on the next request.
    const synced = await writeSrm(makeSave([wallet("Synced")]));
    await store.refresh();
    assert.deepEqual(store.view().wallets.map((item) => item.name), ["Synced"]);
    assert.ok((await fs.readFile(file)).equals(synced));
});

test("move needs the custom order; sort is saved like the console's Settings", async () =>
{
    await writeSrm(makeSave([wallet("B"), wallet("A"), wallet("C")]));
    const store = await open();
    assert.deepEqual(store.view().wallets.map((item) => item.name), ["A", "B", "C"]);

    await rejects(store.move(store.revision, 0, 1), "not_custom");
    await store.setSort(store.revision, "custom");
    assert.deepEqual(store.view().wallets.map((item) => item.name), ["B", "A", "C"]);

    await store.move(store.revision, 0, 1);
    assert.deepEqual(store.view().wallets.map((item) => item.name), ["A", "B", "C"]);
    await rejects(store.move(store.revision, 2, 1), "bad_move");

    await store.setSort(store.revision, "za");
    assert.deepEqual(store.view().wallets.map((item) => [item.index, item.name]), [[2, "C"], [1, "B"], [0, "A"]]);
    await rejects(store.setSort(store.revision, "random"), "bad_sort");
    assert.equal(ready(format.loadSave(await fs.readFile(file))).book.sort, 1);
});

test("an edit that changes nothing doesn't write the file", async () =>
{
    await writeSrm(makeSave([wallet("A")]));
    const store = await open();
    const before = await fs.stat(file);
    await store.edit(store.revision, 0, input("A", 0, wallet().addresses));
    assert.equal((await fs.stat(file)).mtimeMs, before.mtimeMs);
    await assert.rejects(fs.access(`${file}.bak`));
});

test("all four themes persist in the handheld format without changing wallets or other preferences", async () =>
{
    const before = await writeSrm(makeSave([wallet("B", 2), wallet("A", 3)], blankSram(),
        { filter: 3, theme: 3, sort: 2 }));
    const store = await open();
    const wallets = store.view().wallets;

    for(const [index, theme] of addresses.themeNames.entries())
    {
        const previous = await fs.readFile(file);
        await store.setTheme(store.revision, theme);
        const saved = await fs.readFile(file);
        const loaded = ready(format.loadSave(saved));
        assert.equal(loaded.book.theme, index);
        assert.equal(loaded.directory.theme, index);
        assert.equal(loaded.book.filter, 3);
        assert.equal(loaded.book.sort, 2);
        assert.deepEqual(store.view().wallets, wallets);
        assert.ok(saved.subarray(format.recordsOffset).equals(before.subarray(format.recordsOffset)),
            "wallet records and the remaining 96 KB stay byte-for-byte intact");
        assert.ok((await fs.readFile(`${file}.bak`)).equals(previous));
        assert.equal((await open()).view().theme, theme, "a fresh store sees the saved theme");
    }
});

test("invalid and stale theme changes never overwrite a newer save", async () =>
{
    const before = await writeSrm(makeSave([wallet("Keep")]));
    const store = await open();

    for(const theme of [null, undefined, 0, 1, {}, [], "__proto__", "Classic Original", "phosphor"])
    {
        await rejects(store.setTheme(store.revision, theme), "bad_theme");
        assert.ok((await fs.readFile(file)).equals(before));
    }

    const revision = store.revision;
    const synced = await writeSrm(makeSave([wallet("Synced")], blankSram(), { filter: 2, theme: 2, sort: 1 }));
    await rejects(store.setTheme(revision, "Phosphor"), "stale");
    assert.ok((await fs.readFile(file)).equals(synced));
    assert.equal(store.view().theme, "Pocket LCD");
});

test("selecting the saved theme is a no-op; a blank save can persist a theme", async () =>
{
    await writeSrm(blankSram());
    const store = await open();
    await store.setTheme(store.revision, "Phosphor");
    assert.equal((await open()).view().theme, "Phosphor");
    await fs.rm(`${file}.bak`);
    const before = await fs.stat(file);
    await store.setTheme(store.revision, "Phosphor");
    assert.equal((await fs.stat(file)).mtimeMs, before.mtimeMs);
    await assert.rejects(fs.access(`${file}.bak`));

    for(const bytes of [Buffer.alloc(100), blankSram(0x42)])
    {
        await fs.writeFile(file, bytes);
        await rejects(store.setTheme(store.revision, "Net Link"), "not_ready");
        assert.ok((await fs.readFile(file)).equals(bytes));
    }
    await fs.rm(file);
    await rejects(store.setTheme(store.revision, "Net Link"), "not_ready");
});

test("changes from two requests at once are applied one after the other", async () =>
{
    await writeSrm(blankSram());
    const store = await open();
    const revision = store.revision;
    const results = await Promise.allSettled([
        store.add(revision, input("First", 0, [btc, "", "", "", ""])),
        store.add(revision, input("Second", 0, [btc, "", "", "", ""])),
    ]);

    // The second saw a newer file than its page did, so it's refused rather than applied blindly.
    assert.equal(results[0].status, "fulfilled");
    assert.equal(results[1].status, "rejected");
    assert.deepEqual(store.view().wallets.map((item) => item.name), ["First"]);
});
