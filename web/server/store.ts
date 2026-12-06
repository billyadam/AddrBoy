// The .srm file and the wallets in it.
//
// The file is re-read on every request, so a sync that brought in the handheld's version shows
// up straight away. Every change is written straight away: to a temporary file that then
// replaces the .srm, after keeping the previous version as .srm.bak. A write is refused if the
// file changed since it was last read, so a newer synced file is never overwritten.
//
// Only the first 32 KB (AddrBoy's SRAM) change. gpSP's .srm is 128 KB; the rest of the file is
// kept byte for byte, so its size never changes.

import { createHash, randomBytes } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import * as addresses from "../public/addresses.ts";
import * as format from "./save_format.ts";

const maxFileSize = 1024 * 1024;

export type StoreState =
    | "missing"         // no file at SRM_PATH
    | "invalid"         // not a save file (wrong size, unreadable)
    | "incompatible"    // a format 3 save: never touched
    | "damaged"         // no valid directory and not blank: never touched
    | "ready";          // an AddrBoy save, or a blank one (a new address book)

export class StoreError extends Error
{
    status: number;
    code: string;

    constructor(status: number, code: string, message: string)
    {
        super(message);
        this.status = status;
        this.code = code;
    }
}

interface FileSnapshot
{
    bytes: Buffer;
    size: number;
}

export interface AddressView
{
    network: number;
    address: string;
    kind: string | null;        // BTC format label
    stored: string | null;      // YYYY-MM-DD
    checked: string | null;
    checkedAge: number;         // days, -1 when unknown
}

export interface WalletView
{
    index: number;              // stored index
    name: string;
    type: number;
    addresses: Array<AddressView | null>;   // per network
    recheck: boolean;           // exchange wallet with an address checked over 30 days ago (or unknown)
}

export interface BookView
{
    revision: string;
    today: string | null;
    sort: addresses.SortMode;
    theme: string;
    count: number;
    max: number;
    wallets: WalletView[];      // display order
}

// What the page sends for a new or edited wallet.
export interface WalletInput
{
    name: unknown;
    type: unknown;
    addresses: unknown;         // 5 strings; "" for none
}

export type Clock = () => Date;

export class SaveStore
{
    readonly filePath: string;
    private readonly clock: Clock;

    private file: FileSnapshot | null = null;
    private fileError: StoreState | null = null;
    private loaded: format.LoadResult | null = null;
    private queue: Promise<unknown> = Promise.resolve();

    constructor(filePath: string, clock: Clock = () => new Date())
    {
        this.filePath = filePath;
        this.clock = clock;
    }

    // ---- File ----

    private async readSnapshot(): Promise<FileSnapshot | StoreState>
    {
        let handle;

        try
        {
            handle = await fs.open(this.filePath, "r");
        }
        catch(error)
        {
            return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "invalid";
        }

        try
        {
            const stat = await handle.stat();

            if(! stat.isFile() || stat.size < format.sramSize || stat.size > maxFileSize)
            {
                return "invalid";
            }

            const bytes = await handle.readFile();
            return { bytes, size: bytes.length };
        }
        finally
        {
            await handle.close();
        }
    }

    // Re-reads the file. It's small (at most 1 MB, usually 32 or 128 KB) and timestamps can be
    // too coarse to notice a quick sync, so it's always read.
    async refresh(): Promise<void>
    {
        const snapshot = await this.readSnapshot();

        if(typeof snapshot === "string")
        {
            this.file = null;
            this.fileError = snapshot;
            this.loaded = null;
            return;
        }

        const sameContents = this.file && this.loaded &&
            this.file.bytes.subarray(0, format.sramSize).equals(snapshot.bytes.subarray(0, format.sramSize));
        this.file = snapshot;
        this.fileError = null;

        if(! sameContents)
        {
            this.loaded = format.loadSave(snapshot.bytes);
        }
    }

    get state(): StoreState
    {
        if(this.fileError)
        {
            return this.fileError;
        }

        if(! this.loaded)
        {
            return "missing";
        }

        return this.loaded.kind === "empty" ? "ready" : this.loaded.kind;
    }

    get fileName(): string
    {
        return path.basename(this.filePath);
    }

    get fileSize(): number | null
    {
        return this.file ? this.file.size : null;
    }

    get revision(): string
    {
        return this.file ? createHash("sha256").update(this.file.bytes.subarray(0, format.sramSize)).digest("hex").slice(0, 16) : "";
    }

    private today(): number
    {
        return addresses.dayFromDate(this.clock());
    }

