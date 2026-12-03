// npm test: runs the tests (Vitest) inside Electron as Node, since
// better-sqlite3 is built for Electron. When Electron's CPU differs from
// this Node's (an x64 Node on Apple Silicon), npm installed Vitest's native
// helpers (rollup, esbuild) for the wrong one: the right ones are fetched
// once into .test-natives (outside node_modules, so npm never prunes them).
import { execFileSync, spawnSync } from "child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "fs";
import { createRequire } from "module";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "package.json"));
const electron = require("electron"); // the binary's path
const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };

const arch = execFileSync(electron, ["-p", "process.arch"], { env }).toString().trim();
if (arch !== process.arch) {
    const natives = join(root, ".test-natives", "node_modules");
    const version = (pkg) => JSON.parse(readFileSync(join(root, "node_modules", pkg, "package.json"), "utf8")).version;
    const wanted = [
        [`@rollup/rollup-${process.platform}-${arch}`, version("rollup")],
        [`@esbuild/${process.platform}-${arch}`, version("esbuild")],
    ];
    for (const [name, v] of wanted) {
        const dir = join(natives, name);
        const have = existsSync(join(dir, "package.json"))
            ? JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version
            : null;
        if (have === v) continue;
        console.log(`Fetching ${name}@${v} for Electron (${arch})…`);
        rmSync(dir, { recursive: true, force: true });
        mkdirSync(dir, { recursive: true });
        const tmp = join(root, ".test-natives");
        const out = execFileSync("npm", ["pack", `${name}@${v}`, "--silent"], { cwd: tmp }).toString().trim();
        const tgz = join(tmp, out.split("\n").pop());
        execFileSync("tar", ["-xzf", tgz, "-C", dir, "--strip-components=1"]);
        rmSync(tgz);
    }
    env.NODE_PATH = [natives, process.env.NODE_PATH].filter(Boolean).join(":");
    // esbuild finds its binary by package path; point it there directly.
    const bin = join(natives, `@esbuild/${process.platform}-${arch}`, "bin", "esbuild");
    if (existsSync(bin)) env.ESBUILD_BINARY_PATH = bin;
}

const vitest = join(root, "node_modules", "vitest", "vitest.mjs");
const r = spawnSync(electron, [vitest, "run", ...process.argv.slice(2)], { cwd: root, env, stdio: "inherit" });
process.exit(r.status ?? 1);
