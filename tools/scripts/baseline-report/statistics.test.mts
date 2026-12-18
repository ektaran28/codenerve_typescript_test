import assert from "node:assert/strict";
import { test } from "node:test";
import {
    distribution,
    formatBytes,
    formatNumber,
    formatPercent,
    histogram,
    quantile,
} from "./statistics.mts";

test("empty distributions contain finite zeroes", () => {
    const result = distribution([]);
    assert.equal(result.count, 0);
    for (const value of Object.values(result)) assert.equal(value, 0);
    assert.equal(quantile([], 0.5), 0);
});

test("one value defines every quantile and has zero variance", () => {
    const result = distribution([7]);
    assert.equal(result.mean, 7);
    assert.equal(result.median, 7);
    assert.equal(result.p90, 7);
    assert.equal(result.minimum, 7);
    assert.equal(result.maximum, 7);
    assert.equal(result.standardDeviation, 0);
});

test("even medians interpolate between the middle observations", () => {
    const result = distribution([4, 1, 3, 2]);
    assert.equal(result.sum, 10);
    assert.equal(result.mean, 2.5);
    assert.equal(result.median, 2.5);
    assert.equal(result.standardDeviation, Math.sqrt(1.25));
    assert.equal(result.p90, 3.7);
});

test("quantiles use endpoints at zero and one", () => {
    assert.equal(quantile([9, 3, 6], 0), 3);
    assert.equal(quantile([9, 3, 6], 1), 9);
    assert.equal(quantile([9, 3, 6], 0.5), 6);
});

test("statistics do not mutate caller-owned arrays", () => {
    const values = [4, 1, 9];
    distribution(values);
    quantile(values, 0.5);
    histogram(values);
    assert.deepEqual(values, [4, 1, 9]);
});

test("nonfinite observations and invalid quantiles are rejected", () => {
    for (const invalid of [NaN, Infinity, -Infinity]) {
        assert.throws(() => distribution([invalid]), RangeError);
        assert.throws(() => quantile([invalid], 0.5), RangeError);
        assert.throws(() => histogram([invalid]), RangeError);
    }
    for (const probability of [-0.1, 1.1, NaN, Infinity]) {
        assert.throws(() => quantile([1], probability), RangeError);
    }
});

test("Welford variance remains stable for large nearby values", () => {
    const result = distribution([1_000_000_001, 1_000_000_002, 1_000_000_003]);
    assert.equal(result.mean, 1_000_000_002);
    assert.ok(Math.abs(result.standardDeviation - Math.sqrt(2 / 3)) < 1e-9);
});

test("histogram buckets partition observations including the upper endpoint", () => {
    const buckets = histogram([0, 1, 2, 3, 4], 2);
    assert.deepEqual(buckets, [
        { lower: 0, upper: 2, count: 2, inclusiveUpper: false },
        { lower: 2, upper: 4, count: 3, inclusiveUpper: true },
    ]);
    assert.equal(buckets.reduce((sum, bucket) => sum + bucket.count, 0), 5);
});

test("constant and empty histograms avoid zero-width division", () => {
    assert.deepEqual(histogram([]), []);
    assert.deepEqual(histogram([5, 5, 5]), [{ lower: 5, upper: 5, count: 3, inclusiveUpper: true }]);
});

test("invalid bucket counts are rejected", () => {
    for (const count of [0, -1, 1.5, 1001, NaN]) {
        assert.throws(() => histogram([1], count), RangeError);
    }
});

test("number formatting trims fractional zeroes without corrupting integers", () => {
    assert.equal(formatNumber(100), "100");
    assert.equal(formatNumber(1.2), "1.2");
    assert.equal(formatNumber(1.234), "1.23");
    assert.equal(formatNumber(0), "0");
    assert.equal(formatNumber(10, 0), "10");
    assert.equal(formatNumber(NaN), "n/a");
    assert.throws(() => formatNumber(1, 13), RangeError);
});

test("percent formatting distinguishes new groups and signed changes", () => {
    assert.equal(formatPercent(undefined), "new");
    assert.equal(formatPercent(25), "+25%");
    assert.equal(formatPercent(-12.5), "-12.5%");
    assert.equal(formatPercent(0), "0%");
});

test("byte formatting uses binary units", () => {
    assert.equal(formatBytes(0), "0 B");
    assert.equal(formatBytes(1023), "1023 B");
    assert.equal(formatBytes(1024), "1 KiB");
    assert.equal(formatBytes(1536), "1.5 KiB");
    assert.equal(formatBytes(1024 ** 2), "1 MiB");
    assert.equal(formatBytes(1024 ** 3), "1 GiB");
    assert.equal(formatBytes(1024 ** 4), "1 TiB");
    assert.throws(() => formatBytes(-1), RangeError);
});
