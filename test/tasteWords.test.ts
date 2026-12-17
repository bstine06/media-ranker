import { beforeEach, describe, expect, it } from "vitest";
import { clearSearchHistory, getSearchHistory, getTasteWords, recordSearch, setOwnTasteWord } from "../src/main/db";
import { newLibrary } from "./helpers";

// Taste's words: every search is kept (search history only keeps the
// latest), Clear history clears them, phrases added to test stay.

describe("taste words", () => {
    beforeEach(() => {
        newLibrary();
    });

    it("keeps every search, past what history keeps", () => {
        for (let i = 0; i < 60; i++) recordSearch(`word ${i}`);
        expect(getSearchHistory(100)).toHaveLength(50);
        expect(getTasteWords()).toHaveLength(60);
    });

    it("Clear history clears searches but not phrases added to test", () => {
        recordSearch("sunset");
        setOwnTasteWord("film grain", true);
        clearSearchHistory();
        expect(getTasteWords()).toEqual([{ text: "film grain", own: true }]);
        setOwnTasteWord("Film  Grain", false);
        expect(getTasteWords()).toEqual([]);
    });
});
