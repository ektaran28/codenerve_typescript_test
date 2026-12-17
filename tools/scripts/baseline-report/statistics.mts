import type { Distribution } from "./model.mts";

function finiteValues(values: readonly number[]): number[] {
    for (const value of values) {
        if (!Number.isFinite(value)) throw new RangeError("Statistics require finite values");
    }
    return [...values].sort((a, b) => a - b);
}

function quantileSorted(sorted: readonly number[], probability: number): number {
    if (sorted.length === 0) return 0;
    const position = (sorted.length - 1) * probability;
    const lower = Math.floor(position);
    const fraction = position - lower;
    return sorted[lower]! + ((sorted[lower + 1] ?? sorted[lower]!) - sorted[lower]!) * fraction;
}

export function quantile(values: readonly number[], probability: number): number {
    if (!Number.isFinite(probability) || probability < 0 || probability > 1) {
        throw new RangeError("Quantile probability must be between zero and one");
    }
    return quantileSorted(finiteValues(values), probability);
}

export function distribution(values: readonly number[]): Distribution {
    const sorted = finiteValues(values);
    let mean = 0;
    let squaredDeviations = 0;
    let count = 0;
    let sum = 0;
    for (const value of sorted) {
        count++;
        sum += value;
        const delta = value - mean;
        mean += delta / count;
        squaredDeviations += delta * (value - mean);
    }
    return {
        count,
        sum,
        minimum: sorted[0] ?? 0,
        maximum: sorted.at(-1) ?? 0,
        mean,
        median: quantileSorted(sorted, 0.5),
        p90: quantileSorted(sorted, 0.9),
        p95: quantileSorted(sorted, 0.95),
        p99: quantileSorted(sorted, 0.99),
        standardDeviation: count === 0 ? 0 : Math.sqrt(Math.max(0, squaredDeviations / count)),
    };
}

export interface HistogramBucket {
    lower: number;
    upper: number;
    count: number;
    inclusiveUpper: boolean;
}

export function histogram(values: readonly number[], bucketCount = 10): HistogramBucket[] {
    if (!Number.isSafeInteger(bucketCount) || bucketCount < 1 || bucketCount > 1000) {
        throw new RangeError("Histogram bucket count must be between 1 and 1000");
    }
    const sorted = finiteValues(values);
    if (sorted.length === 0) return [];
    const minimum = sorted[0]!;
    const maximum = sorted.at(-1)!;
    if (minimum === maximum) return [{ lower: minimum, upper: maximum, count: sorted.length, inclusiveUpper: true }];
    const width = (maximum - minimum) / bucketCount;
    const buckets = Array.from({ length: bucketCount }, (_, index) => ({
        lower: minimum + index * width,
        upper: index === bucketCount - 1 ? maximum : minimum + (index + 1) * width,
        count: 0,
        inclusiveUpper: index === bucketCount - 1,
    }));
    for (const value of sorted) {
        const index = Math.min(bucketCount - 1, Math.floor((value - minimum) / width));
        buckets[index]!.count++;
    }
    return buckets;
}

export function formatNumber(value: number, digits = 2): string {
    if (!Number.isFinite(value)) return "n/a";
    if (!Number.isInteger(digits) || digits < 0 || digits > 12) throw new RangeError("Invalid precision");
    return value.toFixed(digits).replace(/\.?0+$/, match => match.startsWith(".") ? "" : match).replace(/(\.\d*?)0+$/, "$1");
}

export function formatPercent(value: number | undefined): string {
    return value === undefined ? "new" : `${value > 0 ? "+" : ""}${formatNumber(value)}%`;
}

export function formatBytes(value: number): string {
    if (!Number.isFinite(value) || value < 0) throw new RangeError("Byte count must be nonnegative");
    const units = ["B", "KiB", "MiB", "GiB", "TiB"];
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }
    return `${formatNumber(value)} ${units[unit]}`;
}
