// SPDX-FileCopyrightText: 2026 Wise Storage Director contributors
// SPDX-License-Identifier: GPL-3.0-only

import { getRecommendations } from "./api.js";
import { isDemoModeEnabled, subscribeDemoMode } from "./demoMode.js";
import { getPreferredRecommendationMode, recommendationAlgorithmLabel } from "./recommendationMode.js";
import {
    EMPTY_RECOMMENDATIONS_MESSAGE,
    filterDisplayableRecommendations
} from "./recommendationUtils.js";

const RECOMMENDATION_MODE_KEY = "wsd.recommendationMode";
const MAX_DASHBOARD_RECOMMENDATIONS = 3;

function element(documentRef, tag, className, text) {
    const node = documentRef.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
}

function modeLabel(mode) {
    return mode === "raid0" || mode === "ssd_caching"
        ? recommendationAlgorithmLabel(mode)
        : String(mode || "Unknown mode");
}

function recommendationTitle(recommendation) {
    return recommendation.title || recommendation.file_name || recommendation.fileName ||
        (recommendation.file_id ? `File ${recommendation.file_id}` : "Storage recommendation");
}

function renderPreview({ container, recommendations, mode, demoMode, documentRef }) {
    const visible = filterDisplayableRecommendations(recommendations)
        .slice(0, MAX_DASHBOARD_RECOMMENDATIONS);
    container.replaceChildren();

    if (visible.length === 0) {
        container.appendChild(element(documentRef, "p", "recommendations-empty", EMPTY_RECOMMENDATIONS_MESSAGE));
        return { count: 0, total: 0 };
    }

    for (const recommendation of visible) {
        const card = element(documentRef, "article", "recommendation-card dashboard-recommendation-card");
        const header = element(documentRef, "div", "dashboard-recommendation-header");
        const title = element(documentRef, "h3", "", recommendationTitle(recommendation));
        const badges = element(documentRef, "div", "dashboard-recommendation-badges");
        badges.appendChild(element(documentRef, "span", "recommendation-badge", modeLabel(recommendation.mode || mode)));

        const isSample = demoMode || recommendation.demoSample === true || recommendation.demoPreview === true;
        if (isSample) {
            badges.appendChild(element(documentRef, "span", "recommendation-badge demo-preview-badge", "Demo sample"));
            card.dataset.demoSample = "true";
        }

        const priority = recommendation.priority ?? recommendation.priority_level;
        if (priority !== null && priority !== undefined && priority !== "") {
            badges.appendChild(element(documentRef, "span", "recommendation-badge", `Priority: ${priority}`));
        }

        header.append(title, badges);
        const description = recommendation.reason || recommendation.description || "No description is available.";
        const summary = element(documentRef, "p", "dashboard-recommendation-description", description);
        card.append(header, summary);
        container.appendChild(card);
    }

    return { count: visible.length, total: filterDisplayableRecommendations(recommendations).length };
}

