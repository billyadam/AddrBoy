// The console's save format (src/storage.cpp, include/model.h), format 4.
//
// 32 KB SRAM, little endian:
//   0, 128     two directories (84 bytes each): magic "ADDR", generation, version 4, count,
//              filter, theme, sort, 3 reserved bytes, 64 slot numbers, CRC32 of the first 80 bytes.
//              The valid one with the newer generation is current.
//   256 + 384 * slot   65 records: a wallet (378 bytes), 2 reserved bytes, CRC32 of the first 380.
//
// Wallet (378 bytes): name[21], type, addresses[5][67], 1 padding byte, stored_day[5] and
// checked_day[5] (uint16; day 1 = 2000-01-01, 0 = unknown).
//
// Writes follow the console: a changed wallet goes to the first unused record slot, then a new
// directory (generation + 1) is written over the older one, so the previous state stays intact
// until that last write. Delete, move and preferences only write a directory.

import * as addresses from "../public/addresses.ts";

export const sramSize = 32768;
export const magic = 0x52444441;    // "ADDR"
export const formatVersion = 4;
export const directorySize = 84;
export const directoryChecksumOffset = 80;
export const recordsOffset = 256;
export const recordSize = 384;
export const walletSize = 378;
export const recordChecksumOffset = 380;
export const slotCount = addresses.maxWallets + 1;
export const filterCount = addresses.typeNames.length + 1;

const nameOffset = 0;
const typeOffset = 21;
const addressesOffset = 22;
const storedOffset = 358;
const checkedOffset = 368;

export interface Wallet
{
    name: string;
    type: number;           // 0 cold, 1 hot, 2 exchange, 3 external
    addresses: string[];    // 5, "" for none
    stored: number[];       // 5 day numbers
    checked: number[];      // 5 day numbers
}

export interface Directory
{
    generation: number;
    version: number;
    count: number;
    filter: number;
    theme: number;
    sort: number;
    reserved: number[];     // 3, kept as read
    slots: number[];        // 64
}

export interface Book
{
    wallets: Wallet[];      // stored (custom) order
    filter: number;
    theme: number;
    sort: number;           // 0 A-Z, 1 Z-A, 2 custom
}

export type LoadResult =
    | { kind: "ready" | "empty"; book: Book; directory: Directory; active: number }
    | { kind: "incompatible" }      // a format 3 save: never changed
    | { kind: "damaged" };          // no valid directory and not blank: never changed

// ---- CRC32 (reflected, 0xEDB88320) ----

const crcTable = new Uint32Array(256).map((_, n) =>
{
    let c = n;

    for(let k = 0; k < 8; ++k)
    {
        c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    }

    return c >>> 0;
});

export function crc32(bytes: Uint8Array): number
{
    let value = 0xFFFFFFFF;

    for(const byte of bytes)
    {
        value = crcTable[(value ^ byte) & 0xFF] ^ (value >>> 8);
    }

    return (value ^ 0xFFFFFFFF) >>> 0;
}

// ---- Wallets ----

export function emptyWallet(): Wallet
{
    return {
        name: "",
        type: 0,
        addresses: Array(addresses.networkCount).fill(""),
        stored: Array(addresses.networkCount).fill(0),
        checked: Array(addresses.networkCount).fill(0),
    };
}

export function cloneWallet(wallet: Wallet): Wallet
{
    return {
        name: wallet.name,
        type: wallet.type,
        addresses: [...wallet.addresses],
        stored: [...wallet.stored],
        checked: [...wallet.checked],
    };
}

