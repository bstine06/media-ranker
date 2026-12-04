import { useEffect, useState } from "react";
import { useModelStatus } from "@renderer/hooks/useModelStatus";
import { useTags } from "@renderer/contexts/TagsContext";
import type { ModelStatus, SkillsState, TagSkill, View } from "@renderer/shared/types/types";
import { fullCoverage } from "@renderer/lib/fullCoverage";
import ModelDuplicates from "./ModelDuplicates";
import { TagDescription } from "./TagDescription";

// Model: the opt-in download of SigLIP 2 and the background reading of the
// library (an embedding per image and per sampled video frame; main/model.ts),
// what it can see per tag (with tag descriptions), and duplicates. Search and
// find similar live in Browse.

const count = (n: number): string => Math.round(n).toLocaleString();
const gb = (bytes: number): string =>
    bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6).toLocaleString()} MB`;

/** "6 h 20 m", "40 m", "under a minute". */
function duration(seconds: number): string {
    const minutes = seconds / 60;
    if (minutes < 1) return "under a minute";
    const m = Math.round(minutes);
    const h = Math.floor(m / 60);
    if (h === 0) return `${m} m`;
    const rest = m % 60;
    return rest === 0 ? `${h} h` : `${h} h ${rest} m`;
}

const button =
    "rounded-md border border-neutral-700 px-3 py-1.5 text-sm text-neutral-200 hover:bg-neutral-800 disabled:opacity-40";
const primary = "rounded-md bg-neutral-100 px-3 py-1.5 text-sm font-medium text-neutral-900 hover:bg-white";

function Bar({ value }: { value: number }): JSX.Element {
    return (
        <div className="h-1 overflow-hidden rounded bg-neutral-800">
            <div
                className="h-full bg-neutral-300 transition-[width] duration-300"
                style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }}
            />
        </div>
    );
}

export default function ModelView({ setView }: { setView: (view: View) => void }): JSX.Element {
    const s = useModelStatus();
    return (
        <div className="relative flex min-h-0 flex-1 flex-col">
            <div className="flex items-center gap-3 border-b border-neutral-800 px-5 py-3">
                <h2 className="text-sm font-semibold text-neutral-200">Model</h2>
                <span className="text-xs text-neutral-500">
                    An image model that runs on this Mac. Nothing is sent anywhere.
                </span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-6">
                {!s ? null : s.installed ? (
                    <Indexing s={s} />
                ) : (
                    <div className="max-w-xl">
                        <Setup s={s} />
                    </div>
                )}
                {s?.installed && s.library && !s.indexError && (
                    <div className="mt-6 max-w-3xl border-t border-neutral-800 pt-4">
                        <ModelDuplicates setView={setView} />
                    </div>
                )}
            </div>
        </div>
    );
}

function Setup({ s }: { s: ModelStatus }): JSX.Element {
    if (s.download) {
        const { received, total } = s.download;
        return (
            <div className="space-y-3">
                <p className="text-sm text-neutral-300">
                    Downloading · {gb(received)} of {gb(total)}
                </p>
                <Bar value={received / total} />
                <button className={button} onClick={() => void window.api.modelCancelDownload()}>
                    Cancel
                </button>
            </div>
        );
    }
    return (
        <div className="space-y-4 text-sm text-neutral-300">
            <p>
                The model (SigLIP 2) reads every file in the library once and keeps an embedding of what each
                image and video looks like. Later these let the app learn what each tag looks like from Pass answers,
                and find files by describing them.
            </p>
            <p className="text-neutral-400">
                For now it reads the library and tests which tags it can see. It doesn't change any tags.
            </p>
            <ul className="list-disc space-y-1 pl-5 text-neutral-400">
                <li>{gb(s.sizeBytes)} download, once</li>
                <li>
                    The first read takes a while: roughly an hour for 1,000 minute-long HD videos, much less for
                    images
                </li>
                <li>It works in the background and pauses while Sweep is open. On battery it drains power faster</li>
                <li>Only embeddings are kept (in the library folder), never copies of frames</li>
            </ul>
            <div>
                <button className={primary} onClick={() => void window.api.modelDownload()}>
                    Download ({gb(s.sizeBytes)})
                </button>
            </div>
            {s.downloadError && <p className="text-red-300">{s.downloadError}</p>}
        </div>
    );
}

function Indexing({ s }: { s: ModelStatus }): JSX.Element {
    const [confirmRemove, setConfirmRemove] = useState(false);
    const [showFailed, setShowFailed] = useState(false);
    const read = s.done + s.failed;
    if (s.library && s.indexError) {
        return (
            <div className="max-w-xl">
            <Problem
                title="Couldn't open the Model's embeddings for this library"
                detail={s.indexError}
                help="Start over deletes this library's embeddings and reads the library again. Tags and answers aren't affected."
                action="Start over"
                onAction={() => void window.api.modelRebuildIndex()}
            />
            </div>
        );
    }
    if (s.pausedBy === "error") {
        return (
            <div className="max-w-xl">
            <Problem
                title="The model couldn't be loaded"
                detail={s.error ?? ""}
                help={`Its files may be damaged. Download again deletes them and downloads the model again (${gb(s.sizeBytes)}).`}
                action="Download again"
                onAction={() => void window.api.modelRedownload()}
            />
            </div>
        );
    }
    const state = !s.library
        ? "Open a library to read it."
        : s.pending === 0
          ? "All files read. New and changed files are read as they come in."
          : s.pausedBy === "user"
            ? "Paused"
            : s.pausedBy === "sweep"
              ? "Paused while Sweep is open"
              : s.secondsLeft != null
                    ? `Reading · about ${duration(s.secondsLeft)} left`
                    : "Reading…";
    return (
        <div className="space-y-6 text-sm [&>*]:max-w-xl">
            {s.library && (
                <div className="space-y-2">
                    <p className="text-neutral-300">
                        <span className="text-2xl font-semibold tabular-nums text-white">{count(read)}</span>
                        <span className="text-neutral-500"> of {count(s.total)} files read</span>
                    </p>
                    <Bar value={s.total ? read / s.total : 1} />
                </div>
            )}
            <p className="text-neutral-400">{state}</p>
            {s.running && s.onBattery && (
                <p className="flex items-start gap-2 rounded-md border border-amber-800/60 bg-amber-950/30 px-3 py-2 text-amber-200">
                    <span className="font-bold">!</span>
                    <span>On battery: reading the library uses a lot of power and will drain it faster. Pause to save battery.</span>
                </p>
            )}

            {s.library && (
                <div className="flex flex-wrap items-center gap-4">
                    <button className={button} onClick={() => void window.api.modelSetPaused(!s.paused)}>
                        {s.paused ? "Resume" : "Pause"}
                    </button>
                    <label className="flex items-center gap-2 text-neutral-300">
                        <input
                            type="checkbox"
                            checked={s.fast}
                            onChange={(e) => void window.api.modelSetFast(e.target.checked)}
                        />
                        Go faster
                        <span className="text-xs text-neutral-500">
                            Reads several files at once; the app may feel slower meanwhile
                        </span>
                    </label>
                </div>
            )}

            {s.failed > 0 && (
                <div>
                    <button
                        className="text-neutral-400 hover:text-neutral-200"
                        onClick={() => setShowFailed((v) => !v)}
                    >
                        {count(s.failed)} {s.failed === 1 ? "file" : "files"} couldn't be read {showFailed ? "▾" : "▸"}
                    </button>
                    {showFailed && (
                        <ul className="mt-2 space-y-1 text-xs">
                            {s.failedFiles.map((f, i) => (
                                <li key={i} className="text-neutral-400">
                                    <span className="text-neutral-200">{f.name}</span>
                                    <span className="text-neutral-500"> · {f.error}</span>
                                </li>
                            ))}
                            {s.failed > s.failedFiles.length && (
                                <li className="text-neutral-500">and {count(s.failed - s.failedFiles.length)} more</li>
                            )}
                        </ul>
                    )}
                </div>
            )}

            {s.library && (
                <div className="!max-w-none">
                    <Skills allRead={s.pending === 0} read={s.done} />
                </div>
            )}

            <div className="border-t border-neutral-800 pt-4">
                {confirmRemove ? (
                    <div className="flex flex-wrap items-center gap-3">
                        <span className="text-neutral-300">
                            Delete the model ({gb(s.sizeBytes)}) and this library's embeddings?
                        </span>
                        <button
                            className="rounded-md bg-red-900/70 px-3 py-1.5 text-sm text-red-100 hover:bg-red-800"
                            onClick={() => {
                                setConfirmRemove(false);
                                void window.api.modelRemove();
                            }}
                        >
                            Remove
                        </button>
                        <button className={button} onClick={() => setConfirmRemove(false)}>
                            Keep
                        </button>
                    </div>
                ) : (
                    <button className="text-neutral-500 hover:text-neutral-300" onClick={() => setConfirmRemove(true)}>
                        Remove the model…
                    </button>
                )}
            </div>
        </div>
    );
}

const pct = (a: number) => `${Math.round(a * 100)}%`;
const RIGHT_HINT =
    "Shown a file with the tag and one without (from answers it wasn't learning from), how often it picks the one with the tag. 50% is a coin flip.";

/** Per tag: learned from its yes and no answers, then tested on answers it
 *  wasn't shown (main/modelLearner.ts). */
function Skills({ allRead, read }: { allRead: boolean; read: number }): JSX.Element {
    const { allTags } = useTags();
    const [skills, setSkills] = useState<SkillsState | null>(null);
    // Descriptions count in the learning: a changed one checks that tag again.
    // (And so does turning full coverage on or off.)
    const descriptions = allTags.map((t) => `${t.id}:${fullCoverage(t)}:${t.description ?? ""}:${t.description_off ?? 0}`).join("|");
    useEffect(() => {
        let live = true;
        window.api
            .modelLearn()
            .then((r) => live && setSkills(r))
            .catch(() => {});
        const off = window.api.onModelSkills((r) => live && setSkills({ ...r, list: [...r.list] }));
        return () => {
            live = false;
            off();
        };
        // Again once the library is all read (more answers are usable).
    }, [allRead, allRead ? read : 0, descriptions]);
    if (!skills) return <></>;
    const name = (id: number) => allTags.find((t) => t.id === id)?.name ?? "?";
    const order = { sees: 0, more: 1, cant: 2 };
    // Tags with a description but no answers yet get a row too.
    const described = allTags
        .filter((t) => t.description && !t.description_off && fullCoverage(t) && !skills.list.some((k) => k.id === t.id))
        .map((t): TagSkill => ({ id: t.id, yes: 0, no: 0, verdict: "more", auc: null }));
    const list = [...skills.list, ...(skills.done ? described : [])].sort(
        (a, b) => order[a.verdict] - order[b.verdict] || (b.auc ?? 0) - (a.auc ?? 0) || b.yes + b.no - (a.yes + a.no),
    );
    return (
        <div className="space-y-3">
            <div>
                <p className="mb-3 max-w-2xl text-xs text-emerald-300/90">
                    Ready: search and Similar in Browse, duplicates below. Files not read yet
                    join in as they're read.
                </p>
                <h3 className="text-sm font-semibold text-neutral-200">What it can see</h3>
                <p className="max-w-2xl text-xs text-neutral-500">
                    Only an assessment: nothing waits for it. Learned from each tag's answers (tags and noes), then
                    tested on answers it wasn't learning from. Tags with full coverage off are left out. Results are
                    kept; a tag is checked again after 10 new answers (or a fifth more), or a new description.
                    A description gives a tag a head start: with few answers the Model leans on the words, and less
                    as answers come in.
                    {!allRead && " Files not read yet aren't counted."}
                </p>
            </div>
            {list.length === 0 && skills.done ? (
                <p className="text-neutral-500">No tags have answers yet.</p>
            ) : (
                <table className="w-full text-sm">
                    <thead>
                        <tr className="border-b border-neutral-800 text-left text-xs text-neutral-500">
                            <th className="py-2 pr-4 font-normal">Tag</th>
                            <th className="py-2 pr-4 text-right font-normal">Answers</th>
                            <th className="py-2 pr-4 font-normal">Result</th>
                            <th className="py-2 text-right font-normal" title={RIGHT_HINT}>
                                Right
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {list.map((k) => (
                            <tr
                                key={k.id}
                                className={`border-b border-neutral-800/60 ${k.updating ? "opacity-50" : ""}`}
                            >
                                <td className="py-2 pr-4 text-neutral-200">
                                    <div>{name(k.id)}</div>
                                    <div className="mt-1">
                                        <TagDescription tagId={k.id} compact />
                                    </div>
                                </td>
                                <td className="py-2 pr-4 text-right tabular-nums text-neutral-400">
                                    {k.yes} yes · {k.no} no
                                </td>
                                <td className="py-2 pr-4">
                                    {k.updating ? (
                                        <span className="text-neutral-400">
                                            {skills.checking?.tagId === k.id ? "Checking again…" : "Waiting to check again"}
                                        </span>
                                    ) : k.verdict === "sees" ? (
                                        <span className="text-emerald-300">Can see it</span>
                                    ) : k.verdict === "cant" ? (
                                        <span className="text-red-300">Can't see it</span>
                                    ) : (
                                        <span className="text-neutral-400">
                                            Needs more answers
                                            <span className="text-neutral-500"> · {needs(k)}</span>
                                        </span>
                                    )}
                                    {!k.updating && k.newSince != null && (
                                        <div className="text-[11px] text-neutral-500">
                                            {k.newSince} new answer{k.newSince === 1 ? "" : "s"} since checked
                                        </div>
                                    )}
                                </td>
                                <td className="py-2 text-right tabular-nums text-neutral-400" title={RIGHT_HINT}>
                                    {k.auc == null ? "" : pct(k.auc)}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
            {skills.done && list.some((k) => k.newSince != null) && (
                <button
                    onClick={() =>
                        void window.api
                            .modelLearn(true)
                            .then((r) => setSkills({ ...r, list: [...r.list] }))
                            .catch(() => {})
                    }
                    className="rounded border border-neutral-700 px-2.5 py-1 text-xs text-neutral-300 hover:bg-neutral-800"
                >
                    Check again
                </button>
            )}
            {skills.checking && (
                <p className="text-xs tabular-nums text-neutral-500">
                    Checking tags · {skills.checking.done} of {skills.checking.total}
                    {skills.checking.tagId != null && ` · ${name(skills.checking.tagId)}`}
                </p>
            )}
        </div>
    );
}

/** What a tag without a result yet is short of. */
function needs(k: TagSkill): string {
    const yes = Math.max(0, 5 - k.yes);
    const no = Math.max(0, 5 - k.no);
    if (yes || no) return [yes && `${yes} more yes`, no && `${no} more no`].filter(Boolean).join(", ");
    return "not sure yet";
}

function Problem({
    title,
    detail,
    help,
    action,
    onAction,
}: {
    title: string;
    detail: string;
    help: string;
    action: string;
    onAction: () => void;
}): JSX.Element {
    return (
        <div className="space-y-3 rounded-md border border-red-900/70 bg-red-950/30 p-4 text-sm">
            <p className="font-medium text-red-200">{title}</p>
            {detail && <p className="break-words font-mono text-xs text-red-300/80">{detail}</p>}
            <p className="text-neutral-300">{help}</p>
            <button className={primary} onClick={onAction}>
                {action}
            </button>
        </div>
    );
}
