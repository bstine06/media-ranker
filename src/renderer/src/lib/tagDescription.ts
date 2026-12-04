/** What the Model reads for a tag: its description, else its name; null
 *  with the description switched off (no guesses, no hint for learning).
 *  (Same rule in main: tagDescription in db/tags.ts.) */
export function tagDescription(t: { name: string; description?: string | null; description_off?: number }): string | null {
    if (t.description_off) return null;
    return t.description?.trim() || t.name;
}
