// main/halfFloat.ts
// Embeddings are kept as 16-bit floats (half the space); read back here.

export function fromHalf(buf: Buffer, dim: number): Float32Array {
    const out = new Float32Array(dim);
    for (let i = 0; i < dim; i++) {
        const h = buf.readUInt16LE(i * 2);
        const s = h & 0x8000 ? -1 : 1;
        const e = (h >> 10) & 31;
        const f = h & 1023;
        out[i] = e === 0 ? s * 2 ** -14 * (f / 1024) : e === 31 ? s * Infinity : s * 2 ** (e - 15) * (1 + f / 1024);
    }
    return out;
}
