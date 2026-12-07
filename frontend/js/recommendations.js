// SPDX-FileCopyrightText: 2026 Wise Storage Director contributors
// SPDX-License-Identifier: GPL-3.0-only

import {
    executeRecommendedFileMove,
    executeRecommendedFileCopy,
    cancelFileAction,
    getCapabilities,
    getDevices,
    getFileActionStatus,
    getLatestFileActivity,
    getRecommendations,
    refreshRecommendations
} from "./api.js";
import { normalizeFileActivity } from "./fileIoApi.js";
import { isDemoModeEnabled, subscribeDemoMode } from "./demoMode.js";
import { getDemoAction, getDemoMoveScenario, resetDemoMove, setDemoMoveScenario, subscribeDemoSimulation } from "./demoSimulation.js";
import {
    getLatestBackendRecommendationMode,
    getPreferredRecommendationMode,
    setPreferredRecommendationMode
} from "./recommendationMode.js";
import {
    createRecommendationMoveController,
    formatMoveProgressPercent,
    getDisplayMoveProgress,
    isMoveErrorResult,
    resolveRecommendationMove
} from "./recommendationMoveActions.js";
import {
    EMPTY_RECOMMENDATIONS_MESSAGE,
    filterDisplayableRecommendations
} from "./recommendationUtils.js";

const container = document.getElementById("recommendations-container");
const statusElement = document.getElementById("recommendations-status");
const refreshButton = document.getElementById(
    "refresh-recommendations-button"
);
const moveDemoButton = document.getElementById("toggle-move-demo-button");
const demoControls = document.getElementById("recommendation-demo-controls");
const demoScenario = document.getElementById("recommendation-demo-scenario");
const demoReset = document.getElementById("recommendation-demo-reset");
const demoStatus = document.getElementById("recommendation-demo-status");

let isRefreshing = false;
let isLoadingRecommendations = false;
let lastConfirmedRequestMode = getPreferredRecommendationMode();
let currentRecommendations = [];
let currentFileActivity = [];
let currentDevices = [];
let fileMoveCapability = null;
let ssdCachingCapability = null;
let moveController = null;
let copyController = null;
let pendingMoveRecommendation = null;
let pendingMoveIsDemo = false;
let pendingMoveIsPreview = false;
let pendingOperationController = null;
let showMoveDemo = false;
let demoMovePreviewed = false;
const movementToasts = new Map();
const filterInput = document.getElementById("recommendation-filter");
const sortSelect = document.getElementById("recommendation-sort");
const modeSelect = document.getElementById("recommendation-mode");
const moveDialog = document.getElementById("move-confirmation-dialog");
const moveDialogTitle = document.getElementById("move-confirmation-title");
const moveDialogIntro = document.getElementById("move-confirmation-intro");
const moveDialogWarning = document.getElementById("move-confirmation-warning");
const moveDialogName = document.getElementById("move-confirmation-name");
const moveDialogPath = document.getElementById("move-confirmation-path");
const moveDialogDestination = document.getElementById("move-confirmation-destination");
const cancelMoveButton = document.getElementById("cancel-move-button");
const confirmMoveButton = document.getElementById("confirm-move-button");
const movementToastStack = document.getElementById("movement-toast-stack");
const demoMoveRecommendation = {
    recommendation_id: "demo-preview",
    mode: "raid0",
    action: "move",
    file_id: "demo-report-001",
    source_device_id: "Demo HDD",
    target_device_id: "Demo SSD",
    reason: "Sample recommendation for previewing the file-move controls.",
    created_at_utc: "2026-11-26T12:00:00Z",
    requires_approval: true,
    estimated_benefit: null,
    constraints: ["Demo preview only; no real file operation is available."],
    demoPreview: true,
    demoFileName: "quarterly-report.pdf",
    demoFilePath: "/demo/pool/reports/quarterly-report.pdf",
    demoDestinationLabel: "Demo SSD (sample drive)"
};

function updateRefreshAvailability() {
    refreshButton.disabled = isRefreshing || isLoadingRecommendations;
    if (modeSelect) modeSelect.disabled = isRefreshing || isLoadingRecommendations;
    const mode = modeSelect?.value;
    const label = mode === "ssd_caching"
        ? "SSD Caching"
        : "RAID 0 / file-level pooling";
    refreshButton.title = `Generate ${label} recommendations from current backend data.`;
}

/* ELEMENT CREATION */

function createElement(tag, className, text) {
    const element = document.createElement(tag);

    if (className) {
        element.className = className;
    }

    if (text !== undefined && text !== null) {
        element.textContent = String(text);
    }

    return element;
}

function addDetail(card, label, value) {
    const row = createElement("p", "recommendation-detail");
    const heading = createElement("strong", "", `${label}: `);
    const content = createElement(
        "span",
        "",
        formatValue(value)
    );

    row.append(heading, content);
    card.appendChild(row);
}

/* DATA FORMATTING */

function formatValue(value) {
    if (value === null || value === undefined || value === "") {
        return "Not available";
    }

    if (Array.isArray(value)) {
        return value.length > 0
            ? value.map(formatValue).join(", ")
            : "None";
    }

    if (typeof value === "object") {
        return Object.entries(value)
            .map(([key, item]) => `${key}: ${formatValue(item)}`)
            .join(" | ");
    }

    return String(value);
}

function formatDate(timestamp) {
    if (!timestamp) return "Not available";

    const date = new Date(timestamp);

    return Number.isNaN(date.getTime())
        ? "Not available"
        : date.toLocaleString();
}

function sortRecommendations(recommendations) {
    return [...recommendations].sort((a, b) => {
        const dateA = Date.parse(a.created_at_utc);
        const dateB = Date.parse(b.created_at_utc);

        const validA = Number.isFinite(dateA);
        const validB = Number.isFinite(dateB);

        if (!validA && !validB) return 0;
        if (!validA) return 1;
        if (!validB) return -1;

        return dateB - dateA;
    });
}

async function loadFileActivityLookup() {
    try {
        const records = await getLatestFileActivity();
        currentFileActivity = normalizeFileActivity(records);
    } catch (error) {
        currentFileActivity = [];
        console.warn("Could not load file paths for recommendations:", error);
    }
}

