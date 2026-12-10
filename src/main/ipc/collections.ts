import { ipcMain } from "electron";
import {
    allValues,
    changeField,
    createField,
    createSite,
    deleteField,
    deleteSite,
    fieldChangePreview,
    fieldUsage,
    listFields,
    listSites,
    renameField,
    reorderFields,
    reorderSites,
    setCollectionValues,
    setFieldEverywhere,
    updateSite,
    FIELD_TYPES,
    type CollectionFieldType,
    type SiteInput,
} from "../db";
import { getCollectionFacts } from "../collectionFacts";
import { record } from "../undo";
import { folderLabel, plural, quote } from "./context";

// Collection fields, their values, the sites that show links, and the
// facts worked out from each collection's files. Every change is one undo
// step (a no-op or a refused change makes none).

const type = (t: unknown): CollectionFieldType => (FIELD_TYPES.includes(t as CollectionFieldType) ? (t as CollectionFieldType) : "text");
const ids = (v: unknown): number[] => (Array.isArray(v) ? v.filter((i): i is number => Number.isInteger(i)) : []);
const fieldName = (id: number) => quote(listFields().find((f) => f.id === id)?.name ?? "a field");
const siteName = (id: number) => quote(listSites().find((s) => s.id === id)?.name ?? "a site");
/** Only a change that went through gets a step. */
const ifOk = (label: string) => (r: { ok: boolean }) => (r.ok ? label : null);

export function registerCollectionsHandlers(): void {
    ipcMain.handle("collections:state", () => ({ fields: listFields(), sites: listSites(), values: allValues() }));
    ipcMain.handle("collections:facts", () => getCollectionFacts());

    // ── Fields ──
    ipcMain.handle("collections:create-field", (_e, input: { name: string; type: string; multi: boolean; everywhere: boolean }) => {
        const name = String(input?.name ?? "");
        return record(ifOk(`Made the field ${quote(name.trim())}`), () =>
            createField({ name, type: type(input?.type), multi: !!input?.multi, everywhere: !!input?.everywhere }),
        );
    });
    ipcMain.handle("collections:rename-field", (_e, id: number, name: string) => {
        const before = fieldName(id);
        return record(ifOk(`Renamed the field ${before} to ${quote(String(name).trim())}`), () =>
            renameField(id, String(name)),
        );
    });
    ipcMain.handle("collections:set-everywhere", (_e, id: number, on: boolean) => {
        record(`${on ? "Showed" : "Stopped showing"} ${fieldName(id)} on every collection`, () => setFieldEverywhere(id, !!on));
    });
    ipcMain.handle("collections:change-preview", (_e, id: number, t: string, multi: boolean) =>
        fieldChangePreview(id, type(t), !!multi),
    );
    ipcMain.handle("collections:change-field", (_e, id: number, t: string, multi: boolean) =>
        record(ifOk(`Changed the field ${fieldName(id)}`), () => changeField(id, type(t), !!multi)),
    );
    ipcMain.handle("collections:field-usage", (_e, id: number) => fieldUsage(id));
    ipcMain.handle("collections:delete-field", (_e, id: number) => {
        const used = fieldUsage(id);
        record(`Deleted the field ${fieldName(id)}${used ? ` (from ${plural(used, "collection")})` : ""}`, () =>
            deleteField(id),
        );
    });
    ipcMain.handle("collections:reorder-fields", (_e, order: unknown) => {
        record("Reordered the fields", () => reorderFields(ids(order)));
    });

    // ── Values ──
    ipcMain.handle("collections:set-values", (_e, path: string, fieldId: number, values: unknown) => {
        const list = Array.isArray(values) ? values.map((v) => String(v)) : [];
        const empty = list.every((v) => !v.trim());
        return record(
            ifOk(`${empty ? "Cleared" : "Set"} ${fieldName(fieldId)} on ${folderLabel(String(path))}`),
            () => setCollectionValues(String(path), fieldId, list),
        );
    });

    // ── Sites ──
    ipcMain.handle("collections:create-site", (_e, input: SiteInput) =>
        record(ifOk(`Made the site ${quote(String(input?.name ?? "").trim())}`), () => createSite(input)),
    );
    ipcMain.handle("collections:update-site", (_e, id: number, input: SiteInput) =>
        record(ifOk(`Changed the site ${siteName(id)}`), () => updateSite(id, input)),
    );
    ipcMain.handle("collections:delete-site", (_e, id: number) => {
        record(`Deleted the site ${siteName(id)}`, () => deleteSite(id));
    });
    ipcMain.handle("collections:reorder-sites", (_e, order: unknown) => {
        record("Reordered the sites", () => reorderSites(ids(order)));
    });
}
