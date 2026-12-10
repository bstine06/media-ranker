// Collection field values: reading dates as typed, links and the sites that
// show them, and a text value's words. Plain logic with no imports, shared by
// the screen and the main process (main/db/collectionFields.ts reads it too).

// ── Dates ───────────────────────────────────────────────────────────────────
// Stored and shown as partial ISO: yyyy, yyyy-mm or yyyy-mm-dd, so they sort
// as text. Typed in nearly any common way; an all-numbers date that could
// go either way is month/day.

const MONTHS = [
    ["jan", "january"],
    ["feb", "february"],
    ["mar", "march"],
    ["apr", "april"],
    ["may"],
    ["jun", "june"],
    ["jul", "july"],
    ["aug", "august"],
    ["sep", "sept", "september"],
    ["oct", "october"],
    ["nov", "november"],
    ["dec", "december"],
];

function monthOf(word: string): number | null {
    const w = word.toLowerCase().replace(/\.$/, "");
    const i = MONTHS.findIndex((names) => names.includes(w));
    return i < 0 ? null : i + 1;
}

const pad = (n: number) => String(n).padStart(2, "0");

function daysIn(year: number, month: number): number {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** A partial date from its parts, checked (null: no such date). */
function partial(year: number, month?: number | null, day?: number | null): string | null {
    if (!Number.isInteger(year) || year < 1000 || year > 9999) return null;
    if (month == null) return String(year);
    if (!Number.isInteger(month) || month < 1 || month > 12) return null;
    if (day == null) return `${year}-${pad(month)}`;
    if (!Number.isInteger(day) || day < 1 || day > daysIn(year, month)) return null;
    return `${year}-${pad(month)}-${pad(day)}`;
}

/** A two-digit year as a full one (30 and under: 2000s, else 1900s). */
const fullYear = (y: string) => (y.length === 2 ? (Number(y) <= 30 ? 2000 + Number(y) : 1900 + Number(y)) : Number(y));

export type DateRead = { value: string } | { error: string };

/** A typed date as partial ISO. "2016", "Mar 2016", "March 14 2016",
 *  "3/14/2016", "2016-03-14", "14 Mar 2016", "14/3/2016" (a first number
 *  over 12 can only be the day)… */
export function parseDate(input: string): DateRead {
    const s = input.trim().replace(/\s+/g, " ");
    if (!s) return { error: "Type a date" };
    const bad = { error: `Can't read "${s.length > 24 ? s.slice(0, 24) + "…" : s}" as a date` };

    // All numbers: year first (2016, 2016-03, 2016/3/14, 2016.03.14).
    let m = s.match(/^(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?$/);
    if (m) {
        const v = partial(Number(m[1]), m[2] ? Number(m[2]) : null, m[3] ? Number(m[3]) : null);
        return v ? { value: v } : bad;
    }
    // Month and year (3/2016).
    m = s.match(/^(\d{1,2})[-/.](\d{4})$/);
    if (m) {
        const v = partial(Number(m[2]), Number(m[1]));
        return v ? { value: v } : bad;
    }
    // Day and month with the year last: month/day unless the first can
    // only be a day (3/14/2016, 14/3/2016, 3-14-16).
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
    if (m) {
        let month = Number(m[1]);
        let day = Number(m[2]);
        if (month > 12 && day <= 12) [month, day] = [day, month];
        const v = partial(fullYear(m[3]), month, day);
        return v ? { value: v } : bad;
    }

    // With a month name: its words in any order ("March 14, 2016",
    // "14 Mar 2016", "2016 March", "Mar 14th 2016").
    const words = s
        .toLowerCase()
        .replace(/,/g, " ")
        .split(/[\s/-]+/)
        .filter(Boolean);
    let month: number | null = null;
    const numbers: string[] = [];
    for (const w of words) {
        const named = monthOf(w);
        if (named !== null) {
            if (month !== null) return bad;
            month = named;
            continue;
        }
        const n = w.match(/^(\d{1,4})(?:st|nd|rd|th)?$/);
        if (!n) return bad;
        numbers.push(n[1]);
    }
    if (month === null) return bad;
    if (numbers.length === 1) {
        if (numbers[0].length !== 4) return bad;
        const v = partial(Number(numbers[0]), month);
        return v ? { value: v } : bad;
    }
    if (numbers.length === 2) {
        const yearAt = numbers.findIndex((n) => n.length === 4);
        if (yearAt < 0) return bad;
        const day = numbers[1 - yearAt];
        if (day.length > 2) return bad;
        const v = partial(Number(numbers[yearAt]), month, Number(day));
        return v ? { value: v } : bad;
    }
    return bad;
}

/** A stored date is in range: from `min` (a partial date) up to and
 *  including all of `max` ("2018" takes in 2018-12-31). A partial value is
 *  read at its own precision ("2015" is in 2015-06–2016). */
export function dateInRange(value: string, min: string | null, max: string | null): boolean {
    if (min && value.slice(0, min.length) < min.slice(0, value.length)) return false;
    if (max && value.slice(0, max.length) > max) return false;
    return true;
}

/** A range as the bar shows it: "2015–2018", "2015–", "–2018". */
export function describeDateRange(min: string | null, max: string | null): string {
    if (min && max && min === max) return min;
    return `${min ?? ""}–${max ?? ""}`;
}

// ── Links and sites ─────────────────────────────────────────────────────────
// A site shows the links it matches its own way: pattern "instagram.com/
// {handle}", display "@{handle}". A pattern is literal text with {name}
// captures; each capture takes the rest of its path part (up to the next
// "/"). Matching skips the scheme, a leading www. or m., a trailing slash,
// and anything after ? or #. The link itself is kept as typed.

export interface SiteRule {
    id: number;
    name: string;
    pattern: string;
    display: string;
    icon: string | null;
}

/** A link's parts for matching: host (lower case, no www./m.) and path
 *  parts (no query, fragment or trailing slash). null: not a link. */
export function linkParts(url: string): { host: string; path: string[] } | null {
    let s = url.trim();
    if (!s) return null;
    s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
    s = s.split(/[?#]/)[0];
    const slash = s.indexOf("/");
    const host = (slash < 0 ? s : s.slice(0, slash))
        .toLowerCase()
        .replace(/:\d+$/, "")
        .replace(/^(www|m)\./, "");
    if (!host || !host.includes(".") || /\s/.test(host)) return null;
    const path = (slash < 0 ? "" : s.slice(slash + 1)).split("/").filter(Boolean);
    return { host, path };
}

/** A link as stored: trimmed, with https:// when it has no scheme. null:
 *  it doesn't look like a web link (http and https only). */
export function normalizeLink(input: string): string | null {
    const s = input.trim();
    if (!s || /\s/.test(s)) return null;
    if (!linkParts(s)) return null;
    if (/^https?:\/\//i.test(s)) return s;
    if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[^/]+\.[^/]+:\d+/.test(s)) return null;
    return `https://${s}`;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A link's captures for a pattern, or null when it doesn't match. Every
 *  path part must match (no more, no fewer). */
export function matchPattern(pattern: string, url: string): Record<string, string> | null {
    const p = linkParts(pattern.replace(/\{[^}]*\}/g, (c) => c.replace(/\./g, "\u0000")));
    const u = linkParts(url);
    if (!p || !u) return null;
    if (p.host !== u.host) return null;
    if (p.path.length !== u.path.length) return null;
    const out: Record<string, string> = {};
    for (let i = 0; i < p.path.length; i++) {
        const seg = p.path[i].replace(/\u0000/g, ".");
        const names: string[] = [];
        const re = new RegExp(
            "^" +
                seg
                    .split(/(\{[^}]*\})/)
                    .map((part) => {
                        const cap = part.match(/^\{([^}]*)\}$/);
                        if (cap) {
                            names.push(cap[1]);
                            return "(.+?)";
                        }
                        return escapeRe(part);
                    })
                    .join("") +
                "$",
            "i",
        );
        const m = u.path[i].match(re);
        if (!m) return null;
        names.forEach((n, k) => {
            let v = m[k + 1];
            try {
                v = decodeURIComponent(v);
            } catch {
                // as it is
            }
            out[n] = v;
        });
    }
    return out;
}

/** The first site (in list order) whose pattern a link matches. */
export function siteFor<S extends SiteRule>(url: string, sites: S[]): { site: S; captures: Record<string, string> } | null {
    for (const site of sites) {
        const captures = matchPattern(site.pattern, url);
        if (captures) return { site, captures };
    }
    return null;
}

/** A display template filled in ("@{handle}" → "@someone"). */
export function fillDisplay(template: string, captures: Record<string, string>): string {
    return template.replace(/\{([^}]*)\}/g, (_, name: string) => captures[name] ?? "");
}

/** How a link shows: its site's display (and the site), or its domain and
 *  a short path. */
export function linkLabel<S extends SiteRule>(url: string, sites: S[]): { text: string; site: S | null } {
    const hit = siteFor(url, sites);
    if (hit) {
        const text = fillDisplay(hit.site.display, hit.captures).trim();
        return { text: text || hit.site.name, site: hit.site };
    }
    const parts = linkParts(url);
    if (!parts) return { text: url, site: null };
    if (parts.path.length === 0) return { text: parts.host, site: null };
    let first = parts.path[0];
    if (first.length > 20) first = first.slice(0, 19) + "…";
    return { text: `${parts.host}/${first}${parts.path.length > 1 ? "/…" : ""}`, site: null };
}

/** A site guessed from a link that no site matches: its name from the
 *  domain, the first path part as the capture ("@" kept literal). */
export function siteFromLink(url: string): { name: string; pattern: string; display: string } | null {
    const parts = linkParts(url);
    if (!parts) return null;
    const labels = parts.host.split(".");
    const main = labels.length >= 2 ? labels[labels.length - 2] : labels[0];
    const name = main.charAt(0).toUpperCase() + main.slice(1);
    if (parts.path.length === 0) return { name, pattern: parts.host, display: name };
    const at = parts.path[0].startsWith("@");
    return {
        name,
        pattern: `${parts.host}/${at ? "@" : ""}{handle}`,
        display: "@{handle}",
    };
}

/** A pattern's problem, if any (empty, no domain, an unclosed brace). */
export function patternError(pattern: string): string | null {
    const s = pattern.trim();
    if (!s) return "Needs a pattern, like instagram.com/{handle}";
    if ((s.match(/\{/g) ?? []).length !== (s.match(/\}/g) ?? []).length || /\{[^}]*\{/.test(s)) {
        return "A { without its }";
    }
    if (/\{\}/.test(s)) return "A capture needs a name, like {handle}";
    const host = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").split("/")[0];
    if (host.includes("{")) return "The domain can't have a capture";
    if (!linkParts(s.replace(/\{[^}]*\}/g, "x"))) return "Starts with a domain, like instagram.com";
    return null;
}

// ── Text ────────────────────────────────────────────────────────────────────

/** A text value's words, lower case (letters and digits, any script). */
export function wordsOf(text: string): string[] {
    return text
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean);
}
