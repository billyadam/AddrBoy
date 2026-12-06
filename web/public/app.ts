// AddrBoy web: the page. Talks to the local server (web/server/app.ts), which reads and writes
// the save file; the page shows the wallets and checks addresses while you type.

import * as addresses from "./addresses.js";
import { encodeBinary } from "./qr.js";

// ---- Server API ----

type StoreState = "missing" | "invalid" | "incompatible" | "damaged" | "ready";

interface AddressView
{
    network: number;
    address: string;
    kind: string | null;
    stored: string | null;
    checked: string | null;
    checkedAge: number;
}

interface WalletView
{
    index: number;
    name: string;
    type: number;
    addresses: Array<AddressView | null>;
    recheck: boolean;
}

interface BookView
{
    revision: string;
    today: string | null;
    sort: addresses.SortMode;
    theme: string;
    count: number;
    max: number;
    wallets: WalletView[];
}

interface StatusResponse
{
    state: StoreState;
    file: string;
    size: number | null;
    book?: BookView;
    added?: number;
}

class ApiError extends Error
{
    status: number;
    code: string;

    constructor(status: number, body: Record<string, unknown>)
    {
        super(typeof body.message === "string" ? body.message : `Error ${status}`);
        this.status = status;
        this.code = typeof body.error === "string" ? body.error : "error";
    }
}

async function call<T>(route: string, body?: Record<string, unknown>): Promise<T>
{
    const response = await fetch(route, body === undefined ? { cache: "no-store" } : {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
    });

    const json = await response.json().catch(() => ({}));

    if(! response.ok)
    {
        throw new ApiError(response.status, json);
    }

    return json as T;
}

// ---- Elements ----

function element<T extends HTMLElement>(id: string): T
{
    const found = document.getElementById(id);

    if(! found)
    {
        throw new Error(`#${id} missing`);
    }

    return found as T;
}

const screens = {
    message: element("screen-message"),
    book: element("screen-book"),
};

const ui = {
    favicon: element<HTMLLinkElement>("favicon"),
    headerLogo: element<HTMLImageElement>("header-logo"),
    themeName: element("theme-name"),
    themeSelect: element<HTMLSelectElement>("theme-select"),
    headerDate: element("header-date"),
    headerFile: element("header-file"),
    messageTitle: element("message-title"),
    messageText: element("message-text"),
    messageFile: element("message-file"),
    messageRetry: element<HTMLButtonElement>("message-retry"),
    addButton: element<HTMLButtonElement>("add-button"),
    filters: element("filters"),
    sortSelect: element<HTMLSelectElement>("sort-select"),
    list: element<HTMLOListElement>("wallet-list"),
    emptyList: element("empty-list"),
    rowTemplate: element<HTMLTemplateElement>("row-template"),
    addressTemplate: element<HTMLTemplateElement>("address-template"),
    detailEmpty: element("detail-empty"),
    detailBody: element("detail-body"),
    detailType: element("detail-type"),
    detailName: element("detail-name"),
    detailRecheck: element("detail-recheck"),
    detailAddresses: element<HTMLUListElement>("detail-addresses"),
    editButton: element<HTMLButtonElement>("edit-button"),
    deleteButton: element<HTMLButtonElement>("delete-button"),
    footerCount: element("footer-count"),
    footerFile: element("footer-file"),
    footerStatus: element("footer-status"),
    editDialog: element<HTMLDialogElement>("edit-dialog"),
    editForm: element<HTMLFormElement>("edit-form"),
    editTitle: element("edit-title"),
    inputName: element<HTMLInputElement>("input-name"),
    inputType: element<HTMLSelectElement>("input-type"),
    addressFields: element("address-fields"),
    editError: element("edit-error"),
    editCancel: element<HTMLButtonElement>("edit-cancel"),
    editSubmit: element<HTMLButtonElement>("edit-submit"),
    deleteDialog: element<HTMLDialogElement>("delete-dialog"),
    deleteForm: element<HTMLFormElement>("delete-form"),
    deleteTitle: element("delete-title"),
    deleteError: element("delete-error"),
    deleteCancel: element<HTMLButtonElement>("delete-cancel"),
    deleteSubmit: element<HTMLButtonElement>("delete-submit"),
    qrDialog: element<HTMLDialogElement>("qr-dialog"),
    qrTitle: element("qr-title"),
    qrChoices: element("qr-choices"),
    qrCode: element("qr-code"),
    qrNote: element("qr-note"),
    qrPayload: element("qr-payload"),
    qrOpen: element<HTMLAnchorElement>("qr-open"),
};

