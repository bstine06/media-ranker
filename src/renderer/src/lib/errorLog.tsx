import React from "react";

// Crashes written down (main/errorLog.ts) with what led up to them: the last
// keys pressed and notes the views leave (crumb), timed, so a crash seen only
// once can still be traced.

const MAX_CRUMBS = 80;
const crumbs: { at: number; text: string }[] = [];

/** A note for the trail sent with the next crash. */
export function crumb(text: string): void {
    crumbs.push({ at: performance.now(), text });
    if (crumbs.length > MAX_CRUMBS) crumbs.splice(0, crumbs.length - MAX_CRUMBS);
}

/** The trail, oldest first, each with its time before now. */
export function trail(now = performance.now()): string {
    return crumbs.map((c) => `  -${Math.round(now - c.at)} ms  ${c.text}`).join("\n");
}

function describe(err: unknown): string {
    if (err instanceof Error) return err.stack ?? `${err.name}: ${err.message}`;
    try {
        return JSON.stringify(err);
    } catch {
        return String(err);
    }
}

let sent = 0;
function send(kind: string, err: unknown, extra = ""): void {
    // A storm of the same error: the first few say it all.
    if (++sent > 20) return;
    const text = `${kind}\n${describe(err)}${extra ? `\n${extra}` : ""}\nLast steps:\n${trail()}`;
    try {
        window.api.logError(text);
    } catch {
        /* no log, as before */
    }
}

/** Keys and stray errors, from the page's start. */
export function startErrorLog(): void {
    window.addEventListener(
        "keydown",
        (e) => {
            const mods = `${e.metaKey ? "⌘" : ""}${e.ctrlKey ? "⌃" : ""}${e.altKey ? "⌥" : ""}${e.shiftKey ? "⇧" : ""}`;
            crumb(`key ${mods}${e.key}${e.repeat ? " (held)" : ""}`);
        },
        { capture: true },
    );
    window.addEventListener("error", (e) => send("Uncaught error", e.error ?? e.message));
    window.addEventListener("unhandledrejection", (e) => send("Unhandled rejection", e.reason));
}

/** Around the app: a crash in it is written down with which components it
 *  was in. Draws nothing then (the page is blank, as without it). */
export class ErrorLogBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
    state = { failed: false };
    static getDerivedStateFromError(): { failed: boolean } {
        return { failed: true };
    }
    componentDidCatch(error: unknown, info: React.ErrorInfo): void {
        send("Crash", error, `In:${info.componentStack ?? " (unknown)"}`);
    }
    render(): React.ReactNode {
        return this.state.failed ? null : this.props.children;
    }
}