// valid_wallet(): what the console accepts when it reads a record (and before it writes one).
export function validWallet(wallet: Wallet): boolean
{
    if(! Number.isInteger(wallet.type) || wallet.type < 0 || wallet.type >= addresses.typeNames.length ||
       ! addresses.nameValid(wallet.name))
    {
        return false;
    }

    for(let n = 0; n < addresses.networkCount; ++n)
    {
        const address = wallet.addresses[n] ?? "";
        const stored = wallet.stored[n], checked = wallet.checked[n];

        if(address.length >= addresses.addressCapacity || (address && ! addresses.validateAddress(n, address).ok))
        {
            return false;
        }

        if(! Number.isInteger(stored) || ! Number.isInteger(checked) || stored < 0 || checked < 0 ||
           stored > addresses.lastDay || checked > addresses.lastDay ||
           (! address && (stored || checked)) || (stored && checked && checked < stored))
        {
            return false;
        }
    }

    return true;
}

// Reads a record's wallet; null when a string has no terminator (valid_wallet() refuses those too).
function decodeWallet(bytes: Uint8Array): Wallet | null
{
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const text = (offset: number, capacity: number): string | null =>
    {
        const field = bytes.subarray(offset, offset + capacity);
        const end = field.indexOf(0);
        return end < 0 ? null : String.fromCharCode(...field.subarray(0, end));
    };

    const name = text(nameOffset, addresses.nameLimit + 1);
    const wallet = emptyWallet();

    if(name === null)
    {
        return null;
    }

    wallet.name = name;
    wallet.type = bytes[typeOffset];

    for(let n = 0; n < addresses.networkCount; ++n)
    {
        const address = text(addressesOffset + n * addresses.addressCapacity, addresses.addressCapacity);

        if(address === null)
        {
            return null;
        }

        wallet.addresses[n] = address;
        wallet.stored[n] = view.getUint16(storedOffset + n * 2, true);
        wallet.checked[n] = view.getUint16(checkedOffset + n * 2, true);
    }

    return wallet;
}

export function encodeRecord(wallet: Wallet): Buffer
{
    const record = Buffer.alloc(recordSize);
    record.write(wallet.name, nameOffset, "latin1");
    record[typeOffset] = wallet.type;

    for(let n = 0; n < addresses.networkCount; ++n)
    {
        record.write(wallet.addresses[n], addressesOffset + n * addresses.addressCapacity, "latin1");
        record.writeUInt16LE(wallet.stored[n], storedOffset + n * 2);
        record.writeUInt16LE(wallet.checked[n], checkedOffset + n * 2);
    }

    record.writeUInt32LE(crc32(record.subarray(0, recordChecksumOffset)), recordChecksumOffset);
    return record;
}

function readRecord(sram: Uint8Array, slot: number): Wallet | null
{
    if(slot >= slotCount)
    {
        return null;
    }

    const bytes = sram.subarray(recordsOffset + slot * recordSize, recordsOffset + (slot + 1) * recordSize);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    if(view.getUint32(recordChecksumOffset, true) !== crc32(bytes.subarray(0, recordChecksumOffset)))
    {
        return null;
    }

    const wallet = decodeWallet(bytes.subarray(0, walletSize));
    return wallet && validWallet(wallet) ? wallet : null;
}

// ---- Directories ----

function decodeDirectory(sram: Uint8Array, index: number): { directory: Directory; magic: number; checksumOk: boolean }
{
    const bytes = sram.subarray(index * 128, index * 128 + directorySize);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    return {
        magic: view.getUint32(0, true),
        checksumOk: view.getUint32(directoryChecksumOffset, true) === crc32(bytes.subarray(0, directoryChecksumOffset)),
        directory: {
            generation: view.getUint32(4, true),
            version: bytes[8],
            count: bytes[9],
            filter: bytes[10],
            theme: bytes[11],
            sort: bytes[12],
            reserved: [bytes[13], bytes[14], bytes[15]],
            slots: [...bytes.subarray(16, 16 + addresses.maxWallets)],
        },
    };
}

