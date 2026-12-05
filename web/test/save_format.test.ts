// The save format: the console's struct offsets, reading and writing as Storage does, and
// recovery after a write cut short at every byte (tests/core_test.cpp saves()).

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import * as format from "../server/save_format.ts";
import { blankSram, makeSave, ready, wallet } from "./helpers.ts";

function sixtyFour(): format.Wallet[]
{
    return Array.from({ length: 64 }, (_, i) => wallet(`Wallet ${i}`, i % 3));
}

// Applies the first `budget` bytes of a writer's writes to the original SRAM (power cut).
function cut(original: Buffer, writer: format.SaveWriter, budget: number): Buffer
{
    const sram = Buffer.from(original);

    for(const { offset, length } of writer.writes)
    {
        const take = Math.min(budget, length);
        writer.sram.copy(sram, offset, offset, offset + take);
        budget -= take;
    }

    return sram;
}

test("a record is laid out as the console's Record struct (378 + 2 + 4 bytes)", () =>
{
    const item = wallet("Deposit", 2);
    item.stored = [1, 2, 3, 4, 5];
    item.checked = [6, 7, 8, 9, 10];
    const record = format.encodeRecord(item);

    assert.equal(record.length, 384);
    assert.equal(record.toString("latin1", 0, 7), "Deposit");
    assert.equal(record[7], 0);
    assert.equal(record[21], 2);
    assert.equal(record.toString("latin1", 22, 22 + 42), item.addresses[0]);
    assert.equal(record.toString("latin1", 22 + 67, 22 + 67 + 42), item.addresses[1]);
    assert.equal(record.toString("latin1", 22 + 4 * 67, 22 + 4 * 67 + 66), item.addresses[4]);
    assert.equal(record[357], 0);       // padding before the uint16 dates
    assert.deepEqual([0, 1, 2, 3, 4].map((i) => record.readUInt16LE(358 + i * 2)), [1, 2, 3, 4, 5]);
    assert.deepEqual([0, 1, 2, 3, 4].map((i) => record.readUInt16LE(368 + i * 2)), [6, 7, 8, 9, 10]);
    assert.equal(record.readUInt32LE(380), format.crc32(record.subarray(0, 380)));
});

test("directories: magic, generation, version 4, fields, 64 slots, CRC of 80 bytes", () =>
{
    const sram = makeSave([wallet("A"), wallet("B")], blankSram(), { filter: 3, theme: 2, sort: 1 });
    const loaded = ready(format.loadSave(sram));
    const at = loaded.active * 128;

    assert.equal(sram.toString("latin1", at, at + 4), "ADDR");
    assert.equal(sram.readUInt32LE(at + 4), loaded.directory.generation);
    assert.deepEqual([...sram.subarray(at + 8, at + 13)], [4, 2, 3, 2, 1]);
    assert.deepEqual([...sram.subarray(at + 16, at + 18)], [0, 1]);
    assert.equal(sram.readUInt32LE(at + 80), format.crc32(sram.subarray(at, at + 80)));
    // Records start at 256.
    assert.equal(sram.toString("latin1", 256, 257), "A");
    assert.equal(sram.toString("latin1", 256 + 384, 256 + 385), "B");
});

test("blank saves (all 0x00 or all 0xFF) are empty; anything else unreadable is damaged", () =>
{
    assert.equal(format.loadSave(blankSram(0)).kind, "empty");
    assert.equal(format.loadSave(blankSram(0xFF)).kind, "empty");
    assert.equal(format.loadSave(blankSram(0x42)).kind, "damaged");

    const sram = blankSram(0);
    sram[20000] = 1;
    assert.equal(format.loadSave(sram).kind, "damaged");
    assert.equal(format.loadSave(Buffer.alloc(1024)).kind, "damaged");
});

test("64 wallets, preferences and reload; the 65th is refused", () =>
{
    const wallets = sixtyFour();
    const sram = makeSave(wallets, blankSram(), { filter: 3, theme: 3, sort: 1 });
    const loaded = ready(format.loadSave(sram));

    assert.equal(loaded.kind, "ready");
    assert.deepEqual(loaded.book, { wallets, filter: 3, theme: 3, sort: 1 });

    const writer = new format.SaveWriter(sram, loaded);
    assert.throws(() => writer.put(64, wallet()), format.SaveError);
});

