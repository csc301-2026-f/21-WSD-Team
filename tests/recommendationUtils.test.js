import test from "node:test";
import assert from "node:assert/strict";
import {
    EMPTY_RECOMMENDATIONS_MESSAGE,
    filterDisplayableRecommendations,
    isDisplayableRecommendation
} from "../frontend/js/recommendationUtils.js";

test("filters out backend action='none' placeholder recommendations", () => {
    const noneRecommendation = {
        recommendation_id: "raid0-abc123",
        mode: "raid0",
        action: "none",
        file_id: null,
        source_device_id: null,
        target_device_id: null,
        reason: "no_eligible_recommendation",
        created_at_utc: "2026-12-05T12:00:00Z",
        requires_approval: false,
        estimated_benefit: null,
        constraints: ["no_eligible_recommendation"]
    };

    assert.equal(isDisplayableRecommendation(noneRecommendation), false);
    assert.deepEqual(filterDisplayableRecommendations([noneRecommendation]), []);
    assert.equal(
        EMPTY_RECOMMENDATIONS_MESSAGE,
        "No recommendations are currently available."
    );
});

test("keeps actionable move/cache recommendations and demo preview cards", () => {
    const moveRecommendation = {
        recommendation_id: "raid0-move-1",
        mode: "raid0",
        action: "move",
        file_id: "42",
        source_device_id: "sda",
        target_device_id: "nvme0n1",
        reason: "High sequential/random read rate",
        created_at_utc: "2026-12-05T12:00:00Z",
        requires_approval: true
    };
    const cacheRecommendation = {
        recommendation_id: "ssd-cache-1",
        mode: "ssd_caching",
        action: "cache",
        file_id: "43"
    };
    const noneRecommendation = {
        recommendation_id: "ssd-none-1",
        mode: "ssd_caching",
        action: "none",
        file_id: null
    };
    const demoPreview = {
        recommendation_id: "demo-preview",
        mode: "raid0",
        action: "move",
        demoPreview: true
    };

    assert.deepEqual(
        filterDisplayableRecommendations([
            null,
            ["invalid"],
            noneRecommendation,
            moveRecommendation,
            cacheRecommendation,
            demoPreview
        ]),
        [moveRecommendation, cacheRecommendation, demoPreview]
    );
});

test("keeps an explicitly marked demo sample even when it has no executable action", () => {
    const demoCacheSample = {
        recommendation_id: "demo-cache-recommendation",
        mode: "ssd_caching",
        action: "none",
        demoSample: true
    };
    const backendPlaceholder = {
        recommendation_id: "backend-no-action",
        mode: "ssd_caching",
        action: "none"
    };

    assert.deepEqual(
        filterDisplayableRecommendations([demoCacheSample, backendPlaceholder]),
        [demoCacheSample]
    );
});

test("rejects non-array recommendation payloads", () => {
    assert.throws(
        () => filterDisplayableRecommendations(null),
        /Expected a list of recommendations/
    );
});
