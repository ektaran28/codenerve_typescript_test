import type { ScanOptions } from "./catalog.mts";
import type { RegressionBudget } from "./compare.mts";
import type {
    GroupField,
    OutputFormat,
    SortField,
} from "./model.mts";
import { validatePolicyDate } from "./policy.mts";

export interface Options {
    help: boolean;
    root: string;
    compare: string | undefined;
    inputSnapshot: string | undefined;
    compareSnapshot: string | undefined;
    saveSnapshot: string | undefined;
    output: string | undefined;
    title: string;
    format: OutputFormat;
    group: GroupField;
    sort: SortField;
    ascending: boolean;
    query: string;
    policy: string | undefined;
    policyDate: string | undefined;
    limit: number;
    strict: boolean;
    failOnRegression: boolean;
    ignoreLocations: boolean;
    ignoreWhitespace: boolean;
    includeUnchanged: boolean;
    scan: ScanOptions;
    budget: RegressionBudget;
}

export class OptionError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "OptionError";
    }
}

function integer(value: string, name: string, minimum: number, maximum = Number.MAX_SAFE_INTEGER): number {
    if (!/^\d+$/.test(value)) throw new OptionError(`${name} expects an integer`);
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < minimum || number > maximum) throw new OptionError(`${name} must be between ${minimum} and ${maximum}`);
    return number;
}

function choice<T extends string>(value: string, choices: readonly T[], name: string): T {
    const result = choices.find(choice => choice === value);
    if (result === undefined) throw new OptionError(`${name} must be one of ${choices.join(", ")}`);
    return result;
}

export function parseOptions(args: readonly string[], defaultRoot: string): Options {
    const result: Options = {
        help: false,
        root: defaultRoot,
        compare: undefined,
        inputSnapshot: undefined,
        compareSnapshot: undefined,
        saveSnapshot: undefined,
        output: undefined,
        title: "TypeScript diagnostic baselines",
        format: "text",
        group: "code",
        sort: "count",
        ascending: false,
        query: "",
        policy: undefined,
        policyDate: undefined,
        limit: 30,
        strict: false,
        failOnRegression: false,
        ignoreLocations: false,
        ignoreWhitespace: false,
        includeUnchanged: false,
        scan: {},
        budget: {},
    };
    const seen = new Set<string>();
    const include: string[] = [];
    const exclude: string[] = [];
    const perCode = new Map<number, number>();
    let rootSpecified = false;
    let comparisonRequired = false;
    const booleans = new Set(["help", "ascending", "strict", "fail-on-regression", "ignore-locations", "ignore-whitespace", "include-unchanged"]);
    for (let index = 0; index < args.length; index++) {
        let argument = args[index]!;
        if (argument === "-h") argument = "--help";
        if (!argument.startsWith("--") || argument === "--") throw new OptionError(`Unexpected argument ${argument}`);
        const equals = argument.indexOf("=");
        const name = argument.slice(2, equals < 0 ? undefined : equals);
        if (seen.has(name) && name !== "include" && name !== "exclude" && name !== "budget") throw new OptionError(`Duplicate option --${name}`);
        seen.add(name);
        let value: string | undefined;
        if (booleans.has(name)) {
            if (equals >= 0) throw new OptionError(`--${name} does not take a value`);
        }
        else {
            value = equals >= 0 ? argument.slice(equals + 1) : args[++index];
            if (value === undefined || value === "" || value.startsWith("--")) throw new OptionError(`--${name} requires a value`);
        }
        switch (name) {
            case "help":
                result.help = true;
                break;
            case "root":
                result.root = value!;
                rootSpecified = true;
                break;
            case "compare":
                result.compare = value;
                break;
            case "snapshot":
                result.inputSnapshot = value;
                break;
            case "compare-snapshot":
                result.compareSnapshot = value;
                break;
            case "save-snapshot":
                result.saveSnapshot = value;
                break;
            case "output":
                result.output = value;
                break;
            case "title":
                result.title = value!;
                break;
            case "format":
                result.format = choice(value!, ["text", "json", "csv", "html", "sarif"], name);
                break;
            case "group":
                result.group = choice(value!, ["code", "category", "suite", "file", "baseline"], name);
                break;
            case "sort":
                result.sort = choice(value!, ["count", "key"], name);
                break;
            case "ascending":
                result.ascending = true;
                break;
            case "query":
                result.query = value!;
                break;
            case "policy":
                result.policy = value;
                break;
            case "policy-date":
                result.policyDate = validatePolicyDate(value!);
                break;
            case "limit":
                result.limit = integer(value!, name, 1, 1_000_000);
                break;
            case "strict":
                result.strict = true;
                break;
            case "fail-on-regression":
                result.failOnRegression = true;
                comparisonRequired = true;
                break;
            case "ignore-locations":
                result.ignoreLocations = true;
                comparisonRequired = true;
                break;
            case "ignore-whitespace":
                result.ignoreWhitespace = true;
                comparisonRequired = true;
                break;
            case "include-unchanged":
                result.includeUnchanged = true;
                comparisonRequired = true;
                break;
            case "include":
                include.push(value!);
                break;
            case "exclude":
                exclude.push(value!);
                break;
            case "concurrency":
                result.scan.concurrency = integer(value!, name, 1, 256);
                break;
            case "max-files":
                result.scan.maxFiles = integer(value!, name, 1);
                break;
            case "max-file-bytes":
                result.scan.maxFileBytes = integer(value!, name, 1);
                break;
            case "max-total-bytes":
                result.scan.maxTotalBytes = integer(value!, name, 1);
                break;
            case "max-diagnostics":
                result.scan.maxDiagnostics = integer(value!, name, 1);
                break;
            case "max-message-length":
                result.scan.maxMessageLength = integer(value!, name, 1);
                break;
            case "budget": {
                comparisonRequired = true;
                const parts = /^(total|TS\d+)=(\d+)$/.exec(value!);
                if (!parts) throw new OptionError("--budget expects total=N or TS1234=N");
                const allowed = integer(parts[2]!, name, 0);
                if (parts[1] === "total") {
                    if (result.budget.total !== undefined) throw new OptionError("Duplicate total budget");
                    result.budget.total = allowed;
                }
                else {
                    const code = integer(parts[1]!.slice(2), "diagnostic code", 1);
                    if (perCode.has(code)) throw new OptionError(`Duplicate budget for TS${code}`);
                    perCode.set(code, allowed);
                }
                break;
            }
            default:
                throw new OptionError(`Unknown option --${name}`);
        }
    }
    if (result.help) return result;
    if (result.policyDate && !result.policy) throw new OptionError("--policy-date requires --policy");
    if (result.inputSnapshot && rootSpecified) throw new OptionError("--root and --snapshot cannot be combined");
    if (result.compare && result.compareSnapshot) throw new OptionError("--compare and --compare-snapshot cannot be combined");
    if (comparisonRequired && !result.compare && !result.compareSnapshot) throw new OptionError("Comparison options require --compare or --compare-snapshot");
    if (result.output && result.saveSnapshot && result.output === result.saveSnapshot) throw new OptionError("Report and snapshot output paths must differ");
    if (include.length) result.scan.include = include;
    if (exclude.length) result.scan.exclude = exclude;
    if (perCode.size) result.budget.perCode = perCode;
    return result;
}

