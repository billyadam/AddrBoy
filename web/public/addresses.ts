// Networks, address checks, explorer links and dates, ported from the console's
// src/validation.cpp, src/explorers.cpp, src/dates.cpp and include/model.h.
//
// Used by the server (to check every change before it's written) and by the page (to check
// addresses while typing). No imports: it runs unchanged in Node and in the browser.

export const networkCount = 5;
export const maxWallets = 64;
export const nameLimit = 20;
export const addressCapacity = 67;      // 66 characters and the terminator

export const tickers = ["BTC", "EVM", "SOL", "SUI", "APT"] as const;
export const networkNames = ["Bitcoin", "ETH and L2s", "Solana", "Sui", "Aptos"] as const;
export const typeNames = ["Cold", "Hot", "Exchange", "External"] as const;
export const typeKeys = ["cold", "hot", "exchange", "external"] as const;
export const filterNames = ["ALL", "COLD", "HOT", "EXCH", "EXT"] as const;
export const themeNames = ["Field Guide", "Net Link", "Pocket LCD", "Phosphor"] as const;
export const sortModes = ["az", "za", "custom"] as const;

export type SortMode = typeof sortModes[number];

export const exchangeType = 2;
export const recheckDays = 30;          // the exchange reminder (src/screens.cpp)

export function addressLimit(network: number): number
{
    return network === 0 ? 62 : network === 1 ? 42 : network === 2 ? 44 : 66;
}

// ---- Hashes ----

const sha256K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number
{
    return (x >>> n) | (x << (32 - n));
}

// SHA-256 of a short message (at most 55 bytes: one block), as the console's sha256().
export function sha256(input: Uint8Array): Uint8Array
{
    if(input.length > 55)
    {
        throw new RangeError("sha256: at most 55 bytes");
    }

    const block = new Uint8Array(64);
    block.set(input);
    block[input.length] = 0x80;
    block[62] = (input.length >>> 5) & 0xFF;
    block[63] = (input.length << 3) & 0xFF;

    const w = new Uint32Array(64);

    for(let i = 0; i < 16; ++i)
    {
        w[i] = (block[i * 4] << 24) | (block[i * 4 + 1] << 16) | (block[i * 4 + 2] << 8) | block[i * 4 + 3];
    }

    for(let i = 16; i < 64; ++i)
    {
        const a = w[i - 15], b = w[i - 2];
        w[i] = w[i - 16] + (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) + w[i - 7] + (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10));
    }

    const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    let [a, b, c, d, e, f, g, v] = h;

    for(let i = 0; i < 64; ++i)
    {
        const t = (v + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + sha256K[i] + w[i]) >>> 0;
        const u = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
        v = g;
        g = f;
        f = e;
        e = (d + t) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (t + u) >>> 0;
    }

    const out = new Uint8Array(32);
    const result = [a, b, c, d, e, f, g, v].map((value, i) => (value + h[i]) >>> 0);

    for(let i = 0; i < 32; ++i)
    {
        out[i] = (result[i >> 2] >>> (24 - (i % 4) * 8)) & 0xFF;
    }

    return out;
}

const keccakRc = [
    0x1n, 0x8082n, 0x800000000000808an, 0x8000000080008000n, 0x808bn, 0x80000001n, 0x8000000080008081n,
    0x8000000000008009n, 0x8an, 0x88n, 0x80008009n, 0x8000000an, 0x8000808bn, 0x800000000000008bn,
    0x8000000000008089n, 0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n, 0x800an,
    0x800000008000000an, 0x8000000080008081n, 0x8000000000008080n, 0x80000001n, 0x8000000080008008n,
];
const keccakRotations = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
const mask64 = (1n << 64n) - 1n;

function rotl64(x: bigint, n: number): bigint
{
    return n ? ((x << BigInt(n)) | (x >> BigInt(64 - n))) & mask64 : x;
}