function getRecommendationFile(recommendation) {
    if (recommendation.file_id === null || recommendation.file_id === undefined || recommendation.file_id === "") {
        return null;
    }

    const fileId = String(recommendation.file_id);
    const candidates = currentFileActivity.filter(file => file.fileId === fileId && file.path);
    const sourceMatch = recommendation.source_device_id == null
        ? null
        : candidates.find(file => file.deviceId === String(recommendation.source_device_id));
    return sourceMatch ?? (candidates.length === 1 ? candidates[0] : null);
}

async function loadMoveContext() {
    const [capabilityResult, deviceResult] = await Promise.allSettled([
        getCapabilities(),
        getDevices()
    ]);
    const capabilities = capabilityResult.status === "fulfilled"
        ? capabilityResult.value
        : null;
    fileMoveCapability = typeof capabilities?.file_move === "boolean"
        ? capabilities.file_move
        : null;
    ssdCachingCapability = typeof capabilities?.ssd_caching === "boolean"
        ? capabilities.ssd_caching
        : null;
    currentDevices = deviceResult.status === "fulfilled" && Array.isArray(deviceResult.value)
        ? deviceResult.value
        : [];
}

function recommendationFileName(recommendation) {
    if (recommendation.demoPreview) return recommendation.demoFileName;
    const file = getRecommendationFile(recommendation);
    return file?.name || file?.path || `file ${recommendation.file_id ?? ""}`.trim();
}

function destinationDriveName(recommendation) {
    if (recommendation.demoPreview) return recommendation.demoDestinationLabel;
    const target = currentDevices.find(device =>
        String(device.device_id) === String(recommendation.target_device_id)
    );
    if (!target) return `drive ${recommendation.target_device_id ?? "unavailable"}`;
    const label = target.display_name || target.model || target.name;
    return label && label !== target.device_id
        ? `${label} (${target.device_id})`
        : String(target.device_id);
}

function resolveRecommendationCopy(recommendation) {
    if (recommendation?.mode !== "ssd_caching" || recommendation?.action !== "cache") {
        return { available: false, reason: "This recommendation does not describe an SSD cache copy." };
    }
    if (typeof recommendation.recommendation_id !== "string" || !recommendation.recommendation_id) {
        return { available: false, reason: "The recommendation has no action identifier." };
    }
    const simulated = isDemoModeEnabled() || recommendation.demoSample === true;
    if (!simulated && ssdCachingCapability !== true) {
        return {
            available: false,
            reason: ssdCachingCapability === false
                ? "The backend does not report SSD caching copy prerequisites as available."
                : "The backend has not confirmed SSD caching copy prerequisites."
        };
    }
    if (!simulated && Array.isArray(recommendation.constraints) &&
        recommendation.constraints.includes("cache_population_execution_not_confirmed")) {
        return { available: false, reason: "The recommendation says cache population execution is not confirmed." };
    }
    const targetDevice = currentDevices.find(device =>
        String(device.device_id) === String(recommendation.target_device_id)
    );
    if (!targetDevice) {
        return { available: false, reason: "The recommended SSD is not present in current device data." };
    }
    return { available: true, targetDevice };
}

function showMovementToast(recommendation, type, detail = "") {
    if (!movementToastStack) return;
    const key = String(recommendation.recommendation_id);
    const existing = movementToasts.get(key);
    if (existing) {
        window.clearTimeout(existing.dismissTimer);
        window.clearTimeout(existing.removeTimer);
        existing.element.remove();
    }

    const fileName = recommendationFileName(recommendation);
    const destination = destinationDriveName(recommendation);
    const simulated = recommendation.demoSample === true || String(recommendation.recommendation_id).startsWith("demo-");
    const isCopy = recommendation.mode === "ssd_caching" && recommendation.action === "cache";
    const operation = isCopy ? "copy" : "move";
    const messages = simulated ? {
        started: isCopy ? `Simulating an SSD cache copy for ${fileName}. No file will be copied.` : `Simulating a move for ${fileName}. No file will be moved.`,
        completed: isCopy ? `Demo cache copy completed for ${fileName}. No file was copied; the source remains unchanged.` : `Demo move completed for ${fileName}. No file was moved.`,
        "cancel-requested": `Demo cancellation requested for ${fileName}.`,
        "cancel-checking": `Checking the demo ${operation} result for ${fileName}.`,
        cancelled: isCopy ? `Demo cache copy cancelled for ${fileName}. No file was copied.` : `Demo move cancelled for ${fileName}. No file was moved.`,
        "cancel-rejected": `Could not cancel demo ${operation} for ${fileName}. ${detail || ""}`,
        "cancel-error": `Demo cancellation failed for ${fileName}. ${detail || ""}`,
        failed: `Demo ${operation} failed for ${fileName}. No real file operation occurred.`,
        preview: `Demo preview for ${fileName}. No file was moved.`
    } : {
        started: isCopy ? `Copying ${fileName} to ${destination}; the source file will remain in place.` : `Moving ${fileName} to ${destination}.`,
        completed: isCopy ? `Copied ${fileName} to ${destination}; the source file remains in place.` : `Successfully moved ${fileName} to ${destination}.`,
        "cancel-requested": `Cancellation requested for ${fileName}. Waiting for backend confirmation.`,
        "cancel-checking": `Cancellation was not accepted immediately for ${fileName}; checking whether it already finished.`,
        cancelled: `The backend reported cancellation for ${fileName}. Inspect the source and destination because partial-copy cleanup status is not exposed.`,
        "cancel-rejected": `Could not cancel ${fileName}; checking the ${operation}'s final status. ${detail || ""}`,
        "cancel-error": `Cancellation request failed for ${fileName}. The ${operation} is still being tracked. ${detail || ""}`,
        failed: detail === "MOVE_CLEANUP_FAILED"
            ? `Move stopped, but WSD could not remove the partial destination for ${fileName}. Inspect both locations before retrying; the backend did not report the final source-file state.`
            : `Failed to ${operation} ${fileName}.${detail ? ` ${detail}` : ""}`,
        preview: `Demo preview for ${fileName}. No file was moved.`
    };
    const message = messages[type] ?? `Could not confirm the move for ${fileName}.${detail ? ` ${detail}` : ""}`;
    const toast = createElement("div", "mode-toast movement-toast");
    toast.dataset.kind = type;
    toast.setAttribute("role", type === "failed" || type === "cancel-error" ? "alert" : "status");
    toast.setAttribute("aria-atomic", "true");
    toast.classList.add("is-entering");
    const icon = createElement("span", "mode-toast-icon movement-toast-icon", type === "started" ? "↻" : type === "completed" || type === "preview" ? "✓" : "!");
    icon.setAttribute("aria-hidden", "true");
    if (type === "started") icon.classList.add("is-spinning");
    toast.append(icon, createElement("span", "", message));
    movementToastStack.appendChild(toast);

    const entry = { element: toast, dismissTimer: null, removeTimer: null };
    movementToasts.set(key, entry);
    const duration = type === "failed" || type === "cancel-error" ? 7000 : type === "started" ? 4500 : 5000;
    entry.dismissTimer = window.setTimeout(() => {
        toast.classList.remove("is-entering");
        toast.classList.add("is-leaving");
        entry.removeTimer = window.setTimeout(() => {
            toast.remove();
            if (movementToasts.get(key) === entry) movementToasts.delete(key);
        }, 240);
    }, duration);
}

