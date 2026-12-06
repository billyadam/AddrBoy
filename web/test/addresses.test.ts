// Address checks, explorer links and dates: the vectors of tests/core_test.cpp (validators(),
// explorer_links(), dates_and_checks()), plus the hashes against published values.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";

import * as addresses from "../public/addresses.ts";
import { encodeBinary } from "../public/qr.ts";

function good(network: number, input: string): string
{
    const result = addresses.validateAddress(network, input);
    assert.ok(result.ok, `${input} rejected: ${result.ok ? "" : result.error}`);
    return result.address;
}

function bad(network: number, input: string): void
{
    assert.equal(addresses.validateAddress(network, input).ok, false, `${input} accepted`);
}

test("SHA-256 matches Node's for every length up to one block", () =>
{
    for(let length = 0; length <= 55; ++length)
    {
        const input = randomBytes(length);
        assert.equal(Buffer.from(addresses.sha256(input)).toString("hex"), createHash("sha256").update(input).digest("hex"));
    }
});

test("Keccak-256 (legacy padding): published digests", () =>
{
    const hex = (text: string) => Buffer.from(addresses.keccak256(new TextEncoder().encode(text))).toString("hex");
    assert.equal(hex(""), "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");
    assert.equal(hex("abc"), "4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45");
    // Not SHA3-256, whose padding differs.
    assert.notEqual(hex("abc"), createHash("sha3-256").update("abc").digest("hex"));
});

test("EVM: EIP-55 vectors, and every single-letter case change of four of them is refused", () =>
{
    const evm = ["0x52908400098527886E0F7030069857D2E4169EE7", "0x8617E340B3D01FA5F11F306F4090FD50E238070D",
        "0xde709f2102306220921060314715629080e2fb77", "0x27b1fdb04752bbc536007a920d24acb045561c26",
        "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed", "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359",
        "0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB", "0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb"];

    for(const address of evm)
    {
        assert.equal(good(1, address), address);
    }

    for(let v = 4; v < 8; ++v)
    {
        for(let i = 2; i < 42; ++i)
        {
            const c = evm[v][i];
            const flipped = c >= "a" && c <= "f" ? c.toUpperCase() : c >= "A" && c <= "F" ? c.toLowerCase() : null;

            if(flipped)
            {
                bad(1, evm[v].slice(0, i) + flipped + evm[v].slice(i + 1));
            }
        }
    }

    bad(1, "0x1234");
    bad(1, "0X52908400098527886E0F7030069857D2E4169EE7");
    bad(1, "0x52908400098527886E0F7030069857D2E4169EEZ");
});

test("BTC: BIP-173 / BIP-350 mainnet vectors, Base58Check, format labels", () =>
{
    const btc = ["BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4", "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
        "bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3",
        "bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0", "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa",
        "3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy", "1111111111111111111114oLvT2"];
    const kinds = ["N. SegWit", "N. SegWit", "N. SegWit", "Taproot", "Legacy", "P2SH", "Legacy"];

    btc.forEach((address, i) =>
    {
        assert.equal(good(0, address), address);
        assert.equal(addresses.bitcoinKind(address), kinds[i]);
    });

    // Witness versions 2-16 are valid bech32m but unused by wallets; then a bad checksum.
    for(const address of ["BC1SW50QGDZ25J", "bc1zw508d6qejxtdg4y5r3zarvaryvaxxpcs", "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5"])
    {
        bad(0, address);
    }

    for(const address of ["tc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vq5zuyut",
        "bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqh2y7hd",
        "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kemeawh",
        "bc1p38j9r5y49hruaue7wxjce0updqjuyyx0kh56v8s25huc6995vvpql3jow4",
        "BC130XLXVLHEMJA6C4DQV22UAPCTQUPFHLXM9H8Z3K2E72Q4K9HCZ7VQ7ZWS8R", "bc1pw5dgrnzv",
        "BC1QR508D6QEJXTDG4Y5R3ZARVARYV98GJ9P", "bc1gmk9yu", "bC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4",
        "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb", "3J98t1WpEZ73CNmQviecrnyiWrnqRhWNL0"])
    {
        bad(0, address);
    }

    // The console's error texts.
    assert.deepEqual(addresses.validateAddress(0, "bc1zw508d6qejxtdg4y5r3zarvaryvaxxpcs"), { ok: false, error: "Use bc1q or bc1p" });
    assert.deepEqual(addresses.validateAddress(0, "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb"), { ok: false, error: "BTC checksum mismatch" });
    assert.deepEqual(addresses.validateAddress(0, "bC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4"), { ok: false, error: "BTC cannot mix case" });
});

