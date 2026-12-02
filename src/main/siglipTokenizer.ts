// main/siglipTokenizer.ts
// SigLIP 2's text tokenizer (Gemma's BPE), read from the model's own
// tokenizer.json: spaces become "▁", the text is merged pair by pair in the
// order of the merge list, characters not in the vocabulary fall back to
// their UTF-8 bytes (<0xNN>), then <eos>, padded with <pad> to 64.

import { readFileSync } from "fs";

const LENGTH = 64;
const EOS = 1;
const PAD = 0;

export interface Tokenizer {
    encode: (text: string) => number[];
}

export function loadTokenizer(path: string): Tokenizer {
    const json = JSON.parse(readFileSync(path, "utf-8")) as {
        model: { vocab: Record<string, number>; merges: ([string, string] | string)[] };
    };
    const vocab = new Map(Object.entries(json.model.vocab));
    const ranks = new Map<string, number>();
    json.model.merges.forEach((m, i) => {
        const [a, b] = Array.isArray(m) ? m : m.split(" ");
        ranks.set(`${a}\u0000${b}`, i);
    });
    const unk = vocab.get("<unk>") ?? 3;

    const bpe = (word: string): string[] => {
        let parts = Array.from(word);
        while (parts.length > 1) {
            let best = -1;
            let bestRank = Infinity;
            for (let i = 0; i < parts.length - 1; i++) {
                const r = ranks.get(`${parts[i]}\u0000${parts[i + 1]}`);
                if (r !== undefined && r < bestRank) {
                    bestRank = r;
                    best = i;
                }
            }
            if (best < 0) break;
            parts = [...parts.slice(0, best), parts[best] + parts[best + 1], ...parts.slice(best + 2)];
        }
        return parts;
    };

    return {
        encode(text: string): number[] {
            const ids: number[] = [];
            for (const piece of bpe(text.replace(/ /g, "▁"))) {
                const id = vocab.get(piece);
                if (id !== undefined) {
                    ids.push(id);
                    continue;
                }
                // Byte fallback.
                for (const byte of Buffer.from(piece, "utf-8")) {
                    const hex = `<0x${byte.toString(16).toUpperCase().padStart(2, "0")}>`;
                    ids.push(vocab.get(hex) ?? unk);
                }
            }
            const out = [...ids.slice(0, LENGTH - 1), EOS];
            while (out.length < LENGTH) out.push(PAD);
            return out;
        },
    };
}