function renderMoveAction(card, recommendation) {
    if (recommendation.mode !== "raid0" || recommendation.action !== "move") return;

    const action = createElement("div", "recommendation-move-action");
    action.dataset.moveActionFor = recommendation.recommendation_id;
    if (recommendation.demoPreview) {
        const button = createElement("button", "recommendation-move-button", demoMovePreviewed ? "Previewed" : "Move File");
        button.type = "button";
        button.disabled = demoMovePreviewed;
        button.title = "Preview the move confirmation only; no file operation will be sent.";
        if (!demoMovePreviewed) button.dataset.demoMove = "true";
        const status = createElement("p", "recommendation-move-status", demoMovePreviewed
            ? "Preview completed. No request was sent and no file was moved."
            : "Demo preview only. This button cannot move a real file.");
        action.append(button, status);
        card.appendChild(action);
        return;
    }

    const movement = resolveRecommendationMove(
        recommendation,
        currentFileActivity,
        currentDevices,
        fileMoveCapability
    );
    const state = moveController?.getState(recommendation.recommendation_id);
    const simulated = recommendation.demoSample === true || String(state?.actionId ?? "").startsWith("demo-move-");
    const status = createElement("p", "recommendation-move-status");
    let buttonLabel = movement.available ? "Move File" : "Movement unavailable";
    let buttonDisabled = !movement.available;
    let statusText = movement.reason || "Confirm the move before WSD sends it to the backend.";

    if (state?.status === "starting") {
        buttonLabel = "Starting move…";
        buttonDisabled = true;
        statusText = simulated ? "Starting a local demo simulation. No file will be moved." : "Sending the confirmed recommendation to CORE.";
    } else if (state?.status === "running") {
        buttonLabel = "Moving…";
        buttonDisabled = true;
        const checkError = state.statusError ? ` Status check failed; retrying: ${state.statusError}` : "";
        const cancelStatus = state.cancelRequestStatus === "accepted"
            ? simulated
                ? " Demo cancellation is pending local confirmation."
                : " Cancellation was accepted; waiting for the move status to confirm the result."
            : state.cancelRequestStatus === "requesting"
                ? simulated ? " Requesting local demo cancellation." : " Sending the cancellation request to the backend."
            : state.cancelRequestStatus === "checking"
                ? simulated ? " Checking the local demo action status." : " The backend did not accept cancellation; checking the move status."
                : state.cancelRequestStatus === "error"
                    ? ` Cancellation request failed: ${state.cancelError || "unknown error"}. The ${simulated ? "demo action" : "move"} is still being tracked.`
                    : "";
        statusText = simulated
            ? `Demo move ${state.actionId} is in progress. No file is being moved.${cancelStatus}${checkError}`
            : `Move action ${state.actionId} is in progress.${cancelStatus}${checkError}`;
    } else if (state?.status === "completed") {
        buttonLabel = "Move completed";
        buttonDisabled = true;
        statusText = simulated ? "Demo simulation completed. No file was moved." : `Backend confirmed the move to ${state.result}.`;
    } else if (state?.status === "cancelled") {
        buttonLabel = "Move File";
        buttonDisabled = !movement.available;
        statusText = simulated ? "Demo simulation cancelled. No file was moved." : "The backend reported cancellation. Its response does not verify cleanup of a partial destination; inspect the source and destination before starting another move.";
    } else if (state?.status === "failed") {
        buttonLabel = state.result === "MOVE_CLEANUP_FAILED"
            ? "Move needs review"
            : movement.available && state.retryAllowed ? "Retry Move" : "Movement unavailable";
        buttonDisabled = !movement.available || state.result === "MOVE_CLEANUP_FAILED";
        statusText = simulated ? "Demo failure simulated. No file was moved." : state.result === "MOVE_CLEANUP_FAILED"
            ? "The move stopped, but cleanup of the partial destination failed. The backend did not report the final source-file state; inspect both paths before starting another move."
            : `Move failed: ${state.error || "The backend did not confirm completion."} Check the file location before retrying.`;
        if (!state.retryAllowed) buttonDisabled = true;
    } else if (state?.status === "unknown") {
        buttonLabel = "Move status unknown";
        buttonDisabled = true;
        statusText = simulated
            ? `Could not confirm the local demo action: ${state.error}`
            : `${state.error} Do not retry until the file location is checked.`;
    }

    const button = createElement("button", "recommendation-move-button", buttonLabel);
    button.type = "button";
    button.disabled = buttonDisabled;
    button.title = buttonDisabled ? statusText : "Review the source and destination, then confirm the move.";
    if (movement.available && state?.status !== "starting" && state?.status !== "running" && state?.status !== "completed") {
        button.dataset.moveRecommendation = recommendation.recommendation_id;
    }
    status.textContent = statusText;
    if (state?.status) status.dataset.state = state.status;
    action.append(button, status);
    if (state?.status === "running") {
        const cancelLabel = state.cancelInFlight ? "Requesting…"
            : state.cancelRequestStatus === "accepted" || state.cancelRequestStatus === "checking"
                ? "Waiting…"
                : state.cancelRequestStatus === "error" ? "Retry cancel" : "Request cancellation";
        const cancelButton = createElement("button", "recommendation-move-cancel-button", cancelLabel);
        cancelButton.type = "button";
        cancelButton.disabled = state.cancelInFlight || state.cancelRequestStatus === "accepted" || state.cancelRequestStatus === "checking";
        cancelButton.dataset.cancelMoveRecommendation = recommendation.recommendation_id;
        cancelButton.setAttribute("aria-label", `Request cancellation of move for ${recommendationFileName(recommendation)}`);
        action.appendChild(cancelButton);
        const progress = createElement("div", "recommendation-move-progress");
        const fileName = recommendationFileName(recommendation);
        const destination = destinationDriveName(recommendation);
        const details = createElement("div", "recommendation-move-progress-details");
        const fileLabel = createElement("span", "recommendation-move-progress-file", `Moving ${fileName}`);
        fileLabel.title = fileName;
        const destinationLabel = createElement("span", "recommendation-move-progress-destination", `To ${destination}`);
        destinationLabel.title = destination;
        details.append(fileLabel, destinationLabel);

        const track = createElement("div", "recommendation-move-progress-track");
        track.dataset.progressTrack = "true";
        track.setAttribute("role", "progressbar");
        track.setAttribute("aria-label", `Moving ${fileName} to ${destination}`);
        track.setAttribute("aria-valuemin", "0");
        track.setAttribute("aria-valuemax", "100");
        const fill = createElement("span", "recommendation-move-progress-fill");
        fill.dataset.progressFill = "true";
        track.appendChild(fill);

        const valueLabel = createElement("span", "recommendation-move-progress-value");
        valueLabel.dataset.progressValue = "true";
        progress.append(details, track, valueLabel);
        action.appendChild(progress);
        updateActionProgressUI(action, state, "move");
    }
    card.appendChild(action);
}

