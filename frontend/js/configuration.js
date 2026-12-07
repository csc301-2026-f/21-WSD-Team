// SPDX-FileCopyrightText: 2026 Wise Storage Director contributors
// SPDX-License-Identifier: GPL-3.0-only
import { getCapabilities, refreshRecommendations } from "./api.js";
import { getStorageModeStatus } from "./storageModeStatus.js";
import { isDemoModeEnabled, subscribeDemoMode } from "./demoMode.js";
import {
    getPreferredRecommendationMode,
    recommendationAlgorithmLabel,
    normalizeRecommendationMode,
    setPreferredRecommendationMode
} from "./recommendationMode.js";

const body = document.getElementById("capabilities-body");
const status = document.getElementById("configuration-status");
const modeRadios = [...document.querySelectorAll('input[name="storage-mode"]')];
const modeSelectionNote = document.getElementById("mode-selection-note");
const retryModeRefreshButton = document.getElementById("retry-mode-refresh");
const modeOptions = document.querySelector(".mode-options");
const modeToast = document.getElementById("mode-selection-toast");
const modeToastMessage = document.getElementById("mode-selection-toast-message");
const selectionStatus = document.getElementById("mode-selection-note");
let toastDismissTimer = null;
let toastHideTimer = null;
let refreshingMode = false;
let pendingRetryMode = null;
let capabilityLoadGeneration = 0;
const features = [
    ["Device metrics", "device_metrics"],
    ["Process metrics", "process_metrics"],
    ["Process to device attribution", "process_to_device_attribution"],
    ["File access metrics", "file_access_metrics"],
    ["Existing MergerFS pool detection", "file_level_pooling"],
    ["SSD cache execution", "ssd_caching"],
    ["File move execution", "file_move"],
    ["Dry run action", "dry_run_action"]
];

function updateSelection() {
    const selected = modeRadios.find(radio => radio.checked)?.value;
    const label = recommendationAlgorithmLabel(selected);
    if (selectionStatus) selectionStatus.textContent = isDemoModeEnabled()
        ? `${label} is selected for local demo recommendations. No backend request or storage configuration change occurs.`
        : `${label} is the selected recommendation policy. This does not change active storage configuration.`;
}

function showModeSelectionToast(selected) {
    if (!modeToast || !modeToastMessage) return;

    window.clearTimeout(toastDismissTimer);
    window.clearTimeout(toastHideTimer);
    modeToast.classList.remove("is-leaving", "is-entering");

    modeToastMessage.textContent = isDemoModeEnabled()
        ? `${recommendationAlgorithmLabel(selected)} selected for demo`
        : `${recommendationAlgorithmLabel(selected)} selected`;
    modeToast.hidden = false;
    void modeToast.offsetWidth;
    modeToast.classList.add("is-entering");

    toastDismissTimer = window.setTimeout(() => {
        modeToast.classList.remove("is-entering");
        modeToast.classList.add("is-leaving");
        toastHideTimer = window.setTimeout(() => {
            modeToast.hidden = true;
            modeToast.classList.remove("is-leaving");
        }, 240);
    }, 2760);
}

async function selectRecommendationMode(mode) {
    const previousMode = getPreferredRecommendationMode();
    const normalizedMode = normalizeRecommendationMode(mode);
    modeRadios.forEach(radio => { radio.checked = radio.value === normalizedMode; });
    updateSelection();
    if (refreshingMode) return;

    refreshingMode = true;
    const label = recommendationAlgorithmLabel(normalizedMode);
    const refreshStatus = document.getElementById("configuration-status");
    if (retryModeRefreshButton) retryModeRefreshButton.hidden = true;
    modeRadios.forEach(radio => { radio.disabled = true; });
    modeOptions?.setAttribute("aria-busy", "true");
    if (refreshStatus) {
        refreshStatus.setAttribute("role", "status");
        refreshStatus.dataset.state = "loading";
        refreshStatus.textContent = isDemoModeEnabled()
            ? `Preparing local demo recommendations with ${label}…`
            : `Generating recommendations with ${label}…`;
    }
    try {
        const recommendations = await refreshRecommendations(normalizedMode);
        if (!Array.isArray(recommendations)) {
            throw new Error("The recommendation refresh response was not a list.");
        }
        setPreferredRecommendationMode(normalizedMode);
        pendingRetryMode = null;
        if (refreshStatus) {
            refreshStatus.dataset.state = "success";
            refreshStatus.textContent = isDemoModeEnabled()
                ? `${label} returned ${recommendations.length} local demo recommendation(s). No backend request was made.`
                : `${label} generated ${recommendations.length} recommendation(s). The selection is saved in this browser.`;
        }
        showModeSelectionToast(normalizedMode);
    } catch (error) {
        pendingRetryMode = normalizedMode;
        modeRadios.forEach(radio => { radio.checked = radio.value === previousMode; });
        updateSelection();
        if (refreshStatus) {
            refreshStatus.setAttribute("role", "alert");
            refreshStatus.dataset.state = "error";
            refreshStatus.textContent = `Could not generate recommendations with ${label}: ${error.message}.`;
        }
        if (retryModeRefreshButton) retryModeRefreshButton.hidden = false;
    } finally {
        refreshingMode = false;
        modeOptions?.removeAttribute("aria-busy");
        modeRadios.forEach(radio => { radio.disabled = false; });
    }
}

