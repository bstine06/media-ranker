export type View = "browse" | "compare" | "file" | "sweep" | "pass" | "cull" | "tag-manager" | "exports" | "stats" | "settings";

export interface DbFile {
    id: number;
    content_hash: string;
    path: string;
    filename: string;
    media_type: "photo" | "gif" | "video";
    elo_score: number;
    comparison_count: number;
    /** How unsure the score is, in points; null: never compared. */
    score_sd?: number | null;
    /** 1: the score is sure enough, also against the rest of the library. */
    settled?: number;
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
     *  unturned file, and a: the crop's own width / height in pixels
     *  (lib/turn: parseCrop). */
    crop: string | null;
    /** The format exports and bakes write (an extension, ".mp4"), or null
     *  for the file's own. */
    format: string | null;
    /** A Live Photo: its clip's extension (".MOV"), beside it with the same
     *  name; null: a plain file (main/livePhoto.ts). */
    live_ext?: string | null;
    /** 1: held for a cull (main/held.ts): only in its folder in Browse and
     *  its cull, not read by the Model or measured. */
    held?: number;
}

/** An edited copy of a library file, in the Exports folder. Never changed
 *  once made; only deleted. */
export interface DbExport {
    id: number;
    source_id: number | null;
    source_name: string;
    path: string;
    filename: string;
    media_type: "photo" | "gif" | "video";
    content_hash: string;
    size: number;
    edits_key: string;
    created: string;
}

/** An export being made (or just failed), in the export queue. */
export interface ExportJob {
    id: number;
    fileId: number;
    /** The export's file name. */
    name: string;
    /** 0–1, or null while it can't be told (an image). */
    progress: number | null;
    state: "queued" | "running" | "failed";
    error?: string;
    /** The source's media type and thumbnail hash, for its tile. */
    mediaType: DbFile["media_type"];
    sourceHash: string;
    editsKey: string;
}

export interface DbTag {
    id: number;
    name: string;
    category_id: number | null;
    /** Position within its category (Tag Manager, quick tags). */
    order_index: number;
    /** 1: meant for full coverage (if its category is too). */
    sweep: number;
    /** Words for the Model: what the tag shows (empty: its name stands in). */
    description?: string | null;
    /** 1: the description is kept but not given to the Model. */
    description_off?: number;
    /** On a file's (or folder's) tag list: it comes from the file's folder
     *  or is implied by another tag, so it can only be removed at its source. */
    inherited?: boolean;
    /** With `inherited`: the tag that implies it. Absent: from the folder. */
    inheritedVia?: string;
    /** On a file's tag list: a no disagrees with it (says which). */
    conflict?: string;
}

/** A firm no on a file: its own (`hard`: taken off or a batch no; `pass`:
 *  from a pass), and/or from its folder (`folder`, with `via` the folder no
 *  it follows from when this tag implies it). */
export interface FileNo extends DbTag {
    hard: boolean;
    pass: boolean;
    folder?: string;
    via?: string;
    /** Implied by the file's own no for this tag (kitten: the no for cat). */
    impliedBy?: string;
}

export type FolderRuleResult = { ok: true } | { ok: false; error: string };

/** One file a pending change touches: the own tags it loses and the noes
 *  cleared on it (tag names). */
export interface AffectedFile {
    fileId: number;
    loses: string[];
    cleared: string[];
}

/** What adding a folder no would take off the folder's files. */
export interface FolderNoPreview {
    /** It replaces the folder's tag of the same name. */
    swap: boolean;
    removed: { name: string; files: number }[];
    files: number;
    affected: AffectedFile[];
}

/** What adding a folder tag would clear: files in the folder marked no
 *  for it (or a tag it implies). */
export interface FolderTagPreview {
    /** It replaces the folder's no for the same tag. */
    swap: boolean;
    cleared: { name: string; files: number }[];
    files: number;
    /** Some of their filenames (up to 20). */
    names: string[];
    affected: AffectedFile[];
}

/** A folder rule that keeps some selected files out of a batch (the rule
 *  wins): a folder no ruling the tag out, or a folder tag giving it. */
export interface BatchBlock {
    folder: string;
    /** The folder's relative path. */
    path: string;
    /** The folder rule's tag. */
    tag: string;
    files: number;
}