// ---- State ----

let status: StatusResponse | null = null;
let view: BookView | null = null;
let statusVersion = 0;                 // prevents an older poll replacing a newer save response
let refreshSequence = 0;
let filter = 0;                         // 0 all, else type + 1 (this page only; not saved)
let selected: { index: number; name: string } | null = null;
const walletsChangedMessage = "Wallets changed. Please select the wallet again.";

// CSS identifiers are independent of the indices stored in the handheld's save.
const themeIds = new Map([
    ["Field Guide", "field-guide"],
    ["Net Link", "net-link"],
    ["Pocket LCD", "pocket-lcd"],
    ["Phosphor", "phosphor"],
]);

function applyTheme(name?: string): void
{
    const theme = name && themeIds.has(name) ? name : "Field Guide";
    const id = themeIds.get(theme)!;
    document.documentElement.dataset.theme = id;
    ui.themeName.textContent = theme;
    ui.themeSelect.value = theme;
    const icon = id === "field-guide" ? "/favicon.svg" : `/favicon-${id}.svg`;

    if(ui.favicon.getAttribute("href") !== icon)
    {
        ui.favicon.setAttribute("href", icon);
        ui.headerLogo.src = icon;
    }
}

function showScreen(name: keyof typeof screens): void
{
    for(const [key, screen] of Object.entries(screens))
    {
        screen.hidden = key !== name;
    }
}

function setFooterStatus(text: string): void
{
    ui.footerStatus.textContent = text;
}

function selectedWallet(): WalletView | null
{
    if(! view || ! selected)
    {
        return null;
    }

    const found = view.wallets.find((wallet) => wallet.index === selected!.index);
    return found && found.name === selected.name ? found : null;
}

// The address in groups of four, as on the receive screen.
function groupAddress(address: string): string
{
    return address.replace(/(.{4})(?=.)/g, "$1 ");
}

function shortAddress(address: string): string
{
    return ".." + address.slice(-4);
}

// ---- Screens ----

// own: the response to this page's own change, so a new revision isn't news.
function applyStatus(next: StatusResponse, own = false): void
{
    ++statusVersion;
    status = next;
    applyTheme(next.book?.theme);
    ui.messageFile.textContent = next.file;
    ui.headerFile.textContent = next.file;
    ui.messageRetry.hidden = true;

    if(next.state === "ready" && next.book)
    {
        applyView(next.book, own);
        showScreen("book");
        return;
    }

    view = null;
    selected = null;
    closeDialogs();
    showMessage(next.state);
}

function showMessage(state: StoreState): void
{
    const messages: Record<string, [string, string]> = {
        missing: ["Save file not found",
                  "There's no file at SRM_PATH (web/.env). Copy the save from your handheld there, or fix the path and restart the server."],
        invalid: ["Not a save file",
                  "The file at SRM_PATH isn't a GBA save (it must be at least 32 KB) or can't be read."],
        incompatible: ["Old save format",
                       "This save is from an older AddrBoy build (format 3). It was left unchanged. Back it up and create a new address book on the handheld."],
        damaged: ["Save not recognized",
                  "The file isn't an AddrBoy save, or it's damaged. It was left unchanged. Check SRM_PATH, or restore a backup."],
    };

    const [title, text] = messages[state] ?? ["Loading...", ""];
    ui.messageTitle.textContent = title;
    ui.messageText.textContent = text;
    ui.messageRetry.hidden = false;
    showScreen("message");
}

function applyView(next: BookView, own: boolean): void
{
    const previousRevision = view?.revision;
    view = next;
    ui.sortSelect.value = next.sort;
    ui.addButton.disabled = next.count >= next.max;
    ui.headerDate.textContent = next.today ?? "date unknown";
    ui.footerCount.textContent = `${next.count} / ${next.max} wallets`;
    ui.footerFile.textContent = `${status?.file ?? ""} · theme ${next.theme}`;

    if(previousRevision && previousRevision !== next.revision && ! own)
    {
        // A dialog could otherwise act on (or show) a wallet that changed under it.
        const hadDialog = [ui.editDialog, ui.deleteDialog, ui.qrDialog].some((dialog) => dialog.open);

        if(hadDialog)
        {
            closeDialogs();
            setFooterStatus(walletsChangedMessage);
        }
        else
        {
            setFooterStatus("Updated from the file");
        }
    }

    if(selected && ! selectedWallet())
    {
        selected = null;
    }

    renderFilters();
    renderList();
    renderDetail();
}