function renderCopyAction(card, recommendation) {
    if (recommendation.mode !== "ssd_caching" || recommendation.action !== "cache") return;

    const action = createElement("div", "recommendation-move-action");
    action.dataset.copyActionFor = recommendation.recommendation_id;
    const movement = resolveRecommendationCopy(recommendation);
    const state = copyController?.getState(recommendation.recommendation_id);
    const simulated = isDemoModeEnabled() || recommendation.demoSample === true ||
        String(state?.actionId ?? "").startsWith("demo-move-");
    const status = createElement("p", "recommendation-move-status");
    let buttonLabel = movement.available ? "Copy to SSD Cache" : "Copy unavailable";
    let buttonDisabled = !movement.available;
    let statusText = movement.reason || "Review the recommended file and SSD, then confirm to copy. The original stays in place.";

    if (state?.status === "starting") {
        buttonLabel = "Starting copy…";
        buttonDisabled = true;
        statusText = simulated ? "Starting a local demo copy. No file will be copied." : "Sending the confirmed copy recommendation to CORE.";
    } else if (state?.status === "running") {
        buttonLabel = "Copying…";
        buttonDisabled = true;
        const checkError = state.statusError ? ` Status check failed; retrying: ${state.statusError}` : "";
        const cancelStatus = state.cancelRequestStatus === "accepted"
            ? " Cancellation was accepted; waiting for action status to confirm the result."
            : state.cancelRequestStatus === "requesting"
                ? " Sending cancellation request."
                : state.cancelRequestStatus === "checking"
                    ? " Checking the copy status."
                    : state.cancelRequestStatus === "error"
                        ? ` Cancellation request failed: ${state.cancelError || "unknown error"}. The copy is still being tracked.`
                        : "";
        statusText = simulated
            ? `Demo cache copy ${state.actionId} is in progress. No real file is being copied.${cancelStatus}${checkError}`
            : `Copy action ${state.actionId} is in progress. The source file remains in place.${cancelStatus}${checkError}`;
    } else if (state?.status === "completed") {
        buttonLabel = "Copy completed";
        buttonDisabled = true;
        statusText = simulated
            ? "Demo cache copy completed. No real file was copied."
            : `Backend confirmed the copy to ${state.result}; the source remains in place.`;
    } else if (state?.status === "cancelled") {
        buttonLabel = "Copy cancelled · inspect destination";
        buttonDisabled = true;
        statusText = simulated
            ? "Demo copy cancelled. No real file was copied."
            : "The backend reported cancellation, but did not report partial-copy cleanup. Inspect source and destination before retrying.";
    } else if (state?.status === "failed") {
        buttonLabel = "Copy failed · inspect destination";
        buttonDisabled = true;
        statusText = simulated
            ? "Demo copy failure simulated. No real file was copied."
            : `Copy failed or was not confirmed: ${state.error || "unknown result"}. Inspect the source and destination before retrying.`;
    } else if (state?.status === "unknown") {
        buttonLabel = "Copy status unknown";
        buttonDisabled = true;
        statusText = simulated
            ? `Could not confirm the local demo copy: ${state.error}`
            : `${state.error} Inspect the source and destination before retrying.`;
    }

    const button = createElement("button", "recommendation-move-button", buttonLabel);
    button.type = "button";
    button.disabled = buttonDisabled;
    button.title = buttonDisabled ? statusText : "Review the source and destination, then confirm the cache copy.";
    if (movement.available && !["starting", "running", "completed", "cancelled", "failed", "unknown"].includes(state?.status)) {
        button.dataset.copyRecommendation = recommendation.recommendation_id;
    }
    status.textContent = statusText;
    if (state?.status) status.dataset.state = state.status;
    action.append(button, status);

    if (state?.status === "running") {
        const cancelButton = createElement(
            "button",
            "recommendation-move-cancel-button",
            state.cancelInFlight ? "Requesting…"
                : state.cancelRequestStatus === "accepted" || state.cancelRequestStatus === "checking"
                    ? "Waiting…"
                    : state.cancelRequestStatus === "error" ? "Retry cancel" : "Request cancellation"
        );
        cancelButton.type = "button";
        cancelButton.disabled = state.cancelInFlight || state.cancelRequestStatus === "accepted" || state.cancelRequestStatus === "checking";
        cancelButton.dataset.cancelCopyRecommendation = recommendation.recommendation_id;
        cancelButton.setAttribute("aria-label", `Request cancellation of cache copy for ${recommendationFileName(recommendation)}`);
        action.appendChild(cancelButton);

        const fileName = recommendationFileName(recommendation);
        const destination = destinationDriveName(recommendation);
        const progress = createElement("div", "recommendation-move-progress");
        const details = createElement("div", "recommendation-move-progress-details");
        const fileLabel = createElement("span", "recommendation-move-progress-file", `Copying ${fileName}`);
        fileLabel.title = fileName;
        const destinationLabel = createElement("span", "recommendation-move-progress-destination", `To SSD cache · ${destination}`);
        destinationLabel.title = destination;
        details.append(fileLabel, destinationLabel);

        const track = createElement("div", "recommendation-move-progress-track");
        track.dataset.progressTrack = "true";
        track.setAttribute("role", "progressbar");
        track.setAttribute("aria-label", `Copying ${fileName} to SSD cache on ${destination}`);
        track.setAttribute("aria-valuemin", "0");
        track.setAttribute("aria-valuemax", "100");
        const fill = createElement("span", "recommendation-move-progress-fill");
        fill.dataset.progressFill = "true";
        track.appendChild(fill);
        const valueLabel = createElement("span", "recommendation-move-progress-value");
        valueLabel.dataset.progressValue = "true";
        progress.append(details, track, valueLabel);
        action.appendChild(progress);
        updateActionProgressUI(action, state, "copy");
    }
    card.appendChild(action);
}