// Legacy Keccak-256 (domain byte 0x01, not SHA3-256's 0x06) of a message shorter than one block
// (136 bytes): EIP-55 hashes the 40 lowercase hex digits.
export function keccak256(input: Uint8Array): Uint8Array
{
    if(input.length >= 136)
    {
        throw new RangeError("keccak256: shorter than 136 bytes");
    }

    const block = new Uint8Array(136);
    block.set(input);
    block[input.length] ^= 0x01;
    block[135] ^= 0x80;

    const s = new Array<bigint>(25).fill(0n);

    for(let i = 0; i < 17; ++i)
    {
        let lane = 0n;

        for(let j = 7; j >= 0; --j)
        {
            lane = (lane << 8n) | BigInt(block[i * 8 + j]);
        }

        s[i] = lane;
    }

    for(const round of keccakRc)
    {
        const c = [0, 1, 2, 3, 4].map((x) => s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20]);
        const d = [0, 1, 2, 3, 4].map((x) => c[(x + 4) % 5] ^ rotl64(c[(x + 1) % 5], 1));
        const b = new Array<bigint>(25).fill(0n);

        for(let y = 0; y < 5; ++y)
        {
            for(let x = 0; x < 5; ++x)
            {
                const i = x + 5 * y;
                s[i] ^= d[x];
                b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl64(s[i], keccakRotations[i]);
            }
        }

        for(let y = 0; y < 5; ++y)
        {
            for(let x = 0; x < 5; ++x)
            {
                s[x + 5 * y] = b[x + 5 * y] ^ ((~b[(x + 1) % 5 + 5 * y] & mask64) & b[(x + 2) % 5 + 5 * y]);
            }
        }

        s[0] ^= round;
    }

    const out = new Uint8Array(32);

    for(let i = 0; i < 32; ++i)
    {
        out[i] = Number((s[i >> 3] >> BigInt((i % 8) * 8)) & 0xFFn);
    }

    return out;
}

// ---- Address formats ----

const base58Alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

// Decodes into at most 40 bytes, as the console does; null when invalid or longer.
export function base58Decode(input: string): Uint8Array | null
{
    const bytes = new Uint8Array(40);
    let leading = 0;

    while(input[leading] === "1")
    {
        ++leading;
    }

    for(const char of input)
    {
        const digit = base58Alphabet.indexOf(char);

        if(digit < 0)
        {
            return null;
        }

        let carry = digit;

        for(let j = 39; j >= 0; --j)
        {
            carry += bytes[j] * 58;
            bytes[j] = carry & 0xFF;
            carry >>>= 8;
        }

        if(carry)
        {
            return null;
        }
    }

    let start = 0;

    while(start < 40 && ! bytes[start])
    {
        ++start;
    }

    const length = leading + 40 - start;

    if(length > 40)
    {
        return null;
    }

    const out = new Uint8Array(length);
    out.set(bytes.subarray(start), leading);
    return out;
}

function polymod(chk: number, value: number): number
{
    const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
    const top = chk >>> 25;
    chk = (((chk & 0x1ffffff) << 5) ^ value) >>> 0;

    for(let i = 0; i < 5; ++i)
    {
        if((top >>> i) & 1)
        {
            chk = (chk ^ gen[i]) >>> 0;
        }
    }

    return chk;
}

function isUpper(c: string): boolean
{
    return c >= "A" && c <= "Z";
}

function isLower(c: string): boolean
{
    return c >= "a" && c <= "z";
}

function isBech32Prefix(input: string): boolean
{
    return input.slice(0, 2).toLowerCase() === "bc" && input[2] === "1";
}