function renderModeStatus(capabilities, key, badgeId, detailId) {
    const badge = document.getElementById(badgeId);
    const detail = document.getElementById(detailId);
    const mode = key === "ssd_caching" ? "ssd_caching" : "raid0";
    const modeStatus = getStorageModeStatus(mode, capabilities);
    if (capabilities?.demo && key === "ssd_caching") {
        badge.textContent = "Recommendations supported";
        badge.dataset.state = "available";
        detail.textContent = "Algorithm 2 is supported; the displayed capability data is illustrative and does not represent active cache execution.";
        return;
    }
    badge.textContent = capabilities?.demo ? "Demo sample" : modeStatus.label;
    badge.dataset.state = capabilities?.demo ? "unknown" : modeStatus.state;
    detail.textContent = capabilities?.demo
        ? "Illustrative demo capability only; the connected backend was not queried."
        : modeStatus.detail;
}

function render(capabilities) {
    renderModeStatus(capabilities, "file_level_pooling", "raid0-status-badge", "raid0-status-detail");
    renderModeStatus(capabilities, "ssd_caching", "cache-status-badge", "cache-status-detail");
    body.replaceChildren();
    for (const [label, key] of features) {
        const row = document.createElement("tr");
        const name = document.createElement("td"); name.textContent = label;
        const state = document.createElement("td");
        const value = capabilities && Object.hasOwn(capabilities, key) ? capabilities[key] : null;
        if (key === "file_level_pooling") {
            state.textContent = capabilities?.demo ? "Demo sample" : value === true ? "Pool detected" : value === false ? "Not detected / unavailable" : "Not reported";
        } else if (key === "ssd_caching") {
            state.textContent = capabilities?.demo ? "Demo sample" : value === true ? "Capability reported" : value === false ? "Unavailable" : "Not reported";
        } else {
            state.textContent = value === true ? "Supported" : value === false ? "Unavailable" : "Not reported";
        }
        const details = document.createElement("td");
        if (capabilities?.demo) {
            details.textContent = "Illustrative demo capability only; it does not represent the connected backend and does not configure storage.";
        } else if (key === "file_level_pooling") {
            details.textContent = "Indicates whether the backend detects an existing MergerFS pool; WSD does not create or configure it.";
        } else if (key === "ssd_caching") {
            details.textContent = "Algorithm 2 recommendation policy is supported. This capability reports cache execution support; the current backend reports it unavailable.";
        } else {
            details.textContent = value === true ? "Reported by the backend; no configuration control is exposed here." : "No active frontend control or supporting configuration endpoint.";
        }
        row.append(name, state, details); body.appendChild(row);
    }
}

async function loadCapabilityStatus() {
    const generation = ++capabilityLoadGeneration;
    const demoModeAtRequest = isDemoModeEnabled();
    try {
        const capabilities = await getCapabilities();
        if (generation !== capabilityLoadGeneration || demoModeAtRequest !== isDemoModeEnabled()) return;
        render(capabilities);
        if (!refreshingMode) status.textContent = capabilities?.demo
            ? "Showing illustrative demo capability data. The backend was not queried."
            : "Capabilities loaded from the connected backend.";
    } catch (error) {
        if (generation !== capabilityLoadGeneration || demoModeAtRequest !== isDemoModeEnabled()) return;
        render(null);
        if (!refreshingMode) status.textContent = `Could not load backend capabilities: ${error.message}. Mode availability is unknown.`;
    }
}

const initialMode = getPreferredRecommendationMode();
modeRadios.forEach(radio => {
    radio.checked = radio.value === initialMode;
    radio.addEventListener("change", () => { void selectRecommendationMode(radio.value); });
});
retryModeRefreshButton?.addEventListener("click", () => {
    void selectRecommendationMode(pendingRetryMode || getPreferredRecommendationMode());
});
updateSelection();

void loadCapabilityStatus();
subscribeDemoMode(() => {
    updateSelection();
    void loadCapabilityStatus();
});