function updateActionProgressUI(action, state, operation = "move") {
    const track = action.querySelector("[data-progress-track]");
    const fill = action.querySelector("[data-progress-fill]");
    const value = action.querySelector("[data-progress-value]");
    const status = action.querySelector(".recommendation-move-status");
    const button = action.querySelector(".recommendation-move-button");
    if (!track || !fill || !value || !status || !button) return false;

    const simulated = String(state.actionId ?? "").startsWith("demo-move-");
    const verb = operation === "copy" ? "Copy" : "Move";
    const progress = getDisplayMoveProgress(state.progress, { isRunning: true });
    if (progress === null) {
        track.removeAttribute("aria-valuenow");
        track.setAttribute("aria-valuetext", `${verb} in progress; percentage not reported`);
        track.classList.add("is-indeterminate");
        fill.style.width = "35%";
        value.textContent = "Progress unavailable";
    } else {
        const progressLabel = formatMoveProgressPercent(progress);
        track.setAttribute("aria-valuenow", String(progress));
        track.setAttribute("aria-valuetext", simulated ? `${progressLabel}% simulated` : `${progressLabel}% reported by backend`);
        track.classList.remove("is-indeterminate");
        fill.style.width = `${progress}%`;
        value.textContent = `${progressLabel}%`;
    }

    const checkError = state.statusError ? ` Status check failed; retrying: ${state.statusError}` : "";
    const operationNoun = operation === "copy" ? "copy" : "move";
    const cancelStatus = state.cancelRequestStatus === "accepted"
        ? simulated
            ? " Demo cancellation is pending local confirmation."
            : ` Cancellation was accepted; waiting for the ${operationNoun} status to confirm the result.`
        : state.cancelRequestStatus === "requesting"
            ? simulated ? " Requesting local demo cancellation." : " Sending the cancellation request to the backend."
        : state.cancelRequestStatus === "checking"
            ? simulated ? " Checking the local demo action status." : ` The backend did not accept cancellation; checking the ${operationNoun} status.`
            : state.cancelRequestStatus === "error"
                ? ` Cancellation request failed: ${state.cancelError || "unknown error"}. The ${simulated ? "demo action" : operationNoun} is still being tracked.`
                : "";
    status.textContent = simulated
        ? operation === "copy"
            ? `Demo cache copy ${state.actionId} is in progress. No real file is being copied.${cancelStatus}${checkError}`
            : `Demo move ${state.actionId} is in progress. No file is being moved.${cancelStatus}${checkError}`
        : `${verb} action ${state.actionId} is in progress.${cancelStatus}${checkError}`;
    return true;
}

function updateRunningMoveAction(recommendationId, state) {
    const action = [...container.querySelectorAll("[data-move-action-for]")]
        .find(item => item.dataset.moveActionFor === recommendationId);
    if (!action) return false;
    const button = action.querySelector(".recommendation-move-button");
    if (!button) return false;
    button.textContent = "Moving…";
    button.disabled = true;
    const cancelButton = action.querySelector(".recommendation-move-cancel-button");
    if (cancelButton) {
        cancelButton.textContent = state.cancelInFlight ? "Requesting…"
            : state.cancelRequestStatus === "accepted" || state.cancelRequestStatus === "checking"
                ? "Waiting…"
                : state.cancelRequestStatus === "error" ? "Retry cancel" : "Request cancellation";
        cancelButton.disabled = state.cancelInFlight || state.cancelRequestStatus === "accepted" || state.cancelRequestStatus === "checking";
    }
    return updateActionProgressUI(action, state, "move");
}

function updateRunningCopyAction(recommendationId, state) {
    const action = [...container.querySelectorAll("[data-copy-action-for]")]
        .find(item => item.dataset.copyActionFor === recommendationId);
    if (!action) return false;
    const button = action.querySelector(".recommendation-move-button");
    if (!button) return false;
    button.textContent = "Copying…";
    button.disabled = true;
    const cancelButton = action.querySelector(".recommendation-move-cancel-button");
    if (cancelButton) {
        cancelButton.textContent = state.cancelInFlight ? "Requesting…"
            : state.cancelRequestStatus === "accepted" || state.cancelRequestStatus === "checking"
                ? "Waiting…"
                : state.cancelRequestStatus === "error" ? "Retry cancel" : "Request cancellation";
        cancelButton.disabled = state.cancelInFlight || state.cancelRequestStatus === "accepted" || state.cancelRequestStatus === "checking";
    }
    return updateActionProgressUI(action, state, "copy");
}

function openMoveConfirmation(recommendation, isDemo = false) {
    if (isDemo) {
        pendingMoveRecommendation = recommendation;
        pendingMoveIsDemo = true;
        pendingOperationController = moveController;
        confirmMoveButton.textContent = "Preview Move";
        moveDialogTitle.textContent = "Preview file move";
        moveDialogIntro.textContent = "This is a sample recommendation. Confirming will only preview the interaction; it will not send a request or move a file.";
        moveDialogWarning.textContent = "The source path and destination shown here are examples, not real storage locations.";
        moveDialogName.textContent = recommendation.demoFileName;
        moveDialogPath.textContent = recommendation.demoFilePath;
        moveDialogDestination.textContent = recommendation.demoDestinationLabel;
        moveDialog.showModal();
        return;
    }

    const movement = resolveRecommendationMove(
        recommendation,
        currentFileActivity,
        currentDevices,
        fileMoveCapability
    );
    if (!movement.available || !moveDialog) return;

    pendingMoveRecommendation = recommendation;
    pendingMoveIsDemo = false;
    pendingMoveIsPreview = isDemoModeEnabled() || recommendation.demoSample === true;
    pendingOperationController = moveController;
    confirmMoveButton.textContent = pendingMoveIsPreview ? "Simulate Move" : "Confirm Move";
    moveDialogTitle.textContent = pendingMoveIsPreview ? "Simulate file move" : "Confirm file move";
    moveDialogIntro.textContent = pendingMoveIsPreview
        ? "This is an interactive local demonstration using sample paths and data. No request will be sent and no file will be moved."
        : "This will move the file to another branch in the existing MergerFS pool.";
    moveDialogWarning.textContent = pendingMoveIsPreview
        ? "The paths and progress are simulated for the demo."
        : "Make sure the file is not open for writing. The destination branch must contain the matching parent directory.";
    moveDialogName.textContent = movement.file.name || movement.file.path;
    moveDialogPath.textContent = movement.file.path;
    moveDialogDestination.textContent = destinationDriveName(recommendation);
    if (pendingMoveIsPreview) {
        moveDialogName.textContent = "large_video.mp4 (demo sample)";
        moveDialogPath.textContent = "C:/Users/Demo/Documents/large_video.mp4";
        moveDialogDestination.textContent = "D:/Transferred (demo destination)";
    }
    moveDialog.showModal();
}