// Mainnet Bitcoin: Native SegWit (bc1q, bech32, 20- or 32-byte program), Taproot (bc1p, bech32m,
// 32 bytes), Base58Check Legacy (1) and P2SH (3). Returns the console's error text, or null.
function bitcoin(input: string): string | null
{
    const length = input.length;

    if(isBech32Prefix(input))
    {
        if(length < 14)
        {
            return "BTC address too short";
        }

        if([...input].some(isUpper) && [...input].some(isLower))
        {
            return "BTC cannot mix case";
        }

        let check = 1;

        for(const v of [3, 3, 0, 2, 3])
        {
            check = polymod(check, v);
        }

        const alphabet = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
        const values: number[] = [];

        for(let i = 3; i < length; ++i)
        {
            const value = alphabet.indexOf(input[i].toLowerCase());

            if(value < 0)
            {
                return "Invalid bech32 character";
            }

            values.push(value);
            check = polymod(check, value);
        }

        const version = values[0];

        if(version > 1)
        {
            return "Use bc1q or bc1p";
        }

        if(check !== (version === 0 ? 1 : 0x2bc830a3))
        {
            return "BTC checksum mismatch";
        }

        let acc = 0, bits = 0, bytes = 0;

        for(let i = 1; i < length - 9; ++i)
        {
            acc = ((acc << 5) | values[i]) >>> 0;
            bits += 5;

            if(bits >= 8)
            {
                bits -= 8;
                ++bytes;
            }
        }

        if(bits >= 5 || ((acc << (8 - bits)) & 255))
        {
            return "Invalid witness padding";
        }

        if(version === 0 ? bytes !== 20 && bytes !== 32 : bytes !== 32)
        {
            return "Invalid witness length";
        }

        return null;
    }

    if(input[0] !== "1" && input[0] !== "3")
    {
        return "Use BTC mainnet address";
    }

    const bytes = base58Decode(input);

    if(! bytes || bytes.length !== 25 || (bytes[0] !== 0 && bytes[0] !== 5))
    {
        return "Invalid Base58 address";
    }

    const digest = sha256(sha256(bytes.subarray(0, 21)));
    return bytes.subarray(21).every((byte, i) => byte === digest[i]) ? null : "BTC checksum mismatch";
}

function isHex(c: string): boolean
{
    return /^[0-9a-fA-F]$/.test(c);
}

export type Validation = { ok: true; address: string } | { ok: false; error: string };

// validate_address(): the canonical address to store (APT padded to 64 digits), or the console's
// error text. Nothing is trimmed: the page removes spaces before calling this.
export function validateAddress(network: number, input: string): Validation
{
    const fail = (error: string): Validation => ({ ok: false, error });

    if(! Number.isInteger(network) || network < 0 || network >= networkCount)
    {
        return fail("Unknown network");
    }

    if(typeof input !== "string" || ! input.length)
    {
        return fail("Enter an address");
    }

    if(input.length > addressLimit(network))
    {
        return fail("Address too long");
    }

    // The console's keyboard only types ASCII letters and digits. Checking this first also keeps
    // toLowerCase() from mapping a look-alike (the Kelvin sign K, for one) onto a valid letter.
    if(! /^[\x21-\x7e]+$/.test(input))
    {
        return fail("Unexpected character (spaces or non-ASCII)");
    }

    const length = input.length;
    let canonical = input;

    if(network === 0)
    {
        const error = bitcoin(input);

        if(error)
        {
            return fail(error);
        }
    }
    else if(network === 2)
    {
        const decoded = length < 32 ? null : base58Decode(input);

        if(! decoded || decoded.length !== 32)
        {
            return fail("SOL needs 32 decoded bytes");
        }
    }
    else
    {
        if(length < 3 || input[0] !== "0" || input[1] !== "x")
        {
            return fail("Address must start with 0x");
        }

        if(network === 1 && length !== 42)
        {
            return fail("EVM needs 40 hex digits");
        }

        if(network === 3 && length !== 66)
        {
            return fail("SUI needs 64 hex digits");
        }

        let low = false, upper = false;

        for(let i = 2; i < length; ++i)
        {
            if(! isHex(input[i]))
            {
                return fail("Only hexadecimal digits");
            }

            low ||= input[i] >= "a" && input[i] <= "f";
            upper ||= input[i] >= "A" && input[i] <= "F";
        }

        if(network === 1 && low && upper)
        {
            const normalized = input.slice(2).toLowerCase();
            const digest = keccak256(new TextEncoder().encode(normalized));

            for(let i = 0; i < 40; ++i)
            {
                if(normalized[i] >= "a" && normalized[i] <= "f")
                {
                    const nibble = (digest[i >> 1] >> (i % 2 ? 0 : 4)) & 15;
                    const upperDigit = input[i + 2] >= "A" && input[i + 2] <= "F";

                    if(upperDigit !== (nibble >= 8))
                    {
                        return fail("EIP-55 checksum mismatch");
                    }
                }
            }
        }

        if(network === 4 && length < 66)
        {
            canonical = "0x" + input.slice(2).padStart(64, "0");
        }
    }

    return { ok: true, address: canonical };
}