test("SOL, SUI, APT: lengths, hex digits, APT padding", () =>
{
    good(2, "11111111111111111111111111111111");
    good(2, "So11111111111111111111111111111111111111112");
    bad(2, "1111111111111111111111111111111");
    bad(2, "111111111111111111111111111111111");
    bad(2, "So11111111111111111111111111111111111111110");

    const full = "0x" + "a".repeat(64);
    good(3, full);
    assert.equal(good(4, full), full);
    assert.equal(good(4, "0x1"), "0x" + "0".repeat(63) + "1");
    bad(3, "0x1");
    bad(4, "0x");
    bad(4, "0xg");
    assert.equal(good(4, "0xAb"), "0x" + "0".repeat(62) + "Ab");

    for(let n = 0; n < 5; ++n)
    {
        bad(n, "");
        bad(n, "a".repeat(100));
    }
});

test("non-ASCII look-alikes and spaces are refused before any case folding", () =>
{
    // U+212A KELVIN SIGN lowercases to "k", which is in the bech32 alphabet.
    const kelvin = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4".replace("k", "K");
    bad(0, kelvin);
    bad(1, " 0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed");
    bad(2, "So1111111111111111111111111111111111111111 2");
});

test("names: the stored rule, and what the handheld's keyboard can type", () =>
{
    assert.ok(addresses.nameValid("Twenty characters!!!"));
    assert.ok(! addresses.nameValid("Twenty-one characters"));
    assert.ok(! addresses.nameValid("   "));
    assert.ok(! addresses.nameValid(""));
    assert.ok(! addresses.nameValid("Café"));
    assert.ok(addresses.nameTypable("Bob's wallet_2.0-x"));
    assert.ok(! addresses.nameTypable("Main & spare"));
    assert.ok(! addresses.nameTypable(" Leading space"));
});

test("explorer links: the console's labels and URLs, each fitting a version 5 QR Code at level L", () =>
{
    const address = ["bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4", "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed",
        "So11111111111111111111111111111111111111112", "0x" + "a".repeat(64), "0x" + "b".repeat(64)];
    const expected = [
        ["", "https://blockstream.info/address/"],
        ["", "https://etherscan.io/address/", "https://basescan.org/address/", "https://arbiscan.io/address/",
            "https://robinhoodchain.blockscout.com/address/", "https://bscscan.com/address/"],
        ["", "https://solscan.io/account/", "https://explorer.solana.com/address/"],
        ["", "https://suiscan.xyz/mainnet/account/", "https://suivision.xyz/account/"],
        ["", "https://explorer.aptoslabs.com/account/"],
    ];

    for(let n = 0; n < 5; ++n)
    {
        const choices = addresses.qrChoices(n, address[n]);
        assert.deepEqual(choices.map((choice) => choice.payload), expected[n].map((prefix) => prefix + address[n]));
        assert.equal(choices[0].label, "Address");

        for(const choice of choices)
        {
            assert.ok(choice.payload.length <= 105);
            assert.ok(encodeBinary(new TextEncoder().encode(choice.payload), 0, 3, 5, -1, false));
        }
    }

    assert.deepEqual(addresses.qrChoices(1, "").length, 0);
});

test("dates: leap years, the 2000-2099 range, the 30-day boundary", () =>
{
    assert.equal(addresses.dayFromYmd(2000, 1, 1), 1);
    assert.ok(addresses.dayFromYmd(2024, 2, 29));
    assert.equal(addresses.dayFromYmd(2025, 2, 29), 0);
    assert.equal(addresses.dayFromYmd(2100, 1, 1), 0);
    assert.equal(addresses.dayFromYmd(2099, 12, 31), addresses.lastDay);
    assert.equal(addresses.dayToIso(addresses.lastDay), "2099-12-31");
    assert.equal(addresses.dayToIso(0), null);

    for(let day = 1; day <= addresses.lastDay; day += 97)
    {
        const [y, m, d] = addresses.dayToIso(day)!.split("-").map(Number);
        assert.equal(addresses.dayFromYmd(y, m, d), day);
    }

    const stored = addresses.dayFromYmd(2026, 10, 28);
    assert.equal(addresses.ageDays(addresses.dayFromYmd(2026, 11, 27), stored), 30);
    assert.equal(addresses.ageDays(addresses.dayFromYmd(2026, 11, 28), stored), 31);
    assert.equal(addresses.ageDays(0, stored), -1);
    assert.equal(addresses.ageDays(stored - 1, stored), -1);
    assert.equal(addresses.dayFromDate(new Date(2026, 11, 5, 23, 59)), addresses.dayFromYmd(2026, 12, 5));
});