function openCopyConfirmation(recommendation) {
    const copy = resolveRecommendationCopy(recommendation);
    if (!copy.available || !moveDialog) return;

    pendingMoveRecommendation = recommendation;
    pendingMoveIsDemo = false;
    pendingMoveIsPreview = isDemoModeEnabled() || recommendation.demoSample === true;
    pendingOperationController = copyController;
    confirmMoveButton.textContent = pendingMoveIsPreview ? "Simulate Copy" : "Copy to SSD Cache";
    moveDialogTitle.textContent = pendingMoveIsPreview ? "Simulate SSD cache copy" : "Confirm SSD cache copy";
    moveDialogIntro.textContent = pendingMoveIsPreview
        ? "This runs a local progress simulation only. No file is copied and no request is sent to the backend."
        : "WSD will copy the recommended file to the target SSD and retain the original source file.";
    moveDialogWarning.textContent = pendingMoveIsPreview
        ? "The file path, target, and progress are demo data."
        : "The backend resolves the source and target from the saved recommendation. The recommendation must still be available and the backend must support the copy operation.";
    const file = getRecommendationFile(recommendation);
    moveDialogName.textContent = recommendationFileName(recommendation);
    moveDialogPath.textContent = file?.path || `Resolved by CORE from file ID ${recommendation.file_id ?? "unavailable"}`;
    moveDialogDestination.textContent = destinationDriveName(recommendation);
    if (pendingMoveIsPreview) {
        moveDialogName.textContent = "large_video.mp4 (demo sample)";
        moveDialogPath.textContent = "C:/Users/Demo/Documents/large_video.mp4";
        moveDialogDestination.textContent = "D:/Cache (demo SSD)";
    }
    moveDialog.showModal();
}

function initializeMoveActions() {
    function createController(execute, operation) {
        return createRecommendationMoveController({
            execute,
            getStatus: getFileActionStatus,
            cancelAction: cancelFileAction,
            operation,
            onChange: (recommendationId, state) => {
                const updated = operation === "copy"
                    ? updateRunningCopyAction(recommendationId, state)
                    : updateRunningMoveAction(recommendationId, state);
                if (state.status !== "running" || !updated) renderRecommendations(currentRecommendations);
                if (state.status === "completed" || state.status === "cancelled") {
                    void loadFileActivityLookup().then(() => renderRecommendations(currentRecommendations));
                }
            },
            onToast: ({ type, recommendation, message }) => showMovementToast(recommendation, type, message)
        });
    }

    moveController = createController(executeRecommendedFileMove, "move");
    copyController = createController(executeRecommendedFileCopy, "copy");

    container.addEventListener("click", event => {
        const demoButton = event.target.closest?.("[data-demo-move]");
        if (demoButton) {
            openMoveConfirmation(demoMoveRecommendation, true);
            return;
        }
        const cancelButton = event.target.closest?.("[data-cancel-move-recommendation]");
        if (cancelButton) {
            void moveController?.cancel(cancelButton.dataset.cancelMoveRecommendation);
            return;
        }
        const cancelCopyButton = event.target.closest?.("[data-cancel-copy-recommendation]");
        if (cancelCopyButton) {
            void copyController?.cancel(cancelCopyButton.dataset.cancelCopyRecommendation);
            return;
        }
        const button = event.target.closest?.("[data-move-recommendation]");
        if (button) {
            const recommendation = currentRecommendations.find(item =>
                item.recommendation_id === button.dataset.moveRecommendation
            );
            if (recommendation) openMoveConfirmation(recommendation);
            return;
        }
        const copyButton = event.target.closest?.("[data-copy-recommendation]");
        if (!copyButton) return;
        const recommendation = currentRecommendations.find(item =>
            item.recommendation_id === copyButton.dataset.copyRecommendation
        );
        if (recommendation) openCopyConfirmation(recommendation);
    });
    cancelMoveButton?.addEventListener("click", () => moveDialog.close());
    moveDialog?.addEventListener("close", () => {
        pendingMoveRecommendation = null;
        pendingMoveIsDemo = false;
        pendingMoveIsPreview = false;
        pendingOperationController = null;
        if (confirmMoveButton) confirmMoveButton.textContent = "Confirm Move";
    });
    confirmMoveButton?.addEventListener("click", () => {
        const recommendation = pendingMoveRecommendation;
        const controller = pendingOperationController;
        if (!recommendation || !controller) return;
        const isDemo = pendingMoveIsDemo;
        const isPreview = pendingMoveIsPreview;
        pendingMoveRecommendation = null;
        pendingMoveIsDemo = false;
        pendingMoveIsPreview = false;
        pendingOperationController = null;
        moveDialog.close();
        if (isDemo) {
            demoMovePreviewed = true;
            renderRecommendations(currentRecommendations);
            showMovementToast(recommendation, "preview");
            return;
        }
        if (isPreview) {
            void controller.start(recommendation);
            return;
        }
        void controller.start(recommendation);
    });

    moveDemoButton?.addEventListener("click", () => {
        showMoveDemo = !showMoveDemo;
        demoMovePreviewed = false;
        moveDemoButton.textContent = showMoveDemo ? "Hide Move Preview" : "Show Move Preview";
        moveDemoButton.setAttribute("aria-pressed", String(showMoveDemo));
        renderRecommendations(currentRecommendations);
    });

    demoScenario?.addEventListener("change", () => setDemoMoveScenario(demoScenario.value));
    demoReset?.addEventListener("click", () => {
        resetDemoMove();
        moveController.resetDemoActions();
        copyController.resetDemoActions();
        renderRecommendations(currentRecommendations);
        if (demoStatus) demoStatus.textContent = "Demo movement reset. Sample recommendation is ready.";
    });

    document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
            moveController.pause();
            copyController.pause();
        } else {
            moveController.resume();
            copyController.resume();
        }
    });
    window.addEventListener("pagehide", () => { moveController.pause(); copyController.pause(); });
    window.addEventListener("pageshow", () => { moveController.resume(); copyController.resume(); });
    window.addEventListener("beforeunload", () => {
        moveController.dispose();
        copyController.dispose();
        for (const entry of movementToasts.values()) {
            window.clearTimeout(entry.dismissTimer);
            window.clearTimeout(entry.removeTimer);
        }
        movementToasts.clear();
    });
}

