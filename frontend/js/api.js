// SPDX-FileCopyrightText: 2026 Wise Storage Director contributors
// SPDX-License-Identifier: GPL-3.0-only
import {
    getMockProcessHistory
} from "./mockData.js";
import { isDemoModeEnabled, setDemoModeEnabled } from "./demoMode.js";
import {
    addDemoSubscription,
    getDemoCapabilities,
    getDemoDevices,
    getDemoFileActivity,
    getDemoMetrics,
    getDemoOS,
    getDemoProcesses,
    getDemoRecommendations,
    getDemoSubscriptions,
    removeDemoSubscription
} from "./demoData.js";
import {
    DEMO_ACTION_PREFIX,
    cancelDemoAction,
    getDemoActionStatus,
    startDemoCopy,
    startDemoMove
} from "./demoSimulation.js";

// Flask backend address from backend/main.py.
const API_BASE_URL = "";

export function isMockDataEnabled() {
    return isDemoModeEnabled();
}

export function setMockDataEnabled(enabled) {
    return setDemoModeEnabled(enabled);
}

/* SHARED API REQUEST FUNCTION */

async function getJson(path, options = {}) {
    const url = path.startsWith("http")
        ? path
        : `${API_BASE_URL}${path}`;

    const response = await fetch(url, options);
    let result;

    try {
        result = await response.json();
    } catch {
        const detail = response.ok
            ? "The API response was not valid JSON."
            : `HTTP error ${response.status} with a non-JSON response.`;
        throw new Error(detail);
    }

    if (!result || typeof result !== "object" || Array.isArray(result)) {
        throw new Error("The API returned an invalid response envelope.");
    }

    if (!response.ok || result.status !== "success") {
        const apiError = result.error;
        const code = typeof apiError?.code === "string" ? apiError.code : null;
        const message = typeof apiError?.message === "string"
            ? apiError.message
            : `The API returned ${result.status || "an invalid status"}.`;
        const status = response.ok ? "" : ` (HTTP ${response.status})`;
        throw new Error(`${code ? `${code}: ` : ""}${message}${status}`);
    }

    if (!Object.hasOwn(result, "data")) {
        throw new Error("The API success response did not include data.");
    }

    return result.data;
}

function withActionTimeout(options = {}) {
    if (options.signal || typeof AbortSignal === "undefined" || typeof AbortSignal.timeout !== "function") {
        return options;
    }
    return { ...options, signal: AbortSignal.timeout(15_000) };
}

/* UNDERLYING OS */
export async function getOS(){
    if (isMockDataEnabled()){
        return getDemoOS();
    }

    return getJson("/api/v1/OS");
}


/* DEVICES */

export async function getDevices() {
    if (isMockDataEnabled()) {
        return getDemoDevices();
    }

    return getJson("/api/v1/devices");
}

/* DISK METRICS */

export async function getLatestMetrics() {
    if (isMockDataEnabled()) {
        return getDemoMetrics();
    }

    return getJson("/api/v1/metrics/latest");
}

/* PROCESS INFORMATION */

export async function getLatestProcesses() {
    if (isMockDataEnabled()) {
        return getDemoProcesses();
    }

    return getJson("/api/v1/processes/latest");
}

/* PROCESS HISTORY */

export async function getProcessHistory({
    process_instance_id,
    start_utc,
    end_utc,
    bucket_seconds
}) {
    if (isMockDataEnabled()) {
        return getMockProcessHistory({
            process_instance_id,
            start_utc,
            end_utc,
            bucket_seconds
        });
    }

    const params = new URLSearchParams({
        process_instance_id,
        start_utc,
        end_utc
    });

    if (bucket_seconds != null) {
        params.set("bucket_seconds", String(bucket_seconds));
    }

    return getJson(
        `/api/v1/processes/history?${params.toString()}`
    );
}

/* RECOMMENDATIONS */

export async function getRecommendations(mode) {
    if (isDemoModeEnabled()) return getDemoRecommendations(mode);
    const params = new URLSearchParams();

    if (mode) {
        params.set("mode", mode);
    }

    const query = params.toString();

    const path = query
        ? `/api/v1/recommendations?${query}`
        : "/api/v1/recommendations";

    return getJson(path);
}

/* REFRESH RECOMMENDATIONS */

/*
 * Calls the backend algorithm and returns its generated recommendations.
 * This does not mean that any recommended file operation was executed.
 */

export async function refreshRecommendations(mode) {
    if (isDemoModeEnabled()) return getDemoRecommendations(mode || "raid0");
    const params = new URLSearchParams();

    if (mode) {
        params.set("mode", mode);
    }

    const query = params.toString();
    const path = query
        ? `/api/v1/recommendations/refresh?${query}`
        : "/api/v1/recommendations/refresh";

    return getJson(path, {
        method: "POST"
    });
}

/* BACKEND CAPABILITIES */

export async function getCapabilities() {
    if (isDemoModeEnabled()) return getDemoCapabilities();
    return getJson("/api/v1/capabilities");
}

/* LATEST FILE ACTIVITY */

export async function getLatestFileActivity() {
    if (isMockDataEnabled()) {
        return getDemoFileActivity();
    }

    return getJson("/api/v1/files/activity/latest");
}

/* FILE AND FOLDER SUBSCRIPTIONS */

const subscriptionPath = "/api/v1/files/subscriptions";

export async function getFileSubscriptions() {
    if (isDemoModeEnabled()) return getDemoSubscriptions();
    return getJson(subscriptionPath);
}

export async function createFileSubscription(path) {
    if (isDemoModeEnabled()) return addDemoSubscription(path);
    return getJson(subscriptionPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path })
    });
}

export async function deleteFileSubscription(path) {
    if (isDemoModeEnabled()) return removeDemoSubscription(path);
    return getJson(subscriptionPath, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path })
    });
}

/* MERGERFS FILE MOVE ACTIONS */

export async function executeFileMove(filePath, destinationMount) {
    if (isDemoModeEnabled()) return startDemoMove({ sourcePath: filePath, destinationMount });
    return getJson("/api/v1/actions/execute", withActionTimeout({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            file_path: filePath,
            destination_mount: destinationMount
        })
    }));
}

export async function executeRecommendedFileMove(recommendationId) {
    if (isDemoModeEnabled()) return startDemoMove({ recommendationId });
    return getJson("/api/v1/actions/execute", withActionTimeout({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recommendation_id: recommendationId })
    }));
}

export async function executeRecommendedFileCopy(recommendationId) {
    if (isDemoModeEnabled()) return startDemoCopy({ recommendationId });
    return getJson("/api/v1/actions/copy", withActionTimeout({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recommendation_id: recommendationId })
    }));
}

export async function getFileActionStatus(actionId) {
    if (typeof actionId === "string" && actionId.startsWith(DEMO_ACTION_PREFIX)) {
        return getDemoActionStatus(actionId);
    }
    return getJson(`/api/v1/actions/${encodeURIComponent(actionId)}`, withActionTimeout());
}

export async function cancelFileAction(actionId) {
    if (typeof actionId === "string" && actionId.startsWith(DEMO_ACTION_PREFIX)) {
        return cancelDemoAction(actionId);
    }
    if (isDemoModeEnabled()) {
        throw new Error("Live move cancellation is unavailable while Demo Mode is active. Switch to Live Mode to cancel a live action.");
    }
    return getJson("/api/v1/actions/cancel", withActionTimeout({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action_id: actionId })
    }));
}