export function encodeDirectory(directory: Directory): Buffer
{
    const bytes = Buffer.alloc(directorySize);
    bytes.writeUInt32LE(magic, 0);
    bytes.writeUInt32LE(directory.generation >>> 0, 4);
    bytes[8] = directory.version;
    bytes[9] = directory.count;
    bytes[10] = directory.filter;
    bytes[11] = directory.theme;
    bytes[12] = directory.sort;
    bytes.set(directory.reserved, 13);
    bytes.set(directory.slots, 16);
    bytes.writeUInt32LE(crc32(bytes.subarray(0, directoryChecksumOffset)), directoryChecksumOffset);
    return bytes;
}

// read_directory(): header, checksum, and every listed record valid and used once.
function readDirectory(sram: Uint8Array, index: number): Directory | null
{
    const { directory, magic: found, checksumOk } = decodeDirectory(sram, index);

    if(found !== magic || directory.version !== formatVersion || directory.count > addresses.maxWallets ||
       directory.filter >= filterCount || directory.theme > 3 || directory.sort > 2 || ! checksumOk)
    {
        return null;
    }

    const used = new Set<number>();

    for(let i = 0; i < directory.count; ++i)
    {
        const slot = directory.slots[i];

        if(slot >= slotCount || used.has(slot) || ! readRecord(sram, slot))
        {
            return null;
        }

        used.add(slot);
    }

    return directory;
}

// Storage::load().
export function loadSave(sram: Uint8Array): LoadResult
{
    if(sram.length < sramSize)
    {
        return { kind: "damaged" };
    }

    sram = sram.subarray(0, sramSize);
    const a = readDirectory(sram, 0), b = readDirectory(sram, 1);

    if(! a && ! b)
    {
        for(let i = 0; i < 2; ++i)
        {
            const old = decodeDirectory(sram, i);

            if(old.magic === magic && old.directory.version === 3 && old.checksumOk)
            {
                return { kind: "incompatible" };
            }
        }

        const zero = sram.every((byte) => byte === 0), erased = sram.every((byte) => byte === 0xFF);

        if(! zero && ! erased)
        {
            return { kind: "damaged" };
        }

        return {
            kind: "empty",
            book: { wallets: [], filter: 0, theme: 0, sort: 0 },
            directory: {
                generation: 0, version: formatVersion, count: 0, filter: 0, theme: 0, sort: 0,
                reserved: [0, 0, 0], slots: Array(addresses.maxWallets).fill(0),
            },
            active: 1,
        };
    }

    const active = b && (! a || ((b.generation - a.generation) | 0) > 0) ? 1 : 0;
    const directory = (active ? b : a)!;

    return {
        kind: "ready",
        book: {
            wallets: directory.slots.slice(0, directory.count).map((slot) => readRecord(sram, slot)!),
            filter: directory.filter,
            theme: directory.theme,
            sort: directory.sort,
        },
        directory,
        active,
    };
}

// ---- Writing (Storage::put / erase / swap / preferences) ----

export class SaveError extends Error {}

// Applies changes to a copy of the SRAM, exactly as the console's Storage would.
export class SaveWriter
{
    readonly sram: Buffer;
    readonly book: Book;
    // The SRAM writes in the order the console makes them (tests replay them byte by byte).
    readonly writes: Array<{ offset: number; length: number }> = [];
    private directory: Directory;
    private active: number;

    constructor(sram: Uint8Array, loaded: Extract<LoadResult, { kind: "ready" | "empty" }>)
    {
        this.sram = Buffer.from(sram.subarray(0, sramSize));
        this.book = {
            wallets: loaded.book.wallets.map(cloneWallet),
            filter: loaded.book.filter,
            theme: loaded.book.theme,
            sort: loaded.book.sort,
        };
        this.directory = { ...loaded.directory, reserved: [...loaded.directory.reserved], slots: [...loaded.directory.slots] };
        this.active = loaded.active;
    }