/* EMPTY AND ERROR STATES */

function showMessage(
    message,
    className = "recommendations-empty"
) {
    container.replaceChildren(
        createElement("p", className, message)
    );
}

/* RECOMMENDATION RENDERING */

function renderRecommendations(recommendations) {
    const validRecommendations =
        filterDisplayableRecommendations(recommendations);

    currentRecommendations = validRecommendations;
    const previewModeMatches = modeSelect?.value !== "ssd_caching";
    const displayRecommendations = showMoveDemo && previewModeMatches && !isDemoModeEnabled()
        ? [...validRecommendations, demoMoveRecommendation]
        : validRecommendations;
    let sortedRecommendations = sortRecommendations(displayRecommendations);
    if (sortSelect?.value === "benefit") {
        sortedRecommendations.sort((a, b) => {
            const av = typeof a.estimated_benefit === "number" ? a.estimated_benefit : null;
            const bv = typeof b.estimated_benefit === "number" ? b.estimated_benefit : null;
            if (av === null && bv === null) return 0;
            if (av === null) return 1;
            if (bv === null) return -1;
            return bv - av;
        });
    }
    const query = (filterInput?.value ?? "").trim().toLowerCase();
    if (query) {
        sortedRecommendations = sortedRecommendations.filter(item =>
            JSON.stringify(item).toLowerCase().includes(query)
        );
    }

    container.replaceChildren();

    if (sortedRecommendations.length === 0) {
        showMessage(EMPTY_RECOMMENDATIONS_MESSAGE);

        return 0;
    }

    for (const recommendation of sortedRecommendations) {
        const card = createElement(
            "article",
            "recommendation-card"
        );
        if (recommendation.demoPreview) card.dataset.demoPreviewCard = "true";
        if (recommendation.demoSample) card.dataset.demoSampleCard = "true";

        /* HEADER */

        const header = createElement(
            "div",
            "recommendation-card-header"
        );

        const titleGroup = createElement(
            "div",
            "recommendation-title-group"
        );

        const hasFile = recommendation.file_id !== null &&
            recommendation.file_id !== undefined &&
            recommendation.file_id !== "";

        const file = recommendation.demoPreview
            ? { name: recommendation.demoFileName, path: recommendation.demoFilePath }
            : getRecommendationFile(recommendation);
        const title = file?.name || file?.path || (hasFile
            ? `File ID: ${recommendation.file_id}`
            : "Storage recommendation");

        const mode = recommendation.mode ?? "Unknown mode";
        const action = recommendation.action ?? "Unknown action";

        titleGroup.append(
            createElement("h3", "", title),
            createElement(
                "p",
                "recommendation-subtitle",
                `${mode} · ${action}`
            )
        );

        const approvalRequired =
            recommendation.requires_approval === true;

        const approvalBadge = createElement(
            "span",
            recommendation.demoPreview || recommendation.demoSample
                ? "recommendation-badge demo-preview-badge"
                : approvalRequired
                ? "recommendation-badge approval-required"
                : "recommendation-badge",
            recommendation.demoPreview || recommendation.demoSample
                ? recommendation.demoPreview ? "Demo preview" : "Demo sample"
                : approvalRequired
                ? "Approval required"
                : "No approval flagged"
        );

        header.append(titleGroup, approvalBadge);
        card.appendChild(header);

        /* DETAILS */

        addDetail(card, "Reason", recommendation.reason);
        if (file?.path) addDetail(card, "File path", file.path);
        addDetail(card, "Source device", recommendation.source_device_id);
        addDetail(card, "Target device", recommendation.target_device_id);
        addDetail(card, "Estimated benefit", recommendation.estimated_benefit);
        addDetail(card, "Generated", formatDate(recommendation.created_at_utc));

        /* CONSTRAINTS */

        const constraints = Array.isArray(recommendation.constraints)
            ? recommendation.constraints
            : [];

        card.appendChild(
            createElement("h4", "", "Constraints")
        );

        if (constraints.length === 0) {
            card.appendChild(
                createElement("p", "", "No constraints provided.")
            );
        } else {
            const list = createElement(
                "ul",
                "recommendation-constraints"
            );

            for (const constraint of constraints) {
                list.appendChild(
                    createElement("li", "", formatValue(constraint))
                );
            }

            card.appendChild(list);
        }

        /* IDENTIFIER */

        card.appendChild(
            createElement(
                "p",
                "recommendation-id",
                recommendation.demoPreview || recommendation.demoSample
                    ? "Demo sample card; local simulation only"
                    : `ID: ${recommendation.recommendation_id ?? "Unavailable"}`
            )
        );

        renderMoveAction(card, recommendation);
        renderCopyAction(card, recommendation);

        container.appendChild(card);
    }

    return sortedRecommendations.length;
}

/* LOAD SAVED RECOMMENDATIONS */