/** What a batch does (or would) for one tag. */
export interface BatchTagResult {
    tag: string;
    selectedChanged: number;
    /** The selected files that change (or would), by id. */
    changedIds: number[];
    /** Selected files already answered the other way: the own tags (no) or
     *  own noes (yes) it would take off them. */
    disagree: AffectedFile[];
    blocked: BatchBlock[];
    /** Other shown files that get the opposite (undecided ones only). */
    restChanged: number;
    /** Other shown files left alone (already have it or already a no). */
    restUnchanged: number;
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

export interface DbTagWithCategory extends DbTag {
    category: DbTagCategory | null;
}

export interface DbFolder {
    id: number;
    path: string;
    name: string;
    profile_image_hash: string | null;
    date_added: string;
}

/** A collection field (main/db/collectionFields.ts). */
export type CollectionFieldType = "date" | "link" | "text";
export interface CollectionField {
    id: number;
    name: string;
    type: CollectionFieldType;
    /** 1: an ordered list of values per collection. */
    multi: number;
    /** 1: an empty slot in every collection's panel. */
    everywhere: number;
    position: number;
}

/** A site: how the links it matches show (lib/collectionValues.ts). */
export interface LinkSite {
    id: number;
    name: string;
    pattern: string;
    display: string;
    icon: string | null;
    position: number;
}
export type LinkSiteInput = Pick<LinkSite, "name" | "pattern" | "display" | "icon">;

export interface CollectionsState {
    fields: CollectionField[];
    sites: LinkSite[];
    /** One per collection and field that has values (in its order). */
    values: { path: string; fieldId: number; values: string[] }[];
}

export type CollectionResult<T = object> = ({ ok: true } & T) | { ok: false; error: string };

/** Facts worked out from a collection's files (main/collectionFacts.ts). */
export interface CollectionFacts {
    /** null: Unsorted. */
    path: string | null;
    files: number;
    photos: number;
    videos: number;
    gifs: number;
    size: number;
    averageRank: number | null;
    place: number | null;
    places: number;
    unseen: number;
    rough: number;
    settled: number;
    stamped: number;
    answered: number | null;
}

export interface FolderNode {
    name: string;
    relativePath: string;
    children: FolderNode[];
}

export type TagGroup = {
    label: string;
    color: string | null;
    icon: string | null;
    tags: DbTagWithCategory[];
    categoryId: number | null;
    orderIndex?: number;
};

/** Where a tag-count item counts from: every tag, uncategorized ones, or a category id. */
export type CountFrom = "all" | "uncategorized" | number;

/**
 * The tag filter, as a tree (mirrors main/tagFilter.ts). A group joins its
 * items with one word, AND or OR; any node can be WITHOUT (inverted).
 */
/** A tag item's state: tagged (unset), marked no, or neither. */
export type TagState = "no" | "unanswered";

export type FilterNode =
    | { kind: "group"; op: "and" | "or"; items: FilterNode[]; without?: boolean }
    | { kind: "tag"; id: number; state?: TagState; without?: boolean }
    | { kind: "count"; op: "<" | "=" | ">"; n: number; from: CountFrom; without?: boolean }
    /** A measurer's number between min and max (null: open-ended). */
    | { kind: "measure"; measurer: string; min: number | null; max: number | null; without?: boolean }
    /** Exactly these files: a text search's matches (`label`: its words). */
    | { kind: "files"; ids: number[]; label: string; without?: boolean }
    /** Files in collections whose field matches (main/tagFilter.ts). */
    | FieldNode;

/** How a field piece matches: a word of a text value, a link's site, one
 *  exact value, or a date range (partial dates, either end open). */
export type FieldBy = "word" | "site" | "value" | "date";
export type FieldNode = {
    kind: "field";
    field: number;
    by: FieldBy;
    text?: string;
    site?: number;
    min?: string | null;
    max?: string | null;
    without?: boolean;
};

export type FilterGroup = Extract<FilterNode, { kind: "group" }>;

/** A recently applied filter. */
export interface RecentFilter {
    id: number;
    tree: FilterNode;
}

/** What one side of Compare draws its files from. */
export interface PoolFilter {
    folderPrefixes: string[] | null;
    filter: FilterNode | null;
}

/** The size of the top or bottom group: a % of the library or a number of
 *  files, whichever was typed last (that one is kept as the library grows). */
export interface TierSize {
    unit: "percent" | "files";
    value: number;
}

/** Compare's Top / Bottom toggles: null when off. */
export interface Tiers {
    top: TierSize | null;
    bottom: TierSize | null;
}

/** How Compare picks: which ends to settle, files on screen now, not to
 *  come straight back, and whether the stamp queue goes first (false:
 *  paused). */
export interface PickOptions {
    tiers: Tiers;
    avoid: number[];
    queue?: boolean;
}

/** How widely a tag is used (for confirm dialogs). */
/** "kitten" (tag_id) implies "cat" (implies_id). */
export interface TagImplication {
    tag_id: number;
    implies_id: number;
}

/** What adding or removing a tag link would do. */
export interface TagImplicationPreview {
    /** Active files that gain the implied tag (negative: lose it). */
    files: number;
    /** Active files whose own copy becomes inherited (adding only). */
    convertedFiles: number;
    /** Folders whose own copy becomes inherited (adding only). */
    convertedFolders: number;
    /** Folder noes taken off because the folder's tags now imply them. */
    folderNoes: { folder: string; path: string; tag: string }[];
    /** Files' noes cleared because their folder now gives the tag. */
    noesCleared: { name: string; files: number }[];
    noesClearedFiles: number;
    /** Files' own tags taken off because their folder now rules them out. */
    tagsRemoved: { name: string; files: number }[];
    tagsRemovedFiles: number;
    affected: AffectedFile[];
}

/** What coverage is worked out from (see getTagCoverage). */
export interface TagCoverageRaw {
    /** Active files in scope (the library, or a selection) — the whole
     *  for every tag's share. */
    files: number;
    tags: {
        tagId: number;
        /** Files that have the tag. */
        yes: number;
        /** Untagged files with a firm no: the tag was taken off, or they
         *  were stepped past in a pass. */
        firmNo: number;
        /** Files where a no and a yes disagree (see getConflictFiles). */
        conflicts: number;
    }[];
}

/** How many files have been checked for each tag (no = firmNo). */
export interface TagCoverage {
    files: number;
    tags: {
        tagId: number;
        yes: number;
        firmNo: number;
        no: number;
        conflicts: number;
    }[];
}

export interface TagUsage {
    /** Files that have it, their own or from their folder. */
    files: number;
    /** Folders that give it to their files. */
    folders: number;
}

// ── Undo history (main/undo.ts) ──
export interface HistoryItem {
    id: number;
    label: string;
    /** Undone: shown dimmed above the "you are here" line, can be redone. */
    undone: boolean;
}

export type HistoryMeta =
    | { kind: "compare"; order: number[] }
    | { kind: "pass-no"; fileId: number; tagId: number }
    | { kind: "file-tag"; fileId: number; tagId: number }
    | { kind: "delete"; fileIds: number[] }
    | { kind: "turn"; fileId: number }
    | { kind: "heart"; fileId: number }
    | { kind: "filter"; before: FilterState; after: FilterState }
    | { kind: "selection"; before: string[]; after: string[] };

/** The applied tag filter. */
export interface FilterState {
    tree: FilterNode | null;
}

export interface HistoryApplied {
    direction: "undo" | "redo";
    label: string;
    meta?: HistoryMeta;
    /** Couldn't be done; the history was cut back there. */
    error?: string;
}

/** The Stats view's numbers (main/scores.ts getSettleStats). */
export interface SettleRow {
    files: number;
    /** Close picks still needed, all its files together. */
    picksLeft: number;
}
export interface SettleStats {
    unseen: SettleRow;
    rough: SettleRow;
    close: SettleRow;
    settled: SettleRow;
    total: number;
    pace: Pace | null;
    /** The same, from picks of 2 files only, and of 3. */
    bySize: { 2: Pace | null; 3: Pace | null };
    /** The same two, from picks since the app opened only. */
    session: Pace | null;
    sessionBySize: { 2: Pace | null; 3: Pace | null };
}
export interface Pace {
    /** Close picks' worth going to files not settled yet, per minute. */
    filePicks: number;
    /** Picks made per minute (a three is one). */
    presses: number;
    /** The picking time it's from. */
    minutes: number;
}
/** A collection's place in the ranking (main/scores.ts getCollectionRanks). */
/** Stats → Tags: the tag web's counts (main/tagWebMath.ts). */
export interface TagWebData {
    files: number;
    tags: { tagId: number; yes: number; answered: number }[];
    /** a < b; over = files answered for both; withA / withB = of those, with a / b. */
    pairs: { a: number; b: number; both: number; over: number; withA: number; withB: number }[];
    implications: { from: number; to: number }[];
    ruled: { from: number; to: number }[];
}

export interface CollectionRank {
    /** Null: files in no collection. */
    id: number | null;
    name: string;
    /** Its folder path (for its pill); null for files in no collection. */
    path: string | null;
    files: number;
    /** Compared at least once. */
    ranked: number;
    settled: number;
    /** Of its ranked files, the share in the library's top 10%. */
    topShare: number | null;
    averageScore: number | null;
    /** Of its ranked files (best = 1). */
    medianRank: number | null;
}

/** A measurer (main/measurers.ts): the user's command giving each file a number. */
export interface MeasurerStatus {
    /** Its folder's name: what filters refer to. */
    id: string;
    name: string;
    types: string[];
    on: boolean;
    total: number;
    done: number;
    /** Why it stopped (its command failed), until switched on again. */
    error: string | null;
    /** Ships with the app (Loudness: switched by its own setting). */
    builtin: boolean;
}

export interface MeasurersState {
    measurers: MeasurerStatus[];
    /** Folders whose measurer.json couldn't be used. */
    problems: { folder: string; problem: string }[];
    /** The measurers folder. */
    dir: string;
    /** The open library. */
    root: string | null;
}

/** The Model view's state (main/model.ts getModelStatus). */
export interface ModelStatus {
    installed: boolean;
    sizeBytes: number;
    download: { received: number; total: number } | null;
    downloadError: string | null;
    library: boolean;
    total: number;
    done: number;
    failed: number;
    pending: number;
    failedFiles: { name: string; error: string }[];
    running: boolean;
    pausedBy: "user" | "sweep" | "error" | null;
    onBattery: boolean;
    paused: boolean;
    fast: boolean;
    secondsLeft: number | null;
    error: string | null;
    indexError: string | null;
}

/** What the Model learned about one tag (main/modelLearner.ts). */
export interface TagSkill {
    id: number;
    yes: number;
    no: number;
    verdict: "sees" | "cant" | "more";
    /** Of a yes file and a no file it wasn't shown, how often it ranks the
     *  yes higher (0.5: a coin flip). */
    auc: number | null;
    /** An older result, being checked again. */
    updating?: boolean;
    /** Answers changed since this result (not enough to check again yet). */
    newSince?: number;
}

/** "What it can see": rows, and progress while checking. */
export interface SkillsState {
    list: TagSkill[];
    done: boolean;
    checking: { done: number; total: number; tagId: number | null } | null;
}

/** A word and how it goes along with ranking (main/tasteMath.ts). */
export interface WordLean {
    text: string;
    /** -1 to 1: how its match with a file goes along with the file's score. */
    r: number;
    /** Ranked files that show it best, on its side of the ranking. */
    files: number[];
}

/** A tag whose files rank higher or lower than chance would put them. */
export interface TagLean {
    tagId: number;
    files: number;
    /** Their average place: 0 the best, 1 the worst. */
    place: number;
}

/** Taste in a selection (main/taste.ts), for Stats. */
export interface TasteState {
    running: boolean;
    progress: { done: number; total: number } | null;
    result: {
        picks: number;
        files: number;
        accuracy: number | null;
        high?: WordLean[];
        low?: WordLean[];
        own?: WordLean[];
        error?: string;
    } | null;
    tags: { high: TagLean[]; low: TagLean[] };
    hashes: Record<number, string>;
    noModel: boolean;
}

/** The Model's duplicate check (main/model.ts). */
export interface DuplicateState {
    running: boolean;
    done: number;
    total: number;
    groups: number[][] | null;
    lengths: Record<number, number>;
    error?: string;
}

/** A collection with files in subfolders, and what flattening it would do
 *  (main/flatten.ts). */
export interface SubfolderReport {
    folder: string;
    files: number;
    /** Subfolder names (the same name anywhere is one row): the tag each
     *  would make (`key`), as written on disk, files in it, and whether it's
     *  a name that says nothing (unticked to start with). */
    names: { key: string; name: string; files: number; vague: boolean }[];
    /** Files that would get a new name moving up. */
    renames: number;
    /** Its subfolders were kept when asked (not asked again). */
    kept: boolean;
}

export interface FlattenResult {
    moved: number;
    renamed: number;
    tagged: number;
    errors: string[];
}
