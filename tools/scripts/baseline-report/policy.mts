import fs from "node:fs/promises";
import {
    type Category,
    type Diagnostic,
    isCategory,
} from "./model.mts";
import {
    compileGlob,
    compileQuery,
} from "./query.mts";

export interface SuppressionRule {
    id: string;
    reason: string;
    codes?: number[];
    categories?: Category[];
    baselines?: string[];
    query?: string;
    expires?: string;
    maxMatches?: number;
}

export interface SuppressionPolicy {
    version: 1;
    rules: SuppressionRule[];
}

export interface SuppressedDiagnostic {
    diagnostic: Diagnostic;
    ruleId: string;
    reason: string;
}

export interface RuleEvaluation {
    id: string;
    reason: string;
    expires: string | undefined;
    maxMatches: number | undefined;
    expired: boolean;
    matched: number;
    suppressed: number;
    limited: number;
}

export interface PolicyEvaluation {
    date: string;
    kept: Diagnostic[];
    suppressed: SuppressedDiagnostic[];
    rules: RuleEvaluation[];
}

export interface PolicyAudit {
    date: string;
    suppressed: SuppressedDiagnostic[];
    rules: RuleEvaluation[];
    previousSuppressed: number;
}

export class PolicyError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "PolicyError";
    }
}

function record(value: unknown, label: string): Record<string, unknown> {
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new PolicyError(`${label} must be an object`);
    return value as Record<string, unknown>;
}

function text(value: unknown, label: string): string {
    if (typeof value !== "string" || value.trim() === "" || value.length > 4096) throw new PolicyError(`${label} must be a nonempty string of at most 4096 characters`);
    return value;
}

function list<T>(value: unknown, label: string, read: (value: unknown) => T): T[] | undefined {
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.length === 0 || value.length > 1000) throw new PolicyError(`${label} must be an array of 1..1000 entries`);
    const values = value.map(read);
    if (new Set(values).size !== values.length) throw new PolicyError(`${label} must not contain duplicate entries`);
    return values;
}

export function validatePolicyDate(value: string): string {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new PolicyError("Policy dates must use YYYY-MM-DD");
    const date = new Date(`${value}T00:00:00.000Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new PolicyError(`Invalid policy date ${value}`);
    return value;
}

function readRule(value: unknown, index: number): SuppressionRule {
    const rule = record(value, `rule ${index + 1}`);
    const allowed = new Set(["id", "reason", "codes", "categories", "baselines", "query", "expires", "maxMatches"]);
    for (const key of Object.keys(rule)) {
        if (!allowed.has(key)) throw new PolicyError(`Unknown rule field ${key}`);
    }
    const id = text(rule.id, "Rule id");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) throw new PolicyError("Rule ids must contain 1..128 letters, digits, dots, underscores, or hyphens");
    const codes = list(rule.codes, "Rule codes", value => {
        if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new PolicyError("Rule codes must be positive integers");
        return value;
    });
    const categories = list(rule.categories, "Rule categories", value => {
        if (typeof value !== "string" || !isCategory(value)) throw new PolicyError("Unknown rule category");
        return value;
    });
    const baselines = list(rule.baselines, "Rule baselines", value => {
        const pattern = text(value, "Baseline pattern");
        compileGlob(pattern);
        return pattern;
    });
    const query = rule.query === undefined ? undefined : text(rule.query, "Rule query");
    if (query !== undefined) compileQuery(query);
    if (codes === undefined && categories === undefined && baselines === undefined && query === undefined) throw new PolicyError("Rules must specify at least one diagnostic selector");
    const expires = rule.expires === undefined ? undefined : validatePolicyDate(text(rule.expires, "Rule expiry"));
    const maxMatches = rule.maxMatches;
    if (maxMatches !== undefined && (typeof maxMatches !== "number" || !Number.isSafeInteger(maxMatches) || maxMatches < 0)) throw new PolicyError("maxMatches must be a nonnegative integer");
    return { id, reason: text(rule.reason, "Rule reason"), codes, categories, baselines, query, expires, maxMatches: maxMatches as number | undefined };
}

export function parsePolicy(content: string): SuppressionPolicy {
    let parsed: unknown;
    try {
        parsed = JSON.parse(content);
    }
    catch {
        throw new PolicyError("Policy is not valid JSON");
    }
    const policy = record(parsed, "Policy");
    for (const key of Object.keys(policy)) {
        if (key !== "version" && key !== "rules") throw new PolicyError(`Unknown policy field ${key}`);
    }
    if (policy.version !== 1) throw new PolicyError("Unsupported policy version");
    if (!Array.isArray(policy.rules) || policy.rules.length > 1000) throw new PolicyError("Policy rules must be an array of at most 1000 rules");
    const rules = policy.rules.map(readRule);
    const ids = new Set<string>();
    for (const rule of rules) {
        if (ids.has(rule.id)) throw new PolicyError(`Duplicate policy rule ${rule.id}`);
        ids.add(rule.id);
    }
    return { version: 1, rules };
}

export async function readPolicy(fileName: string, maxBytes = 1024 * 1024): Promise<SuppressionPolicy> {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError("Policy byte limit must be positive");
    const stat = await fs.stat(fileName);
    if (!stat.isFile() || stat.size > maxBytes) throw new PolicyError("Policy is not a file or exceeds the size limit");
    const content = await fs.readFile(fileName, "utf8");
    if (Buffer.byteLength(content) > maxBytes) throw new PolicyError("Policy exceeds the size limit");
    return parsePolicy(content);
}

export function evaluatePolicy(diagnostics: readonly Diagnostic[], policy: SuppressionPolicy, date: string): PolicyEvaluation {
    validatePolicyDate(date);
    const compiled = policy.rules.map(rule => {
        const paths = rule.baselines?.map(pattern => compileGlob(pattern, false));
        const query = rule.query === undefined ? undefined : compileQuery(rule.query);
        return {
            rule,
            matches: (diagnostic: Diagnostic) =>
                (rule.codes === undefined || rule.codes.includes(diagnostic.code))
                && (rule.categories === undefined || rule.categories.includes(diagnostic.category))
                && (paths === undefined || paths.some(matches => matches(diagnostic.baseline)))
                && (query === undefined || query.matches(diagnostic)),
            audit: {
                id: rule.id,
                reason: rule.reason,
                expires: rule.expires,
                maxMatches: rule.maxMatches,
                expired: rule.expires !== undefined && rule.expires < date,
                matched: 0,
                suppressed: 0,
                limited: 0,
            },
        };
    });
    const kept: Diagnostic[] = [];
    const suppressed: SuppressedDiagnostic[] = [];
    const used = new Map<string, number>();
    for (const diagnostic of diagnostics) {
        let match: SuppressedDiagnostic | undefined;
        for (const { rule, audit, matches } of compiled) {
            if (audit.expired || !matches(diagnostic)) continue;
            audit.matched++;
            const key = JSON.stringify([rule.id, diagnostic.baseline]);
            const count = used.get(key) ?? 0;
            if (rule.maxMatches !== undefined && count >= rule.maxMatches) {
                audit.limited++;
                continue;
            }
            used.set(key, count + 1);
            audit.suppressed++;
            match = { diagnostic, ruleId: rule.id, reason: rule.reason };
            break;
        }
        if (match) suppressed.push(match);
        else kept.push(diagnostic);
    }
    return { date, kept, suppressed, rules: compiled.map(entry => entry.audit) };
}
