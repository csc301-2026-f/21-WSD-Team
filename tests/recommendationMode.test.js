import test from "node:test";
import assert from "node:assert/strict";
import {
    getLatestBackendRecommendationMode,
    getPreferredRecommendationMode,
    normalizeRecommendationMode,
    recommendationAlgorithmLabel,
    setPreferredRecommendationMode
} from "../frontend/js/recommendationMode.js";

function memoryStorage(initial = {}) {
    const values = new Map(Object.entries(initial));
    return {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value)
    };
}

test("recommendation policy defaults to Algorithm 1 and restores a saved Algorithm 2 choice", () => {
    const storage = memoryStorage();
    assert.equal(getPreferredRecommendationMode(storage), "raid0");
    assert.equal(setPreferredRecommendationMode("ssd_caching", storage), "ssd_caching");
    assert.equal(getPreferredRecommendationMode(storage), "ssd_caching");
    assert.equal(recommendationAlgorithmLabel("ssd_caching"), "Algorithm 2 · SSD Caching");
});

test("switching back to Algorithm 1 persists the selection and invalid values use the safe default", () => {
    const storage = memoryStorage({ "wsd.recommendationMode": "ssd_caching" });
    assert.equal(setPreferredRecommendationMode("raid0", storage), "raid0");
    assert.equal(getPreferredRecommendationMode(storage), "raid0");
    assert.equal(normalizeRecommendationMode("unknown"), "raid0");
});

test("unavailable browser storage does not break mode selection", () => {
    const brokenStorage = {
        getItem() { throw new Error("blocked"); },
        setItem() { throw new Error("blocked"); }
    };
    assert.equal(getPreferredRecommendationMode(brokenStorage), "raid0");
    assert.equal(setPreferredRecommendationMode("ssd_caching", brokenStorage), "ssd_caching");
});

test("reload state comes from the newest timestamped backend recommendation record", () => {
    assert.equal(getLatestBackendRecommendationMode([
        { mode: "raid0", created_at_utc: "2026-12-01T10:00:00Z" },
        { mode: "ssd_caching", created_at_utc: "2026-12-01T11:00:00Z" },
        { mode: "unknown", created_at_utc: "2026-12-01T12:00:00Z" }
    ]), "ssd_caching");
    assert.equal(getLatestBackendRecommendationMode([
        { mode: "raid0", created_at_utc: "invalid" }
    ]), null);
    assert.equal(getLatestBackendRecommendationMode([
        { mode: "raid0", created_at_utc: "2026-12-01T11:00:00Z" },
        { mode: "ssd_caching", created_at_utc: "2026-12-01T11:00:00Z" }
    ]), null);
    assert.equal(getLatestBackendRecommendationMode([]), null);
});
