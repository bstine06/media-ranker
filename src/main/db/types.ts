// The library's row types.

export interface DbFile {
    id: number;
    content_hash: string;
    path: string;
    filename: string;
    media_type: "photo" | "gif" | "video";
    elo_score: number;
    comparison_count: number;
    /** How unsure the score is, in points; null: never compared (scores.ts). */
    score_sd: number | null;
    /** 1: the score is sure enough, also against the rest of the library. */
    settled: number;
    date_indexed: string;
    mtime: number;
    size: number;
    status: "active" | "missing";
    missing_since: string | null;
    folder_id?: number | null;
    /** Quarter turns counter-clockwise (0–3), a viewing setting: the app
     *  draws the file turned; the file on disk is untouched until baked. */
    rotation: number;
    /** A crop, also only drawn until baked: JSON {x, y, w, h} in 0–1 of the
     *  unturned file, and a: the crop's own width / height in pixels. */
    crop: string | null;
    /** The format exports and bakes write (an extension, ".mp4"), or null
     *  for the file's own. */
    format: string | null;
    /** A Live Photo: its clip's extension (".MOV"), beside it with the same
     *  name; null: a plain file (main/livePhoto.ts). */
    live_ext?: string | null;
    /** 1: held for a cull (held.ts): left out of everything but its folder
     *  in Browse and its cull, and not read by the Model or measured. */
    held?: number;
}

/** An edited copy of a library file, in the Exports folder. Never changed
 *  once made (other apps may point at it); only deleted. */
export interface DbExport {
    id: number;
    /** The library file it was made from (null once that's gone). */
    source_id: number | null;
    source_name: string;
    /** Relative to the library root (inside EXPORTS_DIR). */
    path: string;
    filename: string;
    media_type: "photo" | "gif" | "video";
    content_hash: string;
    size: number;
    /** The source's content and edits it was made from (see editsKey). */
    edits_key: string;
    created: string;
}

export interface DbFolder {
    id: number;
    path: string;
    name: string;
    profile_image_hash: string | null;
    date_added: string;
}

export interface DbTag {
    id: number;
    name: string;
    category_id: number | null;
    /** Position within its category (Tag Manager, quick tags). */
    order_index: number;
    /** 1: meant for full coverage (if its category is too). */
    sweep: number;
    /** Words for the Model: what the tag shows (a head start for a tag
     *  with few answers). */
    description?: string | null;
    /** 1: the description is kept but not given to the Model. */
    description_off?: number;
}

export interface DbTagCategory {
    id: number;
    name: string;
    color: string;
    icon: string;
    order_index: number;
    /** 1: its tags can be meant for full coverage (0 overrides theirs). */
    sweep: number;
}

/** A collection field (library-wide): what every collection can have a
 *  value for. `position` orders fields everywhere (table columns, panels). */
export interface DbCollectionField {
    id: number;
    name: string;
    type: CollectionFieldType;
    /** 1: an ordered list of values per collection. */
    multi: number;
    /** 1: an empty slot in every collection's panel (0: only where set). */
    everywhere: number;
    position: number;
}

export type CollectionFieldType = "date" | "link" | "text";

/** A site: how the links it matches show (collectionValues.ts). */
export interface DbLinkSite {
    id: number;
    name: string;
    pattern: string;
    display: string;
    /** Sanitized SVG markup, drawn in currentColor (null: none). */
    icon: string | null;
    position: number;
}

export interface DbComparison {
    id: number;
    winner_id: number;
    loser_id: number;
    timestamp: string;
}

