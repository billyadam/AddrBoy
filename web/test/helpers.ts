// Wallets and saves for the tests, as tests/core_test.cpp builds them.

import * as format from "../server/save_format.ts";

// core_test.cpp's wallet(): an address on every network.
export function wallet(name = "Main wallet", type = 0): format.Wallet
{
    const result = format.emptyWallet();
    result.name = name;
    result.type = type;
    result.addresses = [
        "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
        "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed",
        "So11111111111111111111111111111111111111112",
        "0x" + "a".repeat(64),
        "0x" + "b".repeat(64),
    ];
    return result;
}

export function blankSram(fill = 0xFF): Buffer
{
    return Buffer.alloc(format.sramSize, fill);
}

export function ready(result: format.LoadResult): Extract<format.LoadResult, { kind: "ready" | "empty" }>
{
    if(result.kind !== "ready" && result.kind !== "empty")
    {
        throw new Error(`expected a usable save, got ${result.kind}`);
    }

    return result;
}

// A save holding these wallets, written as the console would (one put per wallet).
export function makeSave(wallets: format.Wallet[], sram = blankSram(), preferences?: { filter: number; theme: number; sort: number }): Buffer
{
    const writer = new format.SaveWriter(sram, ready(format.loadSave(sram)));
    wallets.forEach((item, i) => writer.put(i, item));

    if(preferences)
    {
        writer.preferences(preferences.filter, preferences.theme, preferences.sort);
    }

    return writer.sram;
}