async function loadRecommendations() {
    if (isLoadingRecommendations) return;
    isLoadingRecommendations = true;
    updateRefreshAvailability();
    statusElement.textContent =
        "Loading saved recommendations...";

    try {
        const [allSavedRecommendations] = await Promise.all([
            getRecommendations(),
            loadFileActivityLookup(),
            loadMoveContext()
        ]);

        if (isDemoModeEnabled()) {
            const mode = modeSelect?.value || getPreferredRecommendationMode();
            const recommendations = await getRecommendations(mode);
            const count = renderRecommendations(recommendations);
            statusElement.textContent = `${count} local demo recommendation(s) for ${mode === "ssd_caching" ? "SSD Caching" : "RAID 0 / file-level pooling"}. No backend request was made.`;
            syncAdoptedDemoAction();
            return;
        }

        const latestSavedMode = getLatestBackendRecommendationMode(allSavedRecommendations);
        // The newest saved recommendation is evidence of a prior request, not
        // a global active algorithm. Keep the browser's confirmed request mode.

        const mode = modeSelect?.value || getPreferredRecommendationMode();
        const recommendations = await getRecommendations(mode);

        const displayedCount =
            renderRecommendations(recommendations);
        const previewShown = Boolean(container.querySelector("[data-demo-preview-card]"));
        const savedCount = displayedCount - (previewShown ? 1 : 0);

        const modeLabel = mode === "raid0"
            ? "RAID 0 / file-level pooling"
            : mode === "ssd_caching" ? "SSD caching" : "all modes";
        const backendModeNote = latestSavedMode
            ? `The backend's newest saved record uses ${latestSavedMode}.`
            : allSavedRecommendations.length
                ? "Saved backend records do not identify one unambiguous newest policy."
                : "No saved backend record identifies a previous policy.";
        statusElement.textContent = `${savedCount} saved recommendation(s) for ${modeLabel}. ${backendModeNote} The selector shows this browser's last successfully requested policy. No global active-algorithm setting is exposed.${previewShown ? " A demo move preview card is also shown." : ""}`;

    } catch (error) {
        console.error("Failed to load recommendations:", error);

        statusElement.textContent =
            `Could not load recommendations: ${error.message}`;

        showMessage(
            "Unable to load recommendations. Please try again.",
            "recommendations-error"
        );
    } finally {
        isLoadingRecommendations = false;
        updateRefreshAvailability();
    }
}

/* REFRESH RECOMMENDATIONS */

async function handleRefresh() {
    if (isRefreshing || isLoadingRecommendations) return;

    isRefreshing = true;
    updateRefreshAvailability();
    refreshButton.textContent = "Refreshing...";
    statusElement.textContent = "Generating recommendations...";

    try {
        // The backend generates and saves recommendations before returning.
        // “All modes” filters saved results; the backend defaults refresh to
        // RAID 0, so make the generated mode explicit in that case.
        const mode = modeSelect?.value || getPreferredRecommendationMode();
        if (isDemoModeEnabled()) {
            const generated = await refreshRecommendations(mode);
            lastConfirmedRequestMode = mode;
            setPreferredRecommendationMode(mode);
            const count = renderRecommendations(generated);
            statusElement.textContent = `${count} local demo recommendation(s) generated. No backend request or storage operation occurred.`;
            syncAdoptedDemoAction();
            return;
        }
        const generated = await refreshRecommendations(mode);

        if (!Array.isArray(generated)) {
            throw new Error(
                "Expected the refresh response data to be an array."
            );
        }
        const unexpectedMode = generated.find(item => item?.mode && item.mode !== mode);
        if (unexpectedMode) {
            throw new Error(`The backend returned a recommendation for ${unexpectedMode.mode} after a ${mode} request.`);
        }

        lastConfirmedRequestMode = mode;
        setPreferredRecommendationMode(mode);

        await Promise.all([loadFileActivityLookup(), loadMoveContext()]);

        const generatedCount =
            renderRecommendations(generated);
        const previewShown = Boolean(container.querySelector("[data-demo-preview-card]"));
        const generatedRealCount = generatedCount - (previewShown ? 1 : 0);

        const modeLabel = mode === "ssd_caching"
            ? "SSD Caching"
            : "RAID 0 / file-level pooling";
        statusElement.textContent =
            `${generatedRealCount} ${modeLabel} recommendation(s) generated and saved by the backend. This records the policy used for this request; it does not set a global active algorithm or change storage configuration.${previewShown ? " A demo move preview card is also shown." : ""}`;

    } catch (error) {
        console.error("Failed to refresh recommendations:", error);

        statusElement.textContent =
            `Could not generate recommendations: ${error.message}`;
        if (lastConfirmedRequestMode) modeSelect.value = lastConfirmedRequestMode;

        // Do not erase previously displayed recommendations on failure.
        if (container.childElementCount === 0) {
            showMessage(
                "Recommendation generation failed. Please try again.",
                "recommendations-error"
            );
        }

    } finally {
        isRefreshing = false;
        updateRefreshAvailability();
        refreshButton.textContent = "Generate recommendations";
    }
}

/* INITIALIZATION */

if (!container || !statusElement || !refreshButton || !modeSelect) {
    console.error(
        "Recommendations page is missing one or more required HTML elements."
    );
} else {
    initializeMoveActions();
    refreshButton.addEventListener("click", handleRefresh);
    if (modeSelect) modeSelect.value = getPreferredRecommendationMode();
    modeSelect?.addEventListener("change", () => {
        updateRefreshAvailability();
        void handleRefresh();
    });
    filterInput?.addEventListener("input", () => renderRecommendations(currentRecommendations));
    sortSelect?.addEventListener("change", () => renderRecommendations(currentRecommendations));
    updateRefreshAvailability();
    function syncDemoControls(enabled) {
        if (demoControls) {
            demoControls.hidden = !enabled;
            demoControls.open = enabled;
        }
        if (moveDemoButton) moveDemoButton.hidden = enabled;
        if (demoScenario) demoScenario.value = getDemoMoveScenario();
    }
    function syncAdoptedDemoAction() {
        const action = getDemoAction();
        if (!action || !["running", "cancelling"].includes(action.status)) return;
        const recommendation = currentRecommendations.find(item => item.recommendation_id === action.recommendationId);
        const controller = action.operation === "copy" ? copyController : moveController;
        const current = recommendation && controller.getState(recommendation.recommendation_id);
        if (recommendation && current?.status !== "starting") controller.adopt(recommendation, action.actionId);
    }
    syncDemoControls(isDemoModeEnabled());
    subscribeDemoMode(enabled => {
        syncDemoControls(enabled);
        void loadRecommendations();
    });
    subscribeDemoSimulation(() => {
        if (!isDemoModeEnabled()) return;
        if (demoScenario) demoScenario.value = getDemoMoveScenario();
        syncAdoptedDemoAction();
        if (demoStatus) {
            const action = getDemoAction();
            demoStatus.textContent = action
                ? `Demo ${action.operation === "copy" ? "cache copy" : "movement"}: ${action.status}. No real file operation is performed.`
                : "Demo controls are ready. Simulations are local and do not move or copy files.";
        }
        renderRecommendations(currentRecommendations);
    });
    loadRecommendations();
}
