import { describe, expect, it } from "vitest";
import {
    dateInRange,
    linkLabel,
    matchPattern,
    normalizeLink,
    parseDate,
    patternError,
    siteFor,
    siteFromLink,
    wordsOf,
} from "@renderer/lib/collectionValues";

// Collection field values: dates typed many ways, stored as partial ISO;
// links shown by the first site whose pattern matches.

const date = (s: string) => {
    const r = parseDate(s);
    return "value" in r ? r.value : null;
};

describe("reading dates", () => {
    it("years, months and days, year first", () => {
        expect(date("2016")).toBe("2016");
        expect(date("2016-03")).toBe("2016-03");
        expect(date("2016-03-14")).toBe("2016-03-14");
        expect(date("2016/3/4")).toBe("2016-03-04");
    });
    it("month names in any order", () => {
        expect(date("Mar 2016")).toBe("2016-03");
        expect(date("March 14 2016")).toBe("2016-03-14");
        expect(date("March 14, 2016")).toBe("2016-03-14");
        expect(date("14 Mar 2016")).toBe("2016-03-14");
        expect(date("Mar 14th 2016")).toBe("2016-03-14");
        expect(date("2016 March")).toBe("2016-03");
        expect(date("sept. 2 2020")).toBe("2020-09-02");
    });
    it("all numbers: month/day unless the first can only be a day", () => {
        expect(date("3/4/2016")).toBe("2016-03-04");
        expect(date("3/14/2016")).toBe("2016-03-14");
        expect(date("14/3/2016")).toBe("2016-03-14");
        expect(date("3/2016")).toBe("2016-03");
        expect(date("3-14-16")).toBe("2016-03-14");
    });
    it("refuses what isn't a date", () => {
        expect(date("")).toBeNull();
        expect(date("soon")).toBeNull();
        expect(date("2016-13")).toBeNull();
        expect(date("2015-02-29")).toBeNull();
        expect(date("13/14/2016")).toBeNull();
        expect(date("Mar Apr 2016")).toBeNull();
        expect(parseDate("nope")).toHaveProperty("error");
    });
    it("leap days", () => {
        expect(date("2016-02-29")).toBe("2016-02-29");
    });
});

describe("date ranges", () => {
    it("the end takes in all of its year or month", () => {
        expect(dateInRange("2018-12-31", "2015", "2018")).toBe(true);
        expect(dateInRange("2019", "2015", "2018")).toBe(false);
        expect(dateInRange("2014-12", "2015", null)).toBe(false);
        expect(dateInRange("2015", "2015-06", "2016")).toBe(true);
        expect(dateInRange("2018", null, "2018-06")).toBe(true);
    });
});

describe("links and sites", () => {
    const sites = [
        { id: 1, name: "TikTok", pattern: "tiktok.com/@{handle}", display: "@{handle}", icon: null },
        { id: 2, name: "Instagram", pattern: "instagram.com/{handle}", display: "@{handle}", icon: null },
        { id: 3, name: "YouTube", pattern: "youtube.com/{kind}/{id}", display: "{kind} {id}", icon: null },
    ];
    it("ignores scheme, www., a trailing slash, query and fragment", () => {
        expect(matchPattern("instagram.com/{handle}", "https://www.instagram.com/someone/?lang=en")).toEqual({
            handle: "someone",
        });
        expect(matchPattern("instagram.com/{handle}", "http://m.instagram.com/someone#top")).toEqual({ handle: "someone" });
    });
    it("a literal @ in the pattern", () => {
        expect(siteFor("https://www.tiktok.com/@dancer", sites)?.captures).toEqual({ handle: "dancer" });
        expect(matchPattern("tiktok.com/@{handle}", "https://tiktok.com/dancer")).toBeNull();
    });
    it("every path part must match, no more and no fewer", () => {
        expect(matchPattern("instagram.com/{handle}", "https://instagram.com/p/abc")).toBeNull();
        expect(matchPattern("youtube.com/{kind}/{id}", "https://youtube.com/channel/UC1")).toEqual({
            kind: "channel",
            id: "UC1",
        });
    });
    it("the first site in order wins", () => {
        const both = [{ ...sites[1], id: 9, name: "First" }, sites[1]];
        expect(siteFor("instagram.com/x", both)?.site.name).toBe("First");
    });
    it("shows by the site, or the domain and a short path", () => {
        expect(linkLabel("https://instagram.com/someone?lang=en", sites).text).toBe("@someone");
        expect(linkLabel("https://example.com/a/b/c", sites)).toEqual({ text: "example.com/a/…", site: null });
        expect(linkLabel("https://www.example.com", sites).text).toBe("example.com");
    });
    it("guesses a site from a link", () => {
        expect(siteFromLink("https://www.tiktok.com/@someone?lang=en")).toEqual({
            name: "Tiktok",
            pattern: "tiktok.com/@{handle}",
            display: "@{handle}",
        });
        expect(siteFromLink("https://instagram.com/someone")?.pattern).toBe("instagram.com/{handle}");
    });
    it("links are stored with a scheme", () => {
        expect(normalizeLink("instagram.com/x")).toBe("https://instagram.com/x");
        expect(normalizeLink("http://a.com")).toBe("http://a.com");
        expect(normalizeLink("not a link")).toBeNull();
        expect(normalizeLink("word")).toBeNull();
    });
    it("checks patterns", () => {
        expect(patternError("instagram.com/{handle}")).toBeNull();
        expect(patternError("instagram.com/{handle")).not.toBeNull();
        expect(patternError("{site}.com/x")).not.toBeNull();
        expect(patternError("")).not.toBeNull();
    });
});

describe("words", () => {
    it("lower case, letters and digits", () => {
        expect(wordsOf("Tokyo, at Night (2016)")).toEqual(["tokyo", "at", "night", "2016"]);
    });
});

describe("only web links", () => {
    it("refuses other schemes", () => {
        expect(normalizeLink("file://server.local/x")).toBeNull();
        expect(normalizeLink("ftp://a.com/x")).toBeNull();
        expect(normalizeLink("example.com:8080/x")).toBe("https://example.com:8080/x");
    });
});

describe("sorting collections by a field", async () => {
    const { sortValue } = await import("@renderer/lib/collectionSort");
    it("several dates sort by the earliest; others by the first value", () => {
        expect(sortValue({ type: "date", multi: 1 }, ["2019", "2016-04", "2018"])).toBe("2016-04");
        expect(sortValue({ type: "text", multi: 1 }, ["Zed", "Abe"])).toBe("zed");
        expect(sortValue({ type: "date", multi: 0 }, [])).toBeNull();
    });
});