export const helpText = `TypeScript diagnostic baseline report

Usage:
  npm run baseline:report -- [options]

Inputs:
  --root DIR                 Baseline directory (defaults to reference baselines)
  --compare DIR              Compare the old directory with --root as the new one
  --snapshot FILE            Read a previously saved catalog instead of scanning
  --compare-snapshot FILE    Use a saved catalog as the old input
  --save-snapshot FILE       Save the unfiltered current catalog to a new file
  --include GLOB             Include files; repeatable, default **/*.errors.txt
  --exclude GLOB             Exclude files; repeatable, paths relative to input
  --policy FILE              Apply a version 1 JSON diagnostic suppression policy
  --policy-date YYYY-MM-DD   Evaluate rule expiry on this UTC date (default today)

Selection and display:
  --query EXPR               Filter diagnostics on both sides of a comparison
  --group FIELD              code, category, suite, file, or baseline
  --sort FIELD               count or key
  --ascending                Sort groups in ascending order
  --limit N                  Maximum rows in text sections (default 30)
  --format FORMAT            text, json, csv, html, or sarif
  --output FILE              Write to a new file instead of stdout
  --title TEXT               Report title

Comparison:
  --ignore-locations         Match moved diagnostics by source file and message
  --ignore-whitespace        Collapse message whitespace while matching
  --include-unchanged        Include unchanged files in comparison tables
  --fail-on-regression       Exit 1 if any matching diagnostics were added
  --budget total=N           Allow up to N added diagnostics
  --budget TS1234=N          Allow up to N added diagnostics of one code

Resource limits:
  --concurrency N            Concurrent reads, 1..256 (default 8)
  --max-files N              Maximum matching files (default 100000)
  --max-file-bytes N         Maximum bytes per baseline (default 16777216)
  --max-total-bytes N        Maximum bytes per input (default 536870912)
  --max-diagnostics N        Maximum diagnostics per baseline (default 100000)
  --max-message-length N     Maximum characters per diagnostic (default 1000000)
  --strict                   Exit 2 if scanning or parsing produced issues
  --help, -h                 Show this help

Query syntax:
  code:TS2322 and suite:compiler
  file:**/*.tsx or category:warning
  message:"not assignable" and not code=2304
  (code>=2300 and code<2400) line>1

Text matching is case-insensitive; adjacent terms imply AND.
AND binds more tightly than OR. Quote values containing spaces or colons.
Numeric fields: code, line, column. Text fields: file, baseline, suite,
category, message. Path predicates support *, **, and ? globs.

Comparisons treat both inputs as complete catalogs. Missing files count as
removed; a sparse local-baseline directory is not a complete new input.
Output files are never overwritten. JSON and CSV retain all selected rows;
the text --limit does not truncate machine-readable output or HTML data.
Policies run after query selection on each input independently. Rule selectors
are combined with AND; entries in a selector array use OR. Baseline glob
selectors are case-sensitive. The first eligible rule suppresses a diagnostic.
Rules are inactive on their expires date and afterward. A rule's maxMatches
limit applies across the entire selected catalog, including duplicate diagnostics.
JSON, HTML, CSV, and SARIF retain current suppressed diagnostics for audit.
Text output lists rule counts. Saved snapshots always contain unfiltered input.
Exit codes: 0 success, 1 regression/budget exceeded, 2 invalid input or strict issues.
`;
