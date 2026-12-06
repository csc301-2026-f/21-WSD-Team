import test from "node:test";
import assert from "node:assert/strict";
import { getStorageModeStatus } from "../frontend/js/storageModeStatus.js";

test("RAID 0 reports an existing MergerFS pool without implying WSD activated it", () => {
    const status = getStorageModeStatus("raid0", { file_level_pooling: true });

    assert.equal(status.state, "available");
    assert.equal(status.label, "MergerFS pool detected");
    assert.match(status.detail, /cannot create, mount, configure, or switch/i);
});

test("RAID 0 distinguishes an undetected pool from an unreported status", () => {
    assert.equal(getStorageModeStatus("raid0", { file_level_pooling: false }).label, "No pool detected");
    assert.equal(getStorageModeStatus("raid0", {}).label, "Status unavailable");
    assert.equal(getStorageModeStatus("raid0", { file_level_pooling: "true" }).state, "unknown");
});

test("SSD caching distinguishes recommendation support from unavailable cache execution", () => {
    const status = getStorageModeStatus("ssd_caching", { ssd_caching: false });

    assert.equal(status.state, "available");
    assert.equal(status.label, "Recommendations supported");
    assert.match(status.detail, /Algorithm 2 can generate SSD caching recommendations/i);
    assert.match(status.detail, /routing and execution as unavailable/i);
});

test("SSD cache capability reporting is not presented as an active cache", () => {
    const status = getStorageModeStatus("ssd_caching", { ssd_caching: true });

    assert.equal(status.label, "Recommendations supported");
    assert.match(status.detail, /does not confirm that a cache is active/i);
    const unreported = getStorageModeStatus("ssd_caching", {});
    assert.equal(unreported.label, "Recommendations supported");
    assert.match(unreported.detail, /not reported cache execution support/i);
});
