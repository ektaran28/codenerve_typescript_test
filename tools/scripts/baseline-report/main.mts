import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanCatalog } from "./catalog.mts";
import {
    helpText,
    parseOptions,
} from "./options.mts";
import { readPolicy } from "./policy.mts";
import { renderReport } from "./render.mts";
import { buildReport } from "./report.mts";
import {
    readSnapshot,
    serializeSnapshot,
    writeNewFile,
} from "./snapshot.mts";

export interface CLIHost {
    stdout: (text: string) => void | Promise<void>;
    stderr: (text: string) => void | Promise<void>;
    defaultRoot: string;
    signal?: AbortSignal;
}

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
export const defaultBaselineRoot = path.join(repoRoot, "tsc", "testdata", "baselines", "reference");

export async function runCLI(args: readonly string[], host: CLIHost): Promise<number> {
    try {
        const options = parseOptions(args, host.defaultRoot);
        if (options.help) {
            await host.stdout(helpText);
            return 0;
        }
        const scanOptions = { ...options.scan, signal: host.signal };
        const policy = options.policy ? await readPolicy(options.policy) : undefined;
        const current = options.inputSnapshot ? await readSnapshot(options.inputSnapshot) : await scanCatalog(options.root, scanOptions);
        const previous = options.compareSnapshot
            ? await readSnapshot(options.compareSnapshot)
            : options.compare ? await scanCatalog(options.compare, scanOptions) : undefined;
        const result = buildReport(current, previous, options, policy);
        const output = renderReport(result.report, options.format);
        if (options.saveSnapshot && options.output && path.resolve(options.saveSnapshot) === path.resolve(options.output)) {
            throw new Error("Report and snapshot output paths must differ");
        }
        if (options.saveSnapshot) await writeNewFile(options.saveSnapshot, serializeSnapshot(current));
        if (options.output) await writeNewFile(options.output, output);
        else await host.stdout(output);
        for (const notice of result.notices) await host.stderr(`${notice}\n`);
        return result.exitCode;
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await host.stderr(`baseline-report: ${message}\n`);
        return 2;
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const controller = new AbortController();
    const abort = () => controller.abort(new Error("Baseline report interrupted"));
    process.once("SIGINT", abort);
    try {
        process.exitCode = await runCLI(process.argv.slice(2), {
            defaultRoot: defaultBaselineRoot,
            stdout: text => new Promise<void>((resolve, reject) => process.stdout.write(text, error => error ? reject(error) : resolve())),
            stderr: text => new Promise<void>((resolve, reject) => process.stderr.write(text, error => error ? reject(error) : resolve())),
            signal: controller.signal,
        });
    }
    finally {
        process.off("SIGINT", abort);
    }
}
