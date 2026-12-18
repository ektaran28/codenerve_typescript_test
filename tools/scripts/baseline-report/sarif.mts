import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { diagnosticFingerprint } from "./compare.mts";
import {
    type Diagnostic,
    type Report,
} from "./model.mts";

export interface SarifRule {
    id: string;
    name: string;
    shortDescription: { text: string; };
    defaultConfiguration: { level: "error" | "warning" | "note"; };
    properties: { categories: string[]; };
}

export interface SarifArtifactLocation {
    uri: string;
    uriBaseId: string;
    index: number;
}

export interface SarifLocation {
    physicalLocation: {
        artifactLocation: SarifArtifactLocation;
        region: { startLine: number; };
    };
    message: { text: string; };
}

export interface SarifResult {
    ruleId: string;
    ruleIndex: number;
    level: "error" | "warning" | "note";
    message: { text: string; };
    locations: SarifLocation[];
    partialFingerprints: Record<string, string>;
    baselineState?: "new" | "absent";
    suppressions?: { kind: "external"; justification: string; status: "accepted"; }[];
    properties: {
        suite: string;
        sourceFile: string | undefined;
        sourceLine: number | undefined;
        sourceColumn: number | undefined;
        category: string;
        relatedInformation: string[];
    };
}

export interface SarifLog {
    $schema: string;
    version: "2.1.0";
    runs: {
        tool: {
            driver: {
                name: string;
                semanticVersion: string;
                informationUri: string;
                rules: SarifRule[];
            };
        };
        originalUriBaseIds: Record<string, { uri: string; }>;
        artifacts: { location: { uri: string; uriBaseId: string; }; }[];
        results: SarifResult[];
        invocations: {
            executionSuccessful: boolean;
            toolExecutionNotifications: {
                level: "error" | "warning";
                message: { text: string; };
            }[];
        }[];
        properties: { title: string; query: string; };
    }[];
}

export function artifactUri(name: string): string {
    return name.replaceAll("\\", "/").split("/").map(segment => encodeURIComponent(segment)).join("/");
}

export function sarifLevel(category: Diagnostic["category"]): "error" | "warning" | "note" {
    return category === "error" ? "error" : category === "warning" ? "warning" : "note";
}

export function createSarif(report: Report): SarifLog {
    const entries: { diagnostic: Diagnostic; state: "new" | "absent" | undefined; suppression?: string; }[] = report.comparison
        ? [
            ...report.comparison.added.map(diagnostic => ({ diagnostic, state: "new" as const })),
            ...report.comparison.removed.map(diagnostic => ({ diagnostic, state: "absent" as const })),
        ]
        : report.diagnostics.map(diagnostic => ({ diagnostic, state: undefined }));
    for (const entry of report.policy?.suppressed ?? []) entries.push({ diagnostic: entry.diagnostic, state: undefined, suppression: `${entry.ruleId}: ${entry.reason}` });
    const byCode = new Map<number, Diagnostic[]>();
    for (const { diagnostic } of entries) {
        const group = byCode.get(diagnostic.code);
        if (group) group.push(diagnostic);
        else byCode.set(diagnostic.code, [diagnostic]);
    }
    const sortedCodes = [...byCode.keys()].sort((a, b) => a - b);
    const ruleIndices = new Map(sortedCodes.map((code, index) => [code, index]));
    const rules = sortedCodes.map(code => {
        const values = byCode.get(code)!;
        const categories = [...new Set(values.map(value => value.category))].sort();
        const strongest = values.find(value => value.category === "error") ?? values.find(value => value.category === "warning") ?? values[0]!;
        return {
            id: `TS${code}`,
            name: `TypeScriptDiagnostic${code}`,
            shortDescription: { text: `TypeScript diagnostic TS${code}` },
            defaultConfiguration: { level: sarifLevel(strongest.category) },
            properties: { categories },
        };
    });
    const names = [...new Set(entries.map(entry => entry.diagnostic.baseline))].sort();
    const artifactIndices = new Map(names.map((name, index) => [name, index]));
    const results: SarifResult[] = entries.map(({ diagnostic, state, suppression }) => ({
        ruleId: `TS${diagnostic.code}`,
        ruleIndex: ruleIndices.get(diagnostic.code)!,
        level: sarifLevel(diagnostic.category),
        message: { text: diagnostic.message },
        locations: [{
            physicalLocation: {
                artifactLocation: {
                    uri: artifactUri(diagnostic.baseline),
                    uriBaseId: "BASELINES",
                    index: artifactIndices.get(diagnostic.baseline)!,
                },
                region: { startLine: diagnostic.headerLine },
            },
            message: { text: diagnostic.file === undefined ? "Global diagnostic" : `${diagnostic.file}(${diagnostic.line ?? 1},${diagnostic.column ?? 1})` },
        }],
        partialFingerprints: {
            "baselineDiagnostic/v1": createHash("sha256").update(diagnosticFingerprint(diagnostic)).digest("hex"),
        },
        ...(state ? { baselineState: state } : {}),
        ...(suppression ? { suppressions: [{ kind: "external" as const, justification: suppression, status: "accepted" as const }] } : {}),
        properties: {
            suite: diagnostic.suite,
            sourceFile: diagnostic.file,
            sourceLine: diagnostic.line,
            sourceColumn: diagnostic.column,
            category: diagnostic.category,
            relatedInformation: [...diagnostic.related],
        },
    }));
    const root = path.resolve(report.root);
    const rootUri = pathToFileURL(root.endsWith(path.sep) ? root : root + path.sep).href;
    return {
        $schema: "https://json.schemastore.org/sarif-2.1.0.json",
        version: "2.1.0",
        runs: [{
            tool: {
                driver: {
                    name: "TypeScript baseline report",
                    semanticVersion: "1.0.0",
                    informationUri: "https://github.com/microsoft/TypeScript",
                    rules,
                },
            },
            originalUriBaseIds: { BASELINES: { uri: rootUri } },
            artifacts: names.map(name => ({ location: { uri: artifactUri(name), uriBaseId: "BASELINES" } })),
            results,
            invocations: [{
                executionSuccessful: report.issues.every(issue => issue.severity !== "error"),
                toolExecutionNotifications: report.issues.map(issue => ({ level: issue.severity, message: { text: `${issue.baseline}:${issue.line}: ${issue.message}` } })),
            }],
            properties: { title: report.title, query: report.query },
        }],
    };
}

export function renderSarif(report: Report): string {
    return `${JSON.stringify(createSarif(report), undefined, 2)}\n`;
}