function renderFilters(): void
{
    if(! view)
    {
        return;
    }

    const buttons = addresses.filterNames.map((name, i) =>
    {
        const count = i ? view!.wallets.filter((wallet) => wallet.type === i - 1).length : view!.wallets.length;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "filter" + (i === filter ? " active" : "");
        button.textContent = `${name} ${count}`;
        button.setAttribute("aria-pressed", String(i === filter));
        button.addEventListener("click", () =>
        {
            filter = i;
            renderFilters();
            renderList();
        });
        return button;
    });

    ui.filters.replaceChildren(...buttons);
}

function renderList(): void
{
    if(! view)
    {
        return;
    }

    const custom = view.sort === "custom";
    const revision = view.revision;
    const shown = view.wallets.filter((wallet) => ! filter || wallet.type === filter - 1);

    const rows = shown.map((wallet) =>
    {
        const row = ui.rowTemplate.content.firstElementChild!.cloneNode(true) as HTMLLIElement;
        const select = row.querySelector(".row-select") as HTMLButtonElement;
        const badge = row.querySelector(".type-badge") as HTMLElement;
        badge.textContent = addresses.filterNames[wallet.type + 1];
        badge.title = addresses.typeNames[wallet.type];
        badge.dataset.type = String(wallet.type);
        (row.querySelector(".row-name") as HTMLElement).textContent = wallet.name;

        const chips = wallet.addresses.flatMap((address) => address
            ? [`${addresses.tickers[address.network]} ${shortAddress(address.address)}`] : []);
        (row.querySelector(".row-chips") as HTMLElement).textContent = chips.length ? chips.join(" · ") : "No addresses";
        (row.querySelector(".row-flag") as HTMLElement).hidden = ! wallet.recheck;

        row.classList.toggle("selected", wallet.index === selected?.index);
        select.setAttribute("aria-current", String(wallet.index === selected?.index));
        select.addEventListener("click", () =>
        {
            selected = { index: wallet.index, name: wallet.name };
            renderList();
            renderDetail();
        });

        // Move swaps neighbors in the stored order, which is the shown order in Custom.
        const position = view!.wallets.indexOf(wallet);
        const up = row.querySelector(".move-up") as HTMLButtonElement;
        const down = row.querySelector(".move-down") as HTMLButtonElement;
        up.hidden = down.hidden = ! custom || filter !== 0;
        up.disabled = position === 0;
        down.disabled = position === view!.wallets.length - 1;
        up.addEventListener("click", () => change("/api/wallets/move", { index: wallet.index, direction: -1 }, revision));
        down.addEventListener("click", () => change("/api/wallets/move", { index: wallet.index, direction: 1 }, revision));
        return row;
    });

    ui.list.replaceChildren(...rows);
    ui.emptyList.hidden = shown.length > 0;
    ui.emptyList.textContent = view.wallets.length
        ? `No ${addresses.filterNames[filter]} wallets.`
        : "No wallets yet. Add one with + New wallet.";
}

function renderDetail(): void
{
    const wallet = selectedWallet();
    ui.detailEmpty.hidden = !! wallet;
    ui.detailBody.hidden = ! wallet;

    if(! wallet)
    {
        ui.detailAddresses.replaceChildren();
        return;
    }

    ui.detailName.textContent = wallet.name;
    ui.detailType.textContent = addresses.typeNames[wallet.type];
    ui.detailType.dataset.type = String(wallet.type);
    ui.detailRecheck.hidden = ! wallet.recheck;
    ui.detailRecheck.textContent = `Check the deposit addresses with the exchange again: one was last checked more than ${addresses.recheckDays} days ago, or its check date is unknown. Mark it checked on the handheld (SELECT on Choose QR).`;

    const items = wallet.addresses.flatMap((address) =>
    {
        if(! address)
        {
            return [];
        }

        const item = ui.addressTemplate.content.firstElementChild!.cloneNode(true) as HTMLLIElement;
        (item.querySelector(".ticker") as HTMLElement).textContent = addresses.tickers[address.network];
        (item.querySelector(".address-network") as HTMLElement).textContent = addresses.networkNames[address.network];
        (item.querySelector(".address-kind") as HTMLElement).textContent = address.kind ?? "";
        (item.querySelector(".address-text") as HTMLElement).textContent = groupAddress(address.address);

        const age = address.checkedAge >= 0 ? ` (${address.checkedAge} d ago)` : "";
        (item.querySelector(".address-dates") as HTMLElement).textContent =
            `Stored ${address.stored ?? "unknown"} · Checked ${address.checked ?? "unknown"}${address.checked ? age : ""}`;

        const copy = item.querySelector(".copy") as HTMLButtonElement;
        copy.addEventListener("click", () => copyText(copy, address.address));
        (item.querySelector(".qr-button") as HTMLButtonElement).addEventListener("click", () => openQr(wallet, address));
        return [item];
    });

    if(! items.length)
    {
        const empty = document.createElement("li");
        empty.className = "dim";
        empty.textContent = "No addresses. Add some with Edit.";
        items.push(empty);
    }

    ui.detailAddresses.replaceChildren(...items);
}