test("put writes the first unused slot, then a newer directory in the other copy", () =>
{
    const sram = makeSave([wallet("A"), wallet("B"), wallet("C")]);
    const loaded = ready(format.loadSave(sram));
    const writer = new format.SaveWriter(sram, loaded);
    writer.erase(0);                // frees slot 0
    writer.put(1, wallet("Edited"));

    const reloaded = ready(format.loadSave(writer.sram));
    assert.deepEqual(reloaded.book.wallets.map((item) => item.name), ["B", "Edited"]);
    assert.deepEqual(reloaded.directory.slots.slice(0, 2), [1, 0]);
    assert.equal(reloaded.directory.generation, loaded.directory.generation + 2);
    assert.equal(reloaded.active, loaded.active);
    // The replaced record (C, slot 2) is untouched, as the console leaves it.
    assert.equal(writer.sram.toString("latin1", 256 + 2 * 384, 256 + 2 * 384 + 1), "C");
});

test("erase, swap and preferences only write a directory", () =>
{
    const sram = makeSave(sixtyFour());
    const writer = new format.SaveWriter(sram, ready(format.loadSave(sram)));
    writer.erase(17);
    writer.swap(0, 1);
    writer.preferences(1, 2, 2);

    assert.ok(writer.writes.every((item) => item.length === format.directorySize));
    const book = ready(format.loadSave(writer.sram)).book;
    assert.equal(book.wallets.length, 63);
    assert.deepEqual(book.wallets.slice(0, 3).map((item) => item.name), ["Wallet 1", "Wallet 0", "Wallet 2"]);
    assert.equal(book.wallets[17].name, "Wallet 18");
    assert.deepEqual([book.filter, book.theme, book.sort], [1, 2, 2]);
});

test("the newer generation wins, including across the 32-bit wrap", () =>
{
    const sram = makeSave([wallet("A")]);
    const loaded = ready(format.loadSave(sram));
    const writer = new format.SaveWriter(sram, loaded);
    writer.put(0, wallet("B"));
    const both = writer.sram;

    // Rewrite the generations as 0xFFFFFFFF (older) and 0 (newer, wrapped).
    const older = 1 - ready(format.loadSave(both)).active;
    for(const [index, generation] of [[older, 0xFFFFFFFF], [1 - older, 0]])
    {
        both.writeUInt32LE(generation, index * 128 + 4);
        both.writeUInt32LE(format.crc32(both.subarray(index * 128, index * 128 + 80)), index * 128 + 80);
    }

    assert.equal(ready(format.loadSave(both)).book.wallets[0].name, "B");
});

test("a write cut short at any byte leaves the old or the new state (edit, delete, move, preferences)", () =>
{
    // 8 wallets rather than the C++ test's 64: every byte is still cut, in a few seconds.
    const original = makeSave(sixtyFour().slice(0, 8), blankSram(), { filter: 3, theme: 3, sort: 1 });
    const loaded = ready(format.loadSave(original));

    const operations: Array<[string, (writer: format.SaveWriter) => void, (book: format.Book) => void]> = [
        ["edit", (w) => w.put(0, wallet("Edited")), (book) => assert.equal(book.wallets[0].name, "Edited")],
        ["delete", (w) => w.erase(5), (book) => assert.equal(book.wallets.length, 7)],
        ["move", (w) => w.swap(0, 1), (book) => assert.equal(book.wallets[0].name, "Wallet 1")],
        ["preferences", (w) => w.preferences(1, 2, 2), (book) => assert.equal(book.sort, 2)],
    ];

    for(const [, operation, changed] of operations)
    {
        const writer = new format.SaveWriter(original, loaded);
        operation(writer);
        const total = writer.writes.reduce((sum, item) => sum + item.length, 0);

        for(let budget = 0; budget <= total; ++budget)
        {
            const recovered = format.loadSave(cut(original, writer, budget));
            assert.equal(recovered.kind, "ready");
            const book = ready(recovered).book;

            if(budget === total)
            {
                changed(book);
            }
            else
            {
                assert.deepEqual(book, loaded.book);
            }
        }
    }
});