    // Writes new SRAM contents, keeping the rest of the file. Refuses if the file changed on disk.
    private async writeSram(sram: Buffer): Promise<void>
    {
        if(! this.file)
        {
            throw new StoreError(409, "file_changed", "The save file is gone; reload.");
        }

        const current = await this.readSnapshot();

        if(typeof current === "string" || ! current.bytes.equals(this.file.bytes))
        {
            await this.refresh();
            throw new StoreError(409, "file_changed", "The save file changed on disk. Reloaded it: try again.");
        }

        const bytes = Buffer.from(current.bytes);
        sram.copy(bytes, 0, 0, format.sramSize);

        const stat = await fs.stat(this.filePath);
        const temp = path.join(path.dirname(this.filePath), `.${path.basename(this.filePath)}.addrboy-${randomBytes(4).toString("hex")}`);
        const handle = await fs.open(temp, "wx", stat.mode & 0o777);

        try
        {
            await handle.writeFile(bytes);
            await handle.sync();
        }
        catch(error)
        {
            await handle.close();
            await fs.rm(temp, { force: true });
            throw error;
        }

        await handle.close();

        try
        {
            await fs.copyFile(this.filePath, `${this.filePath}.bak`);
            await fs.rename(temp, this.filePath);
        }
        catch(error)
        {
            await fs.rm(temp, { force: true });
            throw error;
        }

        this.file = { bytes, size: bytes.length };
        this.loaded = format.loadSave(bytes);
    }

    // ---- Wallets ----

    private requireBook(): Extract<format.LoadResult, { kind: "ready" | "empty" }>
    {
        if(this.loaded?.kind !== "ready" && this.loaded?.kind !== "empty")
        {
            throw new StoreError(409, "not_ready", "The save file can't be used; reload the page.");
        }

        return this.loaded;
    }

    view(): BookView
    {
        const { book } = this.requireBook();
        const today = this.today();

        return {
            revision: this.revision,
            today: addresses.dayToIso(today),
            sort: addresses.sortModes[book.sort],
            theme: addresses.themeNames[book.theme],
            count: book.wallets.length,
            max: addresses.maxWallets,
            wallets: format.displayOrder(book.wallets, book.sort).map((index) =>
            {
                const wallet = book.wallets[index];
                const views = wallet.addresses.map((address, network): AddressView | null => address ? {
                    network,
                    address,
                    kind: network === 0 ? addresses.bitcoinKind(address) : null,
                    stored: addresses.dayToIso(wallet.stored[network]),
                    checked: addresses.dayToIso(wallet.checked[network]),
                    checkedAge: addresses.ageDays(today, wallet.checked[network]),
                } : null);

                return {
                    index,
                    name: wallet.name,
                    type: wallet.type,
                    addresses: views,
                    recheck: wallet.type === addresses.exchangeType &&
                             views.some((view) => view && (view.checkedAge < 0 || view.checkedAge > addresses.recheckDays)),
                };
            }),
        };
    }

    // Runs one change at a time: re-reads the file, checks the revision the page saw, applies the
    // change to a copy of the SRAM with the console's storage rules, then writes it.
    private change<T>(revision: string, edit: (writer: format.SaveWriter) => T): Promise<T>
    {
        const run = async (): Promise<T> =>
        {
            await this.refresh();
            const loaded = this.requireBook();

            if(revision !== this.revision)
            {
                throw new StoreError(409, "stale", "The wallets changed (another tab, or a synced file). Reloaded: try again.");
            }

            const writer = new format.SaveWriter(this.file!.bytes, loaded);
            const result = edit(writer);

            if(! writer.sram.equals(this.file!.bytes.subarray(0, format.sramSize)))
            {
                await this.writeSram(writer.sram);
            }

            return result;
        };

        const next = this.queue.then(run, run);
        this.queue = next.catch(() => {});
        return next;
    }

    private static checkIndex(writer: format.SaveWriter, index: unknown): number
    {
        if(typeof index !== "number" || ! Number.isInteger(index) || index < 0 || index >= writer.book.wallets.length)
        {
            throw new StoreError(400, "bad_index", "No such wallet.");
        }

        return index;
    }