async function copyText(button: HTMLButtonElement, text: string): Promise<void>
{
    try
    {
        await navigator.clipboard.writeText(text);
        button.classList.add("copied");
        setFooterStatus("Address copied");
        setTimeout(() => button.classList.remove("copied"), 700);
    }
    catch
    {
        setFooterStatus("Couldn't copy: select the address instead");
    }
}

// ---- Refresh ----

async function refreshStatus(): Promise<void>
{
    const version = statusVersion;
    const sequence = ++refreshSequence;

    try
    {
        const next = await call<StatusResponse>("/api/status");

        if(version === statusVersion && sequence === refreshSequence)
        {
            applyStatus(next);
        }
    }
    catch
    {
        if(version !== statusVersion || sequence !== refreshSequence)
        {
            return;
        }

        ++statusVersion;
        view = null;
        closeDialogs();
        ui.messageTitle.textContent = "Can't reach the server";
        ui.messageText.textContent = "Start it with npm start (in the web folder), then check again.";
        ui.messageRetry.hidden = false;
        showScreen("message");
    }
}

function handleError(error: unknown, showIn?: HTMLElement): void
{
    if(error instanceof ApiError)
    {
        if(error.code === "stale" || error.code === "file_changed" || error.code === "not_ready")
        {
            closeDialogs();
            setFooterStatus(walletsChangedMessage);
            refreshStatus();
            return;
        }

        if(showIn)
        {
            showIn.textContent = error.message;
        }
        else
        {
            setFooterStatus(error.message);
        }

        return;
    }

    if(showIn)
    {
        showIn.textContent = "Can't reach the server.";
    }
    else
    {
        setFooterStatus("Can't reach the server");
    }
}

ui.messageRetry.addEventListener("click", () => refreshStatus());

// ---- Changes ----

async function change(route: string, body: Record<string, unknown>, revision: string, errorIn?: HTMLElement): Promise<StatusResponse | null>
{
    if(! view)
    {
        return null;
    }

    if(view.revision !== revision)
    {
        closeDialogs();
        setFooterStatus(walletsChangedMessage);
        return null;
    }

    setFooterStatus("Saving...");

    try
    {
        const result = await call<StatusResponse>(route, { ...body, revision });

        // A delayed save must not replace a newer synced book or reopen an unusable save.
        if(! view || view.revision !== revision)
        {
            return null;
        }

        applyStatus(result, true);
        setFooterStatus("Saved to file");
        return result;
    }
    catch(error)
    {
        setFooterStatus("");
        handleError(error, errorIn);
        return null;
    }
}

ui.sortSelect.addEventListener("change", () =>
{
    if(view)
    {
        change("/api/settings/sort", { sort: ui.sortSelect.value }, view.revision);
    }
});

ui.themeSelect.addEventListener("change", async () =>
{
    if(! view || ui.themeSelect.disabled)
    {
        return;
    }

    const revision = view.revision;
    const theme = ui.themeSelect.value;
    ui.themeSelect.disabled = true;

    try
    {
        // The page follows the saved theme, including when a write fails.
        await change("/api/settings/theme", { theme }, revision);
    }
    finally
    {
        ui.themeSelect.disabled = false;
        applyTheme(view?.theme);
    }
});

// ---- Dialogs ----

function closeDialogs(): void
{
    editTarget = null;
    deleteTarget = null;

    for(const dialog of [ui.editDialog, ui.deleteDialog, ui.qrDialog])
    {
        if(dialog.open)
        {
            dialog.close();
        }
    }
}

