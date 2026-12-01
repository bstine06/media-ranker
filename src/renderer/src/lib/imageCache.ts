// Shared image preloader. Holds on to the last few images so a view that's
// about to show one (e.g. Compare's next pair) can display it at once, and
// lets MediaPlayer skip its thumbnail stage for those. Limited by how much
// memory they take decoded (a 6000 × 4000 picture: 96 MB), as well as in
// number.

const MAX_HELD = 12;
const MAX_BYTES = 512 * 1024 * 1024;

// Insertion-ordered, so the first key is the oldest.
const held = new Map<string, HTMLImageElement>();
const ready = new Set<string>();

const bytesOf = (img: HTMLImageElement): number => img.naturalWidth * img.naturalHeight * 4;

function trim(): void {
    let bytes = 0;
    for (const img of held.values()) bytes += bytesOf(img);
    // (The newest always stays, whatever its size.)
    while (held.size > 1 && (held.size > MAX_HELD || bytes > MAX_BYTES)) {
        const [url, img] = held.entries().next().value as [string, HTMLImageElement];
        bytes -= bytesOf(img);
        held.delete(url);
        ready.delete(url);
    }
}

function hold(url: string, img: HTMLImageElement): void {
    held.delete(url);
    held.set(url, img);
    trim();
}

export function preloadImage(url: string): Promise<void> {
    const existing = held.get(url);
    if (existing) {
        hold(url, existing); // refresh its spot
        return existing.decode().catch(() => {});
    }
    const img = new Image();
    img.src = url;
    hold(url, img);
    return img
        .decode()
        .then(() => {
            if (held.get(url) !== img) return;
            ready.add(url);
            trim(); // its size is known now
        })
        .catch(() => {
            // Couldn't be read: not kept, so it's tried afresh next time.
            if (held.get(url) === img) held.delete(url);
        });
}

/** Stops a preload that's no longer wanted, if it isn't done yet. */
export function dropPreload(url: string): void {
    const img = held.get(url);
    if (!img || ready.has(url)) return;
    held.delete(url);
    img.src = "";
}

/** An image a player has loaded and decoded: kept in case it comes back
 *  (e.g. undo), without decoding it again. */
export function keepImage(url: string): void {
    let img = held.get(url);
    if (!img) {
        img = new Image();
        img.src = url; // (in the page's cache: not read again)
    }
    ready.add(url);
    hold(url, img);
}

/** True once the image is downloaded and decoded, so it can be shown instantly. */
export function isImageReady(url: string): boolean {
    return ready.has(url);
}

/** How far past the window's edges a picture counts as about to be seen
 *  (in window widths / heights). */
const NEAR = 0.75;

/**
 * Runs `done` once a loaded <img> has been decoded, so showing it costs
 * nothing. Waits until it's in (or close to) the window: a lane's far tiles
 * mustn't all decode at once. Returns a cancel.
 */
export function whenDecoded(img: HTMLImageElement, done: () => void): () => void {
    let off = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const look = (): void => {
        if (off) return;
        const r = img.getBoundingClientRect();
        const w = window.innerWidth * NEAR;
        const h = window.innerHeight * NEAR;
        const near =
            r.width > 0 &&
            r.right > -w &&
            r.left < window.innerWidth + w &&
            r.bottom > -h &&
            r.top < window.innerHeight + h;
        if (!near) {
            timer = setTimeout(look, 100);
            return;
        }
        img.decode()
            .catch(() => {})
            .then(() => {
                if (!off) done();
            });
    };
    look();
    return () => {
        off = true;
        if (timer) clearTimeout(timer);
    };
}