    // Builds the wallet to store from the page's fields. Addresses that didn't change keep their
    // dates; a new or replaced address gets today as its stored date and no checked date, so it
    // shows as unchecked until it's confirmed on the handheld (exchange wallets: SELECT on Choose QR).
    private buildWallet(input: WalletInput, previous: format.Wallet | null): format.Wallet
    {
        const name = typeof input.name === "string" ? input.name.trim() : "";

        if(! name)
        {
            throw new StoreError(400, "bad_name", "Enter a wallet name.");
        }

        if(name !== previous?.name && ! addresses.nameTypable(name))
        {
            throw new StoreError(400, "bad_name",
                "Names are 1-20 characters: letters, digits, spaces and - . _ ' (what the handheld's keyboard can type).");
        }

        if(typeof input.type !== "number" || ! Number.isInteger(input.type) || input.type < 0 || input.type >= addresses.typeNames.length)
        {
            throw new StoreError(400, "bad_type", "Choose Cold, Hot, Exchange or External.");
        }

        const fields = input.addresses;

        if(! Array.isArray(fields) || fields.length !== addresses.networkCount || fields.some((field) => typeof field !== "string"))
        {
            throw new StoreError(400, "bad_request", "Expected 5 addresses.");
        }

        const today = this.today();
        const wallet = format.emptyWallet();
        wallet.name = name;
        wallet.type = input.type;

        for(let n = 0; n < addresses.networkCount; ++n)
        {
            const text = (fields[n] as string).replace(/\s+/g, "");

            if(! text)
            {
                continue;
            }

            const result = addresses.validateAddress(n, text);

            if(! result.ok)
            {
                throw new StoreError(400, "bad_address", `${addresses.tickers[n]}: ${result.error}`);
            }

            wallet.addresses[n] = result.address;

            if(previous && previous.addresses[n] === result.address)
            {
                wallet.stored[n] = previous.stored[n];
                wallet.checked[n] = previous.checked[n];
            }
            else
            {
                wallet.stored[n] = today;
            }
        }

        if(! format.validWallet(wallet))
        {
            throw new StoreError(400, "bad_wallet", "This wallet can't be saved.");
        }

        return wallet;
    }

    // Returns the new wallet's stored index.
    add(revision: string, input: WalletInput): Promise<number>
    {
        return this.change(revision, (writer) =>
        {
            if(writer.book.wallets.length >= addresses.maxWallets)
            {
                throw new StoreError(400, "full", `The address book is full (${addresses.maxWallets} wallets).`);
            }

            const index = writer.book.wallets.length;
            writer.put(index, this.buildWallet(input, null));
            return index;
        });
    }

    edit(revision: string, index: unknown, input: WalletInput): Promise<void>
    {
        return this.change(revision, (writer) =>
        {
            const at = SaveStore.checkIndex(writer, index);
            const previous = writer.book.wallets[at];
            const wallet = this.buildWallet(input, previous);

            if(JSON.stringify(wallet) !== JSON.stringify(previous))
            {
                writer.put(at, wallet);
            }
        });
    }

    remove(revision: string, index: unknown): Promise<void>
    {
        return this.change(revision, (writer) =>
        {
            writer.erase(SaveStore.checkIndex(writer, index));
        });
    }

    // Custom order only, like the console: swaps with the neighbor above (-1) or below (+1).
    move(revision: string, index: unknown, direction: unknown): Promise<void>
    {
        return this.change(revision, (writer) =>
        {
            if(writer.book.sort !== 2)
            {
                throw new StoreError(400, "not_custom", "Switch the sort order to Custom to move wallets.");
            }

            const from = SaveStore.checkIndex(writer, index);
            const to = from + (direction === -1 ? -1 : direction === 1 ? 1 : 0);

            if(to === from || to < 0 || to >= writer.book.wallets.length)
            {
                throw new StoreError(400, "bad_move", "Can't move there.");
            }

            writer.swap(from, to);
        });
    }

    setTheme(revision: string, name: unknown): Promise<void>
    {
        const theme = typeof name === "string" ? addresses.themeNames.indexOf(name as typeof addresses.themeNames[number]) : -1;

        if(theme < 0)
        {
            return Promise.reject(new StoreError(400, "bad_theme", "Unknown theme."));
        }

        return this.change(revision, (writer) =>
        {
            if(writer.book.theme !== theme)
            {
                writer.preferences(writer.book.filter, theme, writer.book.sort);
            }
        });
    }

    setSort(revision: string, mode: unknown): Promise<void>
    {
        const sort = addresses.sortModes.indexOf(mode as addresses.SortMode);

        if(sort < 0)
        {
            return Promise.reject(new StoreError(400, "bad_sort", "Unknown sort order."));
        }

        return this.change(revision, (writer) =>
        {
            if(writer.book.sort !== sort)
            {
                writer.preferences(writer.book.filter, writer.book.theme, sort);
            }
        });
    }
}

export async function fileWritable(filePath: string): Promise<boolean>
{
    try
    {
        await fs.access(filePath, fsConstants.W_OK);
        await fs.access(path.dirname(filePath), fsConstants.W_OK);
        return true;
    }
    catch
    {
        return false;
    }
}