// New / edit: the fields for the five networks, each checked while typing.
interface EditTarget
{
    revision: string;
    wallet: WalletView | null;      // null: new wallet
}

let editTarget: EditTarget | null = null;
const addressInputs: HTMLInputElement[] = [];
const addressNotes: HTMLElement[] = [];

for(let i = 0; i < addresses.typeNames.length; ++i)
{
    const option = document.createElement("option");
    option.value = String(i);
    option.textContent = addresses.typeNames[i];
    ui.inputType.append(option);
}

for(let n = 0; n < addresses.networkCount; ++n)
{
    const label = document.createElement("label");
    label.className = "field address-field";

    const title = document.createElement("span");
    title.className = "address-field-title";
    const ticker = document.createElement("span");
    ticker.className = "ticker";
    ticker.textContent = addresses.tickers[n];
    title.append(ticker, ` ${addresses.networkNames[n]}`);

    const input = document.createElement("input");
    input.className = "input mono";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.placeholder = "None";
    input.maxLength = 120;      // spaces are removed before checking

    const note = document.createElement("small");
    note.className = "address-note";

    input.addEventListener("input", () => checkAddressField(n));
    label.append(title, input, note);
    ui.addressFields.append(label);
    addressInputs.push(input);
    addressNotes.push(note);
}

// The field's address with spaces removed (as pasted in groups of four, for example).
function addressValue(network: number): string
{
    return addressInputs[network].value.replace(/\s+/g, "");
}

function checkAddressField(network: number): boolean
{
    const text = addressValue(network);
    const note = addressNotes[network];
    const previous = editTarget?.wallet?.addresses[network]?.address ?? "";
    note.className = "address-note";

    if(! text)
    {
        note.textContent = previous ? "Will be removed" : "";
        note.classList.toggle("warn", !! previous);
        return true;
    }

    const result = addresses.validateAddress(network, text);

    if(! result.ok)
    {
        note.textContent = `${result.error} (${text.length}/${addresses.addressLimit(network)})`;
        note.classList.add("bad");
        return false;
    }

    const kind = network === 0 ? ` · ${addresses.bitcoinKind(result.address)}` : "";
    const padded = result.address !== text ? " · padded to 64 digits" : "";
    const changed = previous && previous !== result.address ? " · replaces the stored address" : previous ? " · unchanged" : "";
    note.textContent = `Valid${kind}${padded}${changed}`;
    note.classList.add("good");
    return true;
}

function openEdit(wallet: WalletView | null): void
{
    if(! view)
    {
        return;
    }

    editTarget = { revision: view.revision, wallet };
    ui.editTitle.textContent = wallet ? `Edit ${wallet.name}` : "New wallet";
    ui.inputName.value = wallet?.name ?? "";
    ui.inputType.value = String(wallet?.type ?? 0);
    ui.editError.textContent = "";
    ui.editSubmit.textContent = wallet ? "Save" : "Add";

    for(let n = 0; n < addresses.networkCount; ++n)
    {
        addressInputs[n].value = wallet?.addresses[n]?.address ?? "";
        checkAddressField(n);
    }

    ui.editDialog.showModal();
    ui.inputName.focus();
}

ui.addButton.addEventListener("click", () => openEdit(null));
ui.editButton.addEventListener("click", () => openEdit(selectedWallet()));
ui.editCancel.addEventListener("click", () => ui.editDialog.close());
ui.editDialog.addEventListener("close", () =>
{
    if(! ui.editDialog.open)
    {
        editTarget = null;
    }
});

ui.editForm.addEventListener("submit", async (event) =>
{
    event.preventDefault();
    const target = editTarget;

    if(! target || ! ui.editDialog.open)
    {
        return;
    }

    const valid = addressInputs.map((_, n) => checkAddressField(n)).every(Boolean);

    if(! valid)
    {
        ui.editError.textContent = "Fix the addresses marked in red, or clear them.";
        return;
    }

    const body: Record<string, unknown> = {
        name: ui.inputName.value,
        type: Number(ui.inputType.value),
        addresses: addressInputs.map((_, n) => addressValue(n)),
    };

    if(target.wallet)
    {
        body.index = target.wallet.index;
    }

    ui.editSubmit.disabled = true;
    ui.editError.textContent = "";

    try
    {
        const result = await change(target.wallet ? "/api/wallets/edit" : "/api/wallets/add", body, target.revision, ui.editError);

        if(result && editTarget === target)
        {
            const index = target.wallet ? target.wallet.index : result.added;
            const saved = result.book?.wallets.find((wallet) => wallet.index === index);
            selected = saved ? { index: saved.index, name: saved.name } : null;
            renderList();
            renderDetail();
            ui.editDialog.close();
        }
    }
    finally
    {
        ui.editSubmit.disabled = false;
    }
});

