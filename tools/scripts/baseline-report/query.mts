import type { Diagnostic } from "./model.mts";

export class QueryError extends Error {
    readonly position: number;
    constructor(message: string, position: number) {
        super(`${message} at character ${position + 1}`);
        this.name = "QueryError";
        this.position = position;
    }
}

type TokenKind = "word" | "string" | "and" | "or" | "not" | "open" | "close" | "operator" | "end";
export interface Token {
    kind: TokenKind;
    text: string;
    position: number;
}

export type QueryNode =
    | { kind: "all"; }
    | { kind: "text"; value: string; }
    | { kind: "predicate"; field: string; operator: string; value: string; position: number; }
    | { kind: "not"; child: QueryNode; }
    | { kind: "and" | "or"; left: QueryNode; right: QueryNode; };

export interface CompiledQuery {
    source: string;
    tree: QueryNode;
    matches: (diagnostic: Diagnostic) => boolean;
}

const textFields = new Set(["file", "baseline", "suite", "category", "message"]);
const numericFields = new Set(["code", "line", "column"]);
const operators = new Set([":", "=", "!=", ">", ">=", "<", "<="]);

export function tokenizeQuery(source: string): Token[] {
    if (source.length > 16_384) throw new QueryError("Query exceeds 16384 characters", 16_384);
    const tokens: Token[] = [];
    let index = 0;
    while (index < source.length) {
        const char = source[index]!;
        if (/\s/.test(char)) {
            index++;
            continue;
        }
        const position = index;
        if (char === "(" || char === ")") {
            tokens.push({ kind: char === "(" ? "open" : "close", text: char, position });
            index++;
            continue;
        }
        if (char === '"' || char === "'") {
            const quote = char;
            let text = "";
            let closed = false;
            index++;
            while (index < source.length) {
                const value = source[index++]!;
                if (value === quote) {
                    closed = true;
                    break;
                }
                if (value === "\\") {
                    const escaped = source[index++];
                    if (escaped === undefined) throw new QueryError("Unfinished escape", index - 1);
                    switch (escaped) {
                        case "n":
                            text += "\n";
                            break;
                        case "r":
                            text += "\r";
                            break;
                        case "t":
                            text += "\t";
                            break;
                        case "\\":
                            text += "\\";
                            break;
                        case '"':
                            text += '"';
                            break;
                        case "'":
                            text += "'";
                            break;
                        default:
                            throw new QueryError(`Unknown escape \\${escaped}`, index - 2);
                    }
                }
                else text += value;
            }
            if (!closed) throw new QueryError("Unterminated quoted value", position);
            tokens.push({ kind: "string", text, position });
            continue;
        }
        const pair = source.slice(index, index + 2);
        if (pair === "&&" || pair === "||") {
            tokens.push({ kind: pair === "&&" ? "and" : "or", text: pair, position });
            index += 2;
            continue;
        }
        if (operators.has(pair)) {
            tokens.push({ kind: "operator", text: pair, position });
            index += 2;
            continue;
        }
        if (operators.has(char)) {
            tokens.push({ kind: "operator", text: char, position });
            index++;
            continue;
        }
        if (char === "!") {
            tokens.push({ kind: "not", text: char, position });
            index++;
            continue;
        }
        if (char === "&" || char === "|") throw new QueryError(`Use ${char}${char}`, position);
        while (index < source.length && !/[\s():=!<>"'&|]/.test(source[index]!)) index++;
        if (index === position) throw new QueryError(`Unexpected character ${char}`, position);
        const text = source.slice(position, index);
        const lower = text.toLowerCase();
        tokens.push({ kind: lower === "and" || lower === "or" || lower === "not" ? lower : "word", text, position });
    }
    tokens.push({ kind: "end", text: "", position: source.length });
    return tokens;
}

export function parseQuery(source: string): QueryNode {
    const tokens = tokenizeQuery(source);
    let index = 0;
    let depth = 0;
    const peek = () => tokens[index]!;
    const take = () => tokens[index++]!;
    if (peek().kind === "end") return { kind: "all" };

    function primary(): QueryNode {
        if (++depth > 64) throw new QueryError("Query nesting exceeds 64 levels", peek().position);
        try {
            if (peek().kind === "not") {
                take();
                return { kind: "not", child: primary() };
            }
            if (peek().kind === "open") {
                take();
                const result = disjunction();
                if (peek().kind !== "close") throw new QueryError("Expected closing parenthesis", peek().position);
                take();
                return result;
            }
            const token = take();
            if (token.kind !== "word" && token.kind !== "string") throw new QueryError("Expected a search term", token.position);
            if (token.kind === "word" && peek().kind === "operator") {
                const operator = take();
                const value = take();
                if (value.kind !== "word" && value.kind !== "string") throw new QueryError("Expected a predicate value", value.position);
                return { kind: "predicate", field: token.text.toLowerCase(), operator: operator.text, value: value.text, position: token.position };
            }
            return { kind: "text", value: token.text };
        }
        finally {
            depth--;
        }
    }

    function conjunction(): QueryNode {
        let left = primary();
        while (peek().kind === "and" || peek().kind === "word" || peek().kind === "string" || peek().kind === "not" || peek().kind === "open") {
            if (peek().kind === "and") take();
            left = { kind: "and", left, right: primary() };
        }
        return left;
    }

    function disjunction(): QueryNode {
        let left = conjunction();
        while (peek().kind === "or") {
            take();
            left = { kind: "or", left, right: conjunction() };
        }
        return left;
    }

    const result = disjunction();
    if (peek().kind !== "end") throw new QueryError("Unexpected token", peek().position);
    return result;
}

export function compileGlob(pattern: string, caseSensitive = true): (value: string) => boolean {
    if (pattern.length > 1024) throw new RangeError("Glob exceeds 1024 characters");
    let expression = "^";
    const normalized = pattern.replaceAll("\\", "/");
    for (let index = 0; index < normalized.length; index++) {
        const char = normalized[index]!;
        if (char === "*") {
            if (normalized[index + 1] === "*") {
                index++;
                if (normalized[index + 1] === "/") {
                    expression += "(?:.*/)?";
                    index++;
                }
                else expression += ".*";
            }
            else expression += "[^/]*";
        }
        else if (char === "?") expression += "[^/]";
        else expression += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
    const regex = new RegExp(`${expression}$`, caseSensitive ? "" : "i");
    return value => regex.test(value.replaceAll("\\", "/"));
}

function numericPredicate(field: string, operator: string, text: string, position: number): (diagnostic: Diagnostic) => boolean {
    const value = Number(field === "code" ? text.replace(/^TS/i, "") : text);
    if (text.trim() === "" || !Number.isSafeInteger(value) || value < 0) throw new QueryError("Expected a nonnegative integer", position);
    return diagnostic => {
        const actual = field === "code" ? diagnostic.code : field === "line" ? diagnostic.line : diagnostic.column;
        if (actual === undefined) return false;
        switch (operator) {
            case ":":
            case "=":
                return actual === value;
            case "!=":
                return actual !== value;
            case ">":
                return actual > value;
            case ">=":
                return actual >= value;
            case "<":
                return actual < value;
            case "<=":
                return actual <= value;
            default:
                throw new QueryError("Unsupported numeric operator", position);
        }
    };
}

function textPredicate(field: string, operator: string, value: string, position: number): (diagnostic: Diagnostic) => boolean {
    if (operator !== ":" && operator !== "=" && operator !== "!=") throw new QueryError("Text fields support :, =, and !=", position);
    const normalized = value.toLowerCase();
    const isPath = field === "file" || field === "baseline";
    const glob = isPath && /[*?]/.test(value) ? compileGlob(value, false) : undefined;
    return diagnostic => {
        const actual = diagnostic[field as "file" | "baseline" | "suite" | "category" | "message"];
        if (actual === undefined) return false;
        const text = actual.toLowerCase();
        const matches = glob ? glob(actual) : operator === ":" ? text.includes(normalized) : text === normalized;
        return operator === "!=" ? !matches : matches;
    };
}

function compileNode(node: QueryNode): (diagnostic: Diagnostic) => boolean {
    switch (node.kind) {
        case "all":
            return () => true;
        case "text": {
            const text = node.value.toLowerCase();
            return diagnostic => [diagnostic.baseline, diagnostic.file ?? "", diagnostic.message, `TS${diagnostic.code}`].some(value => value.toLowerCase().includes(text));
        }
        case "predicate":
            if (numericFields.has(node.field)) return numericPredicate(node.field, node.operator, node.value, node.position);
            if (textFields.has(node.field)) return textPredicate(node.field, node.operator, node.value, node.position);
            throw new QueryError(`Unknown field ${node.field}`, node.position);
        case "not": {
            const child = compileNode(node.child);
            return diagnostic => !child(diagnostic);
        }
        case "and": {
            const left = compileNode(node.left);
            const right = compileNode(node.right);
            return diagnostic => left(diagnostic) && right(diagnostic);
        }
        case "or": {
            const left = compileNode(node.left);
            const right = compileNode(node.right);
            return diagnostic => left(diagnostic) || right(diagnostic);
        }
    }
}

export function compileQuery(source: string): CompiledQuery {
    const tree = parseQuery(source);
    return { source, tree, matches: compileNode(tree) };
}