    private commit(next: Directory): void
    {
        next = { ...next, generation: (this.directory.generation + 1) >>> 0 };
        encodeDirectory(next).copy(this.sram, (1 - this.active) * 128);
        this.writes.push({ offset: (1 - this.active) * 128, length: directorySize });
        this.directory = next;
        this.active = 1 - this.active;
    }

    private nextDirectory(): Directory
    {
        return { ...this.directory, reserved: [...this.directory.reserved], slots: [...this.directory.slots] };
    }

    // Replaces the wallet at index, or appends one when index is the count.
    put(index: number, wallet: Wallet): void
    {
        const count = this.book.wallets.length;

        if(! Number.isInteger(index) || index < 0 || index > count || index >= addresses.maxWallets || ! validWallet(wallet))
        {
            throw new SaveError("put: invalid wallet or index");
        }

        // An empty save gets a committed empty directory before the first record write.
        if(! this.directory.generation)
        {
            this.commit(this.nextDirectory());
        }

        const used = new Set(this.directory.slots.slice(0, this.directory.count));
        let spare = 0;

        while(used.has(spare))
        {
            ++spare;
        }

        encodeRecord(wallet).copy(this.sram, recordsOffset + spare * recordSize);
        this.writes.push({ offset: recordsOffset + spare * recordSize, length: recordSize });

        const next = this.nextDirectory();
        next.slots[index] = spare;

        if(index === count)
        {
            ++next.count;
        }

        this.commit(next);
        this.book.wallets[index] = cloneWallet(wallet);
    }

    erase(index: number): void
    {
        if(! Number.isInteger(index) || index < 0 || index >= this.book.wallets.length)
        {
            throw new SaveError("erase: invalid index");
        }

        const next = this.nextDirectory();

        for(let i = index; i < next.count - 1; ++i)
        {
            next.slots[i] = next.slots[i + 1];
        }

        next.slots[--next.count] = 0;
        this.commit(next);
        this.book.wallets.splice(index, 1);
    }

    swap(a: number, b: number): void
    {
        const count = this.book.wallets.length;

        if(! Number.isInteger(a) || ! Number.isInteger(b) || a < 0 || b < 0 || a >= count || b >= count || a === b)
        {
            throw new SaveError("swap: invalid indexes");
        }

        const next = this.nextDirectory();
        [next.slots[a], next.slots[b]] = [next.slots[b], next.slots[a]];
        this.commit(next);
        [this.book.wallets[a], this.book.wallets[b]] = [this.book.wallets[b], this.book.wallets[a]];
    }

    preferences(filter: number, theme: number, sort: number): void
    {
        if(filter < 0 || filter >= filterCount || theme < 0 || theme > 3 || sort < 0 || sort > 2)
        {
            throw new SaveError("preferences: out of range");
        }

        const next = this.nextDirectory();
        next.filter = filter;
        next.theme = theme;
        next.sort = sort;
        this.commit(next);
        this.book.filter = filter;
        this.book.theme = theme;
        this.book.sort = sort;
    }
}

// ---- Display order (Controller::refresh_order) ----

function compareNames(x: string, y: string): number
{
    const a = x.toLowerCase(), b = y.toLowerCase();
    return a < b ? -1 : a > b ? 1 : 0;
}

// Stored indexes in display order: A-Z is a stable case-insensitive sort; Z-A reverses it but keeps
// equal names in stored order; custom is the stored order.
export function displayOrder(wallets: Wallet[], sort: number): number[]
{
    const order = wallets.map((_, i) => i);

    if(sort === 2)
    {
        return order;
    }

    order.sort((i, j) => compareNames(wallets[i].name, wallets[j].name) || i - j);

    if(sort !== 1)
    {
        return order;
    }

    const result: number[] = [];

    for(let end = order.length; end > 0;)
    {
        let start = end - 1;

        while(start > 0 && ! compareNames(wallets[order[start - 1]].name, wallets[order[start]].name))
        {
            --start;
        }

        result.push(...order.slice(start, end));
        end = start;
    }

    return result;
}
