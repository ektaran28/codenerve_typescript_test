import {
    type Baseline,
    type Category,
    type Diagnostic,
    isCategory,
    type ParseIssue,
    type SourceSection,
    suiteOf,
} from "./model.mts";

export interface ParseOptions {
    maxDiagnostics?: number;
    maxMessageLength?: number;
    checkSectionCounts?: boolean;
}

interface Header {
    file: string | undefined;
    line: number | undefined;
    column: number | undefined;
    category: Category;
    code: number;
    message: string;
}

const locatedHeader = /^(.*)\((\d+|--),(\d+|--)\): (error|warning|suggestion|message) TS(\d+): ?(.*)$/;
const prettyHeader = /^(.*):(\d+):(\d+) - (error|warning|suggestion|message) TS(\d+): ?(.*)$/;
const globalHeader = /^(error|warning|suggestion|message) TS(\d+): ?(.*)$/;
const sourceSection = /^==== (.*) \((\d+) errors?\) ====$/;
const ansiSequence = /\u001b\[[0-?]*[ -/]*[@-~]/g;

export function stripAnsi(text: string): string {
    return text.replace(ansiSequence, "");
}

export function normalizeMessage(text: string): string {
    return text.replaceAll("\r\n", "\n").replace(/[ \t]+$/gm, "").trimEnd();
}

export function parseDiagnosticHeader(text: string): Header | undefined {
    const located = locatedHeader.exec(text) ?? prettyHeader.exec(text);
    if (located) {
        const line = located[2] === "--" ? undefined : Number(located[2]);
        const column = located[3] === "--" ? undefined : Number(located[3]);
        const code = Number(located[5]);
        if ((line === undefined) !== (column === undefined)) return undefined;
        if ((line !== undefined && !validPositiveInteger(line)) || (column !== undefined && !validPositiveInteger(column)) || !validPositiveInteger(code)) return undefined;
        const category = located[4]!;
        if (!isCategory(category)) return undefined;
        return {
            file: located[1],
            line,
            column,
            category,
            code,
            message: located[6]!,
        };
    }
    const global = globalHeader.exec(text);
    if (!global) return undefined;
    const category = global[1]!;
    const code = Number(global[2]);
    if (!isCategory(category) || !validPositiveInteger(code)) return undefined;
    return {
        file: undefined,
        line: undefined,
        column: undefined,
        category,
        code,
        message: global[3]!,
    };
}

function validPositiveInteger(value: number): boolean {
    return Number.isSafeInteger(value) && value > 0;
}

export function parseBaseline(name: string, content: string, options: ParseOptions = {}): Baseline {
    const maxDiagnostics = options.maxDiagnostics ?? 100_000;
    const maxMessageLength = options.maxMessageLength ?? 1_000_000;
    if (!validPositiveInteger(maxDiagnostics)) throw new RangeError("maxDiagnostics must be a positive integer");
    if (!validPositiveInteger(maxMessageLength)) throw new RangeError("maxMessageLength must be a positive integer");
    const normalizedName = name.replaceAll("\\", "/");
    const suite = suiteOf(normalizedName);
    const text = stripAnsi(content.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n"));
    const lines = text.split("\n");
    const diagnostics: Diagnostic[] = [];
    const sections: SourceSection[] = [];
    const issues: ParseIssue[] = [];
    let current: Diagnostic | undefined;
    let currentPretty = false;
    let section: SourceSection | undefined;
    let annotated = false;
    let previousMarker: string | undefined;
    let limitReported = false;

    const issue = (line: number, message: string, severity: ParseIssue["severity"] = "warning") => {
        issues.push({ baseline: normalizedName, line, severity, message });
    };

    const finishDiagnostic = () => {
        if (!current) return;
        current.message = normalizeMessage(current.message);
        diagnostics.push(current);
        current = undefined;
        currentPretty = false;
    };

    for (let index = 0; index < lines.length; index++) {
        const line = lines[index]!;
        const lineNumber = index + 1;
        const sectionMatch = sourceSection.exec(line);
        if (sectionMatch) {
            finishDiagnostic();
            annotated = true;
            previousMarker = undefined;
            section = {
                file: sectionMatch[1]!,
                declaredErrors: Number(sectionMatch[2]),
                annotatedErrors: 0,
                headerLine: lineNumber,
            };
            if (!Number.isSafeInteger(section.declaredErrors)) issue(lineNumber, "Invalid section diagnostic count", "error");
            sections.push(section);
            continue;
        }

        if (!annotated && /^!!! (?:error|warning|suggestion|message) TS\d+:/.test(line)) {
            finishDiagnostic();
            annotated = true;
        }
        if (annotated) {
            const marker = /^!!! (?:error|warning|suggestion|message) TS(\d+):/.exec(line);
            if (marker) {
                if (section && previousMarker !== marker[1]) section.annotatedErrors++;
                previousMarker = marker[1];
            }
            else {
                previousMarker = undefined;
            }
            continue;
        }

        const header = parseDiagnosticHeader(line);
        if (header) {
            finishDiagnostic();
            if (diagnostics.length >= maxDiagnostics) {
                if (!limitReported) {
                    issue(lineNumber, `Diagnostic limit of ${maxDiagnostics} exceeded`, "error");
                    limitReported = true;
                }
                continue;
            }
            current = {
                baseline: normalizedName,
                suite,
                ...header,
                related: [],
                headerLine: lineNumber,
            };
            currentPretty = prettyHeader.test(line);
            if (current.message.length > maxMessageLength) {
                current.message = current.message.slice(0, maxMessageLength);
                issue(lineNumber, "Diagnostic message was truncated", "error");
            }
            continue;
        }

        if (current && currentPretty) {
            const related = /^\s+(.+):(\d+):(\d+) - (.*)$/.exec(line);
            if (related) {
                current.related.push(`${related[1]}(${related[2]},${related[3]}): ${related[4]}`);
                continue;
            }
            if (/^\s*\d+\s/.test(line) || /^\s*~+\s*$/.test(line)) continue;
        }
        if (current && /^\s+\S/.test(line)) {
            const related = /^\s+(.+\(\d+,\d+\)): (.*)$/.exec(line);
            if (related) {
                current.related.push(line.trim());
            }
            else if (current.message.length + line.length + 1 <= maxMessageLength) {
                current.message += `\n${line}`;
            }
            else {
                issue(lineNumber, "Diagnostic continuation exceeds message limit", "error");
            }
            continue;
        }

        if (line.trim() === "") continue;
        finishDiagnostic();
        if (/\bTS\d+:/.test(line)) issue(lineNumber, "Unrecognized diagnostic header");
        else if (line !== "<no content>") issue(lineNumber, "Unexpected text before source annotations");
    }
    finishDiagnostic();

    if (options.checkSectionCounts) {
        for (const value of sections) {
            if (value.declaredErrors !== value.annotatedErrors) {
                issue(value.headerLine, `Section declares ${value.declaredErrors} diagnostics but has ${value.annotatedErrors} annotation groups`);
            }
        }
    }

    return {
        name: normalizedName,
        suite,
        bytes: Buffer.byteLength(content, "utf8"),
        lineCount: content === "" ? 0 : lines.length - (text.endsWith("\n") ? 1 : 0),
        diagnostics,
        sections,
        issues,
    };
}

export function diagnosticLocation(diagnostic: Diagnostic): string {
    if (diagnostic.file === undefined) return "<global>";
    if (diagnostic.line === undefined) return diagnostic.file;
    return `${diagnostic.file}(${diagnostic.line},${diagnostic.column ?? 1})`;
}

export function diagnosticLabel(diagnostic: Diagnostic): string {
    return `${diagnosticLocation(diagnostic)}: ${diagnostic.category} TS${diagnostic.code}: ${diagnostic.message}`;
}

export function baselineDiagnostics(baselines: readonly Baseline[]): Diagnostic[] {
    return baselines.flatMap(baseline => baseline.diagnostics);
}
