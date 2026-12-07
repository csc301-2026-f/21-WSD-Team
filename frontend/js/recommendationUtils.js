// SPDX-FileCopyrightText: 2026 Wise Storage Director contributors
// SPDX-License-Identifier: GPL-3.0-only

export const EMPTY_RECOMMENDATIONS_MESSAGE =
    "No recommendations are currently available.";

/**
 * Exclude backend placeholder records (`action: "none"`) so the UI shows
 * the empty state instead of rendering a card when nothing is recommended.
 */
export function isDisplayableRecommendation(recommendation) {
    if (
        recommendation === null ||
        typeof recommendation !== "object" ||
        Array.isArray(recommendation)
    ) {
        return false;
    }

    if (recommendation.demoPreview === true || recommendation.demoSample === true) {
        return true;
    }

    const action = typeof recommendation.action === "string"
        ? recommendation.action.trim().toLowerCase()
        : "";

    return action !== "none";
}

export function filterDisplayableRecommendations(recommendations) {
    if (!Array.isArray(recommendations)) {
        throw new Error("Expected a list of recommendations.");
    }

    return recommendations.filter(isDisplayableRecommendation);
}