/** Read-only saved-recommendation preview; it has no generation or action API. */
export function createDashboardRecommendationPreview({
    container,
    statusElement,
    refreshButton,
    getRecommendationsFn = getRecommendations,
    getDemoMode = isDemoModeEnabled,
    subscribeDemoModeFn = subscribeDemoMode,
    getMode = getPreferredRecommendationMode,
    documentRef = globalThis.document,
    windowRef = globalThis.window
}) {
    let inFlight = null;
    let loadingContext = null;
    let reloadQueued = false;
    let disposed = false;
    let displayedContext = null;
    let lifecycleTimer = null;
    const unsubscribeDemoMode = subscribeDemoModeFn(() => { void load(); });

    function readContext() {
        const mode = getMode();
        const demo = getDemoMode();
        return { mode, demo, key: `${mode}:${demo ? "demo" : "live"}` };
    }

    async function load({ manual = false } = {}) {
        if (disposed) return;
        if (inFlight) {
            if (readContext().key !== loadingContext) reloadQueued = true;
            return inFlight;
        }

        const context = readContext();
        loadingContext = context.key;
        if (displayedContext !== null && displayedContext !== context.key) {
            container.replaceChildren();
            container.removeAttribute("data-stale");
        }

        const hasPrevious = container.childElementCount > 0 && displayedContext === context.key;
        if (hasPrevious) {
            container.dataset.stale = "true";
            const currentView = `${modeLabel(context.mode)}${context.demo ? " (Demo Mode)" : ""}`;
            statusElement.textContent = manual
                ? `Refreshing saved recommendations for ${currentView}. Previously loaded results remain visible until the refresh completes.`
                : `Updating saved recommendations for ${currentView}. Previously loaded results remain visible until the update completes.`;
        } else {
            statusElement.textContent = `Loading saved recommendations for ${modeLabel(context.mode)}${context.demo ? " (Demo Mode)" : ""}...`;
        }
        refreshButton.disabled = true;
        refreshButton.setAttribute("aria-busy", "true");

        inFlight = (async () => {
            try {
                const recommendations = await getRecommendationsFn(context.mode);
                const current = readContext();
                if (current.key !== context.key) {
                    reloadQueued = true;
                    return;
                }

                const summary = renderPreview({
                    container,
                    recommendations,
                    mode: context.mode,
                    demoMode: context.demo,
                    documentRef
                });
                displayedContext = context.key;
                container.removeAttribute("data-stale");
                if (summary.total === 0) {
                    statusElement.textContent = context.demo
                        ? `No simulated recommendations are available for ${modeLabel(context.mode)}.`
                        : `No saved recommendations are available for ${modeLabel(context.mode)}.`;
                } else {
                    const limited = summary.total > summary.count
                        ? ` Showing ${summary.count} of ${summary.total}.`
                        : "";
                    statusElement.textContent = context.demo
                        ? `Showing ${summary.count} simulated recommendation(s) for ${modeLabel(context.mode)}.${limited}`
                        : `Showing ${summary.count} saved recommendation(s) for ${modeLabel(context.mode)}.${limited}`;
                }
            } catch (error) {
                const current = readContext();
                if (current.key !== context.key) {
                    reloadQueued = true;
                    return;
                }
                if (hasPrevious) {
                    container.dataset.stale = "true";
                    statusElement.textContent = `Could not refresh recommendations: ${error.message}. The visible results are from the previous successful load.`;
                } else {
                    container.replaceChildren(element(documentRef, "p", "recommendations-error", "Unable to load saved recommendations. Please try again."));
                    statusElement.textContent = `Could not load recommendations: ${error.message}`;
                }
            } finally {
                inFlight = null;
                loadingContext = null;
                refreshButton.disabled = false;
                refreshButton.removeAttribute("aria-busy");
                if (reloadQueued && !disposed) {
                    reloadQueued = false;
                    void load();
                }
            }
        })();
        return inFlight;
    }

    function scheduleLifecycleReload() {
        if (lifecycleTimer !== null) windowRef.clearTimeout(lifecycleTimer);
        lifecycleTimer = windowRef.setTimeout(() => {
            lifecycleTimer = null;
            void load();
        }, 150);
    }

    function handleStorage(event) {
        if (event.key === RECOMMENDATION_MODE_KEY) void load();
    }

    function handleVisibility() {
        if (!documentRef.hidden) scheduleLifecycleReload();
    }

    function handlePageShow(event) {
        if (event.persisted) scheduleLifecycleReload();
    }

    refreshButton.addEventListener("click", () => { void load({ manual: true }); });
    windowRef.addEventListener("storage", handleStorage);
    windowRef.addEventListener("pageshow", handlePageShow);
    documentRef.addEventListener("visibilitychange", handleVisibility);
    void load();

    return {
        load,
        dispose() {
            disposed = true;
            unsubscribeDemoMode?.();
            windowRef.removeEventListener("storage", handleStorage);
            windowRef.removeEventListener("pageshow", handlePageShow);
            documentRef.removeEventListener("visibilitychange", handleVisibility);
            if (lifecycleTimer !== null) windowRef.clearTimeout(lifecycleTimer);
        }
    };
}

const dashboardContainer = globalThis.document?.getElementById("recommendations-container");
const dashboardStatus = globalThis.document?.getElementById("recommendations-status");
const dashboardRefreshButton = globalThis.document?.getElementById("refresh-recommendations-button");

if (dashboardContainer && dashboardStatus && dashboardRefreshButton) {
    createDashboardRecommendationPreview({
        container: dashboardContainer,
        statusElement: dashboardStatus,
        refreshButton: dashboardRefreshButton
    });
}