// "N. SegWit" (bc1q), "Taproot" (bc1p), "P2SH" (3...) or "Legacy" (1...), for a valid BTC address.
export function bitcoinKind(address: string): string
{
    if(isBech32Prefix(address))
    {
        return address[3]?.toLowerCase() === "p" ? "Taproot" : "N. SegWit";
    }

    return address[0] === "3" ? "P2SH" : "Legacy";
}

// valid_wallet()'s rule for a stored name: 1-20 printable ASCII characters, not only spaces.
export function nameValid(name: string): boolean
{
    return typeof name === "string" && name.length >= 1 && name.length <= nameLimit &&
           /^[\x20-\x7e]+$/.test(name) && /[^ ]/.test(name);
}

// A name the console's keyboard can type (keyboard_char() plus R's space, not first): the web
// interface only writes these, so every name stays editable on the handheld.
export function nameTypable(name: string): boolean
{
    return nameValid(name) && /^[A-Za-z0-9\-._'][A-Za-z0-9\-._' ]*$/.test(name);
}

// ---- Explorers (src/explorers.cpp) ----

export const qrPayloadCapacity = 128;

const explorerChoices: Array<Array<[string, string]>> = [
    [["Address", ""], ["Blockstream", "https://blockstream.info/address/"]],
    [["Address", ""], ["Etherscan", "https://etherscan.io/address/"], ["Basescan", "https://basescan.org/address/"],
        ["Arbiscan", "https://arbiscan.io/address/"], ["Robinhood Chain", "https://robinhoodchain.blockscout.com/address/"],
        ["BscScan", "https://bscscan.com/address/"]],
    [["Address", ""], ["Solscan", "https://solscan.io/account/"], ["Solana Explorer", "https://explorer.solana.com/address/"]],
    [["Address", ""], ["Suiscan", "https://suiscan.xyz/mainnet/account/"], ["SuiVision", "https://suivision.xyz/account/"]],
    [["Address", ""], ["Aptos Explorer", "https://explorer.aptoslabs.com/account/"]],
];

export interface QrChoice
{
    label: string;
    payload: string;    // the address itself (choice 0) or an explorer URL
}

// Choice 0 is always the unchanged receiving address; the others are explorer URLs.
export function qrChoices(network: number, address: string): QrChoice[]
{
    if(! address || ! explorerChoices[network])
    {
        return [];
    }

    return explorerChoices[network]
        .map(([label, prefix]) => ({ label, payload: prefix + address }))
        .filter((choice) => choice.payload.length < qrPayloadCapacity);
}

// ---- Dates (src/dates.cpp): day 1 is 2000-01-01, 0 is unknown ----

export const lastDay = 36525;   // 2099-12-31

function leap(year: number): boolean
{
    return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function monthDays(year: number, month: number): number
{
    return [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] + (month === 2 && leap(year) ? 1 : 0);
}

export function dayFromYmd(year: number, month: number, day: number): number
{
    if(! Number.isInteger(year) || ! Number.isInteger(month) || ! Number.isInteger(day) ||
       year < 2000 || year > 2099 || month < 1 || month > 12 || day < 1 || day > monthDays(year, month))
    {
        return 0;
    }

    let value = 1;

    for(let y = 2000; y < year; ++y)
    {
        value += leap(y) ? 366 : 365;
    }

    for(let m = 1; m < month; ++m)
    {
        value += monthDays(year, m);
    }

    return value + day - 1;
}

// "YYYY-MM-DD", or null for 0 / out of range.
export function dayToIso(value: number): string | null
{
    if(! Number.isInteger(value) || value < 1 || value > lastDay)
    {
        return null;
    }

    let remaining = value - 1;
    let year = 2000;

    while(remaining >= (leap(year) ? 366 : 365))
    {
        remaining -= leap(year) ? 366 : 365;
        ++year;
    }

    let month = 1;

    while(remaining >= monthDays(year, month))
    {
        remaining -= monthDays(year, month);
        ++month;
    }

    return `${year}-${String(month).padStart(2, "0")}-${String(remaining + 1).padStart(2, "0")}`;
}

// The local calendar date of a JavaScript Date as a day number (0 outside 2000-2099).
export function dayFromDate(date: Date): number
{
    return dayFromYmd(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

// -1 when either date is unknown or the saved date is in the future.
export function ageDays(today: number, then: number): number
{
    return ! today || ! then || today > lastDay || then > lastDay || then > today ? -1 : today - then;
}