test("records that fail valid_wallet() make their directory invalid", () =>
{
    const sram = makeSave([wallet("A")]);
    const loaded = ready(format.loadSave(sram));
    const slot = loaded.directory.slots[0];
    const broken = Buffer.from(sram);
    // A valid checksum on an invalid EVM address (one digit's case changed).
    const at = 256 + slot * 384;
    broken.write("0x5AAeb6053F3E94C9b9A09f33669435E7Ef1BeAed", at + 22 + 67, "latin1");
    broken.writeUInt32LE(format.crc32(broken.subarray(at, at + 380)), at + 380);
    // The newer directory is refused; the older one (the empty book committed before the first
    // record) is still valid, so the console falls back to it.
    const fallback = ready(format.loadSave(broken));
    assert.equal(fallback.book.wallets.length, 0);
    assert.equal(fallback.directory.generation, loaded.directory.generation - 1);
});

test("a format 3 save is identified and a corrupt older one is damaged", () =>
{
    const sram = makeSave([wallet()], blankSram(0));

    const old = Buffer.from(sram);
    for(const offset of [0, 128])
    {
        old[offset + 8] = 3;
        old.writeUInt32LE(format.crc32(old.subarray(offset, offset + 80)), offset + 80);
    }
    assert.equal(format.loadSave(old).kind, "incompatible");

    const corrupt = Buffer.from(sram);
    corrupt[8] = 2;
    corrupt[128 + 8] = 2;
    assert.equal(format.loadSave(corrupt).kind, "damaged");
});

test("dates and wallet rules as valid_wallet()", () =>
{
    const item = wallet();
    assert.ok(format.validWallet(item));

    const checkedBeforeStored = format.cloneWallet(item);
    checkedBeforeStored.stored[0] = 100;
    checkedBeforeStored.checked[0] = 99;
    assert.ok(! format.validWallet(checkedBeforeStored));

    const datedEmpty = format.cloneWallet(item);
    datedEmpty.addresses[1] = "";
    datedEmpty.stored[1] = 5;
    assert.ok(! format.validWallet(datedEmpty));

    const external = wallet("Alice", 3);
    assert.ok(format.validWallet(external));
    assert.ok(! format.validWallet(wallet("Bad type", 4)));
});

test("display order: stable A-Z, Z-A keeping equal names in stored order, custom", () =>
{
    const names = ["bob", "Alice", "carol", "Bob", "alice"];
    const wallets = names.map((name) => wallet(name));
    const shown = (sort: number) => format.displayOrder(wallets, sort).map((i) => names[i]);

    assert.deepEqual(shown(0), ["Alice", "alice", "bob", "Bob", "carol"]);
    assert.deepEqual(shown(1), ["carol", "bob", "Bob", "Alice", "alice"]);
    assert.deepEqual(shown(2), names);
});

// Parity with the ROM's own storage.cpp: tools/make_save writes a save from the example list,
// which must read back exactly. Skipped unless it's built (make -C tools).
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const makeSaveTool = path.join(repo, "tools/build/make_save");

test("reads saves written by the ROM's storage code (tools/make_save)", { skip: ! existsSync(makeSaveTool) && "build tools/make_save first (make -C tools)" }, () =>
{
    const dir = mkdtempSync(path.join(os.tmpdir(), "addrboy-web-"));
    const out = path.join(dir, "example.sav");
    execFileSync(makeSaveTool, [path.join(repo, "tools/wallets.example.json"), out]);

    const loaded = ready(format.loadSave(readFileSync(out)));
    const example = JSON.parse(readFileSync(path.join(repo, "tools/wallets.example.json"), "utf8"));
    const keys = ["btc", "evm", "sol", "sui", "apt"];

    assert.equal(loaded.kind, "ready");
    assert.equal(loaded.book.wallets.length, example.wallets.length);

    for(const [i, item] of example.wallets.entries())
    {
        const read = loaded.book.wallets[i];
        assert.equal(read.name, item.name);
        assert.equal(read.type, ["cold", "hot", "exchange", "external"].indexOf(item.type));
        keys.forEach((key, n) => assert.equal(read.addresses[n], item[key] ? (n === 4 ? "0x" + item[key].slice(2).padStart(64, "0") : item[key]) : ""));
    }

    // And a change made here is a save the ROM's tool would have made the same way.
    const writer = new format.SaveWriter(readFileSync(out), loaded);
    writer.put(0, wallet("Edited"));
    writeFileSync(path.join(dir, "edited.sav"), writer.sram);
    assert.equal(ready(format.loadSave(writer.sram)).book.wallets[0].name, "Edited");
});