// Delete
let deleteTarget: { revision: string; wallet: WalletView } | null = null;

ui.deleteButton.addEventListener("click", () =>
{
    const wallet = selectedWallet();

    if(! view || ! wallet)
    {
        return;
    }

    deleteTarget = { revision: view.revision, wallet };
    ui.deleteTitle.textContent = `Delete ${wallet.name}?`;
    ui.deleteError.textContent = "";
    ui.deleteDialog.showModal();
    ui.deleteCancel.focus();
});

ui.deleteCancel.addEventListener("click", () => ui.deleteDialog.close());
ui.deleteDialog.addEventListener("close", () =>
{
    if(! ui.deleteDialog.open)
    {
        deleteTarget = null;
    }
});

ui.deleteForm.addEventListener("submit", async (event) =>
{
    event.preventDefault();
    const target = deleteTarget;

    if(! target || ! ui.deleteDialog.open)
    {
        return;
    }

    ui.deleteSubmit.disabled = true;

    try
    {
        if(await change("/api/wallets/delete", { index: target.wallet.index }, target.revision, ui.deleteError) && deleteTarget === target)
        {
            selected = null;
            renderList();
            renderDetail();
            ui.deleteDialog.close();
        }
    }
    finally
    {
        ui.deleteSubmit.disabled = false;
    }
});

// QR: the address itself, or one of the network's explorer pages (as Choose QR on the handheld).
function openQr(wallet: WalletView, address: AddressView): void
{
    const choices = addresses.qrChoices(address.network, address.address);
    ui.qrTitle.textContent = `${wallet.name} · ${addresses.tickers[address.network]}`;

    const show = (choice: number): void =>
    {
        const { label, payload } = choices[choice];
        ui.qrCode.replaceChildren(qrSvg(payload));
        ui.qrPayload.textContent = choice ? payload : groupAddress(payload);
        ui.qrNote.textContent = choice
            ? `Opens ${label} in a browser. Not for receiving funds.`
            : address.network === 1
                ? "The receiving address. Choose the EVM network in the sending wallet."
                : "The receiving address, exactly as saved.";
        ui.qrOpen.hidden = ! choice;
        ui.qrOpen.href = choice ? payload : "";

        for(const [i, button] of [...ui.qrChoices.children].entries())
        {
            button.classList.toggle("active", i === choice);
            button.setAttribute("aria-pressed", String(i === choice));
        }
    };

    ui.qrChoices.replaceChildren(...choices.map((choice, i) =>
    {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "filter";
        button.textContent = choice.label;
        button.addEventListener("click", () => show(i));
        return button;
    }));

    show(0);
    ui.qrDialog.showModal();
}

// QR Code as an SVG: byte mode, level L, as the handheld; black on white with a 4-module quiet zone.
function qrSvg(text: string): SVGSVGElement | Text
{
    const qr = encodeBinary(new TextEncoder().encode(text), 0, 1, 10, -1, false);

    if(! qr)
    {
        return document.createTextNode("Too long for a QR Code.");
    }

    const ns = "http://www.w3.org/2000/svg";
    const side = qr.size + 8;
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", `0 0 ${side} ${side}`);
    svg.setAttribute("shape-rendering", "crispEdges");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "QR Code");

    const background = document.createElementNS(ns, "rect");
    background.setAttribute("width", String(side));
    background.setAttribute("height", String(side));
    background.setAttribute("fill", "#ffffff");

    let d = "";

    for(let y = 0; y < qr.size; ++y)
    {
        for(let x = 0; x < qr.size; ++x)
        {
            if(qr.module(x, y))
            {
                d += `M${x + 4} ${y + 4}h1v1h-1z`;
            }
        }
    }

    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", "#000000");
    svg.append(background, path);
    return svg;
}

// ---- Start ----

// Notices a synced file.
setInterval(() =>
{
    if(! ui.editDialog.open && ! ui.deleteDialog.open)
    {
        refreshStatus();
    }
}, 10 * 1000);

document.addEventListener("visibilitychange", () =>
{
    if(document.visibilityState === "visible")
    {
        refreshStatus();
    }
});

showScreen("message");
refreshStatus();
