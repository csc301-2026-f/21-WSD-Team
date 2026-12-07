// SPDX-FileCopyrightText: 2026 Wise Storage Director contributors
// SPDX-License-Identifier: GPL-3.0-only

export const DEFAULT_RECOMMENDATION_MODE = "raid0";
export const RECOMMENDATION_MODES = new Set(["raid0", "ssd_caching"]);
const STORAGE_KEY = "wsd.recommendationMode";

export function normalizeRecommendationMode(mode) {
    return RECOMMENDATION_MODES.has(mode) ? mode : DEFAULT_RECOMMENDATION_MODE;
}

export function getPreferredRecommendationMode(storage) {
    try {
        const store = storage ?? globalThis.localStorage;
        return normalizeRecommendationMode(store?.getItem(STORAGE_KEY));
    } catch {
        return DEFAULT_RECOMMENDATION_MODE;
    }
}

export function setPreferredRecommendationMode(mode, storage) {
    const normalized = normalizeRecommendationMode(mode);
    try {
        const store = storage ?? globalThis.localStorage;
        store?.setItem(STORAGE_KEY, normalized);
    } catch {
        // Storage can be disabled; the current page can still use the selection.
    }
    return normalized;
}

export function recommendationAlgorithmLabel(mode) {
    return normalizeRecommendationMode(mode) === "ssd_caching"
        ? "Algorithm 2 · SSD Caching"
        : "Algorithm 1 · RAID 0 / File-Level Pooling";
}

/** Return the mode from the newest timestamped recommendation returned by the API. */
export function getLatestBackendRecommendationMode(recommendations) {
    if (!Array.isArray(recommendations)) return null;
    let latest = null;
    let latestTimestamp = -Infinity;
    let latestIsAmbiguous = false;
    for (const recommendation of recommendations) {
        if (!RECOMMENDATION_MODES.has(recommendation?.mode)) continue;
        const timestamp = Date.parse(recommendation.created_at_utc ?? "");
        if (Number.isFinite(timestamp) && timestamp > latestTimestamp) {
            latest = recommendation.mode;
            latestTimestamp = timestamp;
            latestIsAmbiguous = false;
        } else if (timestamp === latestTimestamp && recommendation.mode !== latest) {
            latestIsAmbiguous = true;
        }
    }
    return latestIsAmbiguous ? null : latest;
}
