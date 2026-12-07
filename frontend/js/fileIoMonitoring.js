// SPDX-FileCopyrightText: 2026 Wise Storage Director contributors
// SPDX-License-Identifier: GPL-3.0-only
import {
    createFileSubscription,
    cancelFileAction,
    deleteFileSubscription,
    executeFileMove,
    getCapabilities,
    getFileActionStatus,
    getFileSubscriptions,
    getLatestFileActivity,
    isMockDataEnabled,
    getOS
} from "./api.js";
import { filterAndSortFileActivity, normalizeFileActivity, summarizeFileActivity } from "./fileIoApi.js";
import { createRollingFileActivityHistory, rankFileActivity } from "./fileIoHistory.js";
import { renderFileActivityHistory } from "./fileIoHistoryCharts.js";
import { formatMoveProgressPercent, getDisplayMoveProgress } from "./recommendationMoveActions.js";
import { isDemoModeEnabled, subscribeDemoMode } from "./demoMode.js";
import { getDemoAction, getDemoMoveScenario, resetDemoMove, setDemoMoveScenario, subscribeDemoSimulation } from "./demoSimulation.js";

let pageRows = null;
let selectedFile = null;
let reportedCapability = null;
let isLoading = false;
let lastLoadError = null;
let refreshTimer = null;
let pageIsActive = true;
let modeGeneration = 0;
let refreshPending = false;
let fileMoveCapability = null;
let subscriptionsMutationPending = false;
let activeMoveActionId = null;
let movePollTimer = null;
let moveRequestPending = false;
let moveCancelState = null;
let moveStatusPollingActionId = null;
let activeMoveSourcePath = "";
let activeMoveDestination = "";
const liveFileHistory = createRollingFileActivityHistory();
const mockFileHistory = createRollingFileActivityHistory();

const MAX_RENDERED_ROWS = 500;
const POLL_INTERVAL_MS = 5000;
const valid = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
const unavailable = "Unavailable";
const isAbsolutePath = path => path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");

function setText(id, value) {
    const element = document.getElementById(id);
    if (element) element.textContent = value;
}

function formatBytes(value) {
    if (!valid(value)) return unavailable;
    const units = ["bytes", "KB", "MB", "GB", "TB", "PB"];
    let amount = value;
    let unit = 0;
    while (amount >= 1024 && unit < units.length - 1) {
        amount /= 1024;
        unit += 1;
    }
    return `${amount.toLocaleString("en-CA", { maximumFractionDigits: unit ? 2 : 0 })} ${units[unit]}`;
}

function formatCount(value) {
    return valid(value) ? value.toLocaleString("en-CA", { maximumFractionDigits: 0 }) : unavailable;
}

function formatRate(value) {
    return valid(value) ? `${formatBytes(value)}/s` : unavailable;
}

function formatTime(value) {
    const time = Date.parse(value);
    return Number.isFinite(time) ? new Date(time).toLocaleString() : unavailable;
}

function totalBytes(row) {
    return valid(row.readBytes) && valid(row.writeBytes)
        ? row.readBytes + row.writeBytes
        : null;
}

function totalOperations(row) {
    return valid(row.readOps) && valid(row.writeOps)
        ? row.readOps + row.writeOps
        : null;
}

function formatAvailableTotal(rows, field, formatter) {
    if (rows.length === 0) return "No activity";
    const values = rows.map(row => row[field]).filter(valid);
    if (!values.length) return "No measurements";
    const subtotal = values.reduce((total, value) => total + value, 0);
    return `${values.length < rows.length ? "At least " : ""}${formatter(subtotal)}`;
}

function renderSummary(rows, observations = []) {
    if (rows === null) {
        setText("file-total-count", "Waiting for activity");
        setText("file-total-read-bytes", "Waiting for activity");
        setText("file-total-write-bytes", "Waiting for activity");
        setText("file-total-read-ops", "Waiting for activity");
        setText("file-total-write-ops", "Waiting for activity");
        setText("file-most-active", "Collecting activity");
        document.getElementById("file-most-active").removeAttribute("title");
        return;
    }

    setText("file-total-count", rows.length.toLocaleString("en-CA"));
    setText("file-total-read-bytes", formatAvailableTotal(rows, "readBytes", formatBytes));
    setText("file-total-write-bytes", formatAvailableTotal(rows, "writeBytes", formatBytes));
    setText("file-total-read-ops", formatAvailableTotal(rows, "readOps", formatCount));
    setText("file-total-write-ops", formatAvailableTotal(rows, "writeOps", formatCount));

    const highestRate = rankFileActivity(observations, 1)[0];
    const currentWindowMostActive = summarizeFileActivity(rows).mostActiveFile;
    const mostActive = highestRate ?? currentWindowMostActive;
    const mostActiveElement = document.getElementById("file-most-active");
    if (mostActive?.path || mostActive?.name) {
        mostActiveElement.textContent = mostActive.name || mostActive.path;
        mostActiveElement.title = highestRate
            ? `Highest average observed throughput across available recent activity samples: ${mostActive.path || mostActive.name}`
            : `Highest total I/O among files with complete byte measurements in the latest response: ${mostActive.path || mostActive.name}`;
    } else {
        mostActiveElement.textContent = rows.length ? "Insufficient measurements" : "No activity";
        mostActiveElement.title = "A file cannot be ranked until its activity can be measured.";
    }
}

function renderDetails(row) {
    const grid = document.getElementById("file-detail-grid");
    const gridWindows = document.getElementById("file-detail-grid-windows");
    grid.replaceChildren();
    gridWindows.replaceChildren();
    if (!row) {
        setText("file-detail-status", "Select a file with returned activity to inspect its details.");
        setText("file-detail-status-windows", "Select a file with returned activity to inspect its details.");
        updateMoveControl();
        return;
    }

    setText("file-detail-status", row.path || row.name || "Selected file");
    setText("file-detail-status-windows", row.path || row.name || "Selected file");
    const details = [
        ["Full path", row.path], ["File name", row.name], ["Host ID", row.hostId],
        ["File ID", row.fileId], ["Device ID", row.deviceId], ["Collection source", row.source],
        ["Read bytes", formatBytes(row.readBytes)], ["Write bytes", formatBytes(row.writeBytes)],
        ["Read operations", formatCount(row.readOps)], ["Write operations", formatCount(row.writeOps)],
        ["Total bytes transferred", formatBytes(totalBytes(row))],
        ["File size", formatBytes(row.fileSizeBytes)],
        ["Read throughput", formatRate(row.readBytesPerSec)], ["Write throughput", formatRate(row.writeBytesPerSec)],
        ["Window start", formatTime(row.windowStartUtc)], ["Window end", formatTime(row.windowEndUtc)],
        ["Observed timestamp", formatTime(row.observedAt)]
    ];
    if (row.processName) details.push(["Process (simulated)", row.processName]);

    for (const [label, value] of details) {
        const item = document.createElement("div");
        item.className = "file-detail-item";
        const heading = document.createElement("span");
        heading.textContent = label;
        const content = document.createElement("strong");
        content.textContent = value == null ? unavailable : String(value);
        item.append(heading, content);
        grid.appendChild(item);
        gridWindows.appendChild(item.cloneNode(true));
    }
    updateMoveControl();
}

function updateMoveControl() {
    const buttonWindows = document.getElementById("file-move-button-windows");
    const destinationWindows = document.getElementById("file-move-destination-windows");
    const cancelButtonWindows = document.getElementById("file-move-cancel-button-windows");
    const button = document.getElementById("file-move-button");
    const cancelButton = document.getElementById("file-move-cancel-button");
    const destination = document.getElementById("file-move-destination");
    if ((!button || !destination) && (!buttonWindows || !destinationWindows)) return;
    const demoMode = isDemoModeEnabled();
    button.textContent = demoMode ? "Simulate file move" : "Move selected file";
    buttonWindows.textContent = demoMode ? "Simulate file move" : "Move selected file";
    button.disabled = fileMoveCapability === null || !selectedFile?.path || activeMoveActionId !== null || moveRequestPending;
    buttonWindows.disabled = fileMoveCapability === null || !selectedFile?.path || activeMoveActionId !== null || moveRequestPending;
    destination.disabled = fileMoveCapability === null || activeMoveActionId !== null || moveRequestPending;
    destinationWindows.disabled = fileMoveCapability === null || activeMoveActionId !== null || moveRequestPending;
    if (cancelButton) {
        cancelButton.hidden = activeMoveActionId === null || (demoMode && !activeMoveActionId.startsWith("demo-move-"));
        cancelButton.disabled = ["requesting", "accepted", "checking-rejected"].includes(moveCancelState);
        cancelButton.textContent = moveCancelState === "requesting" ? "Requesting…"
            : moveCancelState === "accepted" || moveCancelState === "checking-rejected" ? "Waiting…"
                : moveCancelState === "error" ? "Retry cancellation" : "Request cancellation";
    }
    if (cancelButtonWindows) {
        cancelButtonWindows.hidden = activeMoveActionId === null || (demoMode && !activeMoveActionId.startsWith("demo-move-"));
        cancelButtonWindows.disabled = ["requesting", "accepted", "checking-rejected"].includes(moveCancelState);
        cancelButtonWindows.textContent = moveCancelState === "requesting" ? "Requesting…"
            : moveCancelState === "accepted" || moveCancelState === "checking-rejected" ? "Waiting…"
                : moveCancelState === "error" ? "Retry cancellation" : "Request cancellation";
    }
}

function renderMoveProgress(progress, isRunning, completedSuccessfully = false, isDemoAction = activeMoveActionId?.startsWith("demo-move-") === true) {
    const panel = document.getElementById("file-move-progress");
    const file = document.getElementById("file-move-progress-file");
    const destination = document.getElementById("file-move-progress-destination");
    const track = document.getElementById("file-move-progress-track");
    const fill = document.getElementById("file-move-progress-fill");
    const value = document.getElementById("file-move-progress-value");
    const panelWindows = document.getElementById("file-move-progress-windows");
    const fileWindows = document.getElementById("file-move-progress-file-windows");
    const destinationWindows = document.getElementById("file-move-progress-destination-windows");
    const trackWindows = document.getElementById("file-move-progress-track-windows");
    const fillWindows = document.getElementById("file-move-progress-fill-windows");
    const valueWindows = document.getElementById("file-move-progress-value-windows");
    if ((!panel || !track || !fill || !value) && (!panelWindows || !trackWindows || !fillWindows || !valueWindows)) return;

    panel.hidden = false;
    panelWindows.hidden = false;
    if (file) file.textContent = activeMoveSourcePath;
    if (fileWindows) fileWindows.textContent = activeMoveSourcePath;
    if (destination) destination.textContent = activeMoveDestination;
    if (destinationWindows) destinationWindows.textContent = activeMoveDestination;
    const percent = getDisplayMoveProgress(progress, { isRunning, completedSuccessfully });
    if (percent === null) {
        track.removeAttribute("aria-valuenow");
        track.setAttribute("aria-valuetext", isRunning ? "Move in progress; percentage not reported" : "Final progress not reported");
        track.classList.toggle("is-indeterminate", isRunning);
        trackWindows.removeAttribute("aria-valuenow");
        trackWindows.setAttribute("aria-valuetext", isRunning ? "Move in progress; percentage not reported" : "Final progress not reported");
        trackWindows.classList.toggle("is-indeterminate", isRunning);
        fill.style.width = isRunning ? "35%" : "0%";
        fillWindows.style.width = isRunning ? "35%" : "0%";
        value.textContent = isRunning ? "Progress unavailable" : "Final progress unavailable";
        valueWindows.textContent = isRunning ? "Progress unavailable" : "Final progress unavailable";
        return;
    }

    const progressLabel = formatMoveProgressPercent(percent);
    track.setAttribute("aria-valuenow", String(percent));
    trackWindows.setAttribute("aria-valuenow", String(percent));
    const sourceLabel = isDemoAction ? "simulated" : "reported by backend";
    track.setAttribute("aria-valuetext", `${progressLabel}% ${sourceLabel}`);
    track.classList.remove("is-indeterminate");
    trackWindows.setAttribute("aria-valuetext", `${progressLabel}% ${sourceLabel}`);
    trackWindows.classList.remove("is-indeterminate");
    fill.style.width = `${percent}%`;
    fillWindows.style.width = `${percent}%`;
    value.textContent = `${progressLabel}% ${sourceLabel}`;
    valueWindows.textContent = `${progressLabel}% ${sourceLabel}`;
}

function filteredRows() {
    return filterAndSortFileActivity(pageRows ?? [], {
        query: document.getElementById("file-search").value,
        activity: document.getElementById("file-activity-filter").value,
        sort: document.getElementById("file-sort").value
    });
}

function makeCell(row, value, { title = null, className = "" } = {}) {
    const cell = document.createElement("td");
    cell.textContent = value;
    if (title) cell.title = title;
    if (className) cell.className = className;
    row.appendChild(cell);
}

function renderTable() {
    const body = document.getElementById("file-activity-body");
    const rows = filteredRows();
    body.replaceChildren();

    for (const row of rows.slice(0, MAX_RENDERED_ROWS)) {
        const tr = document.createElement("tr");
        tr.tabIndex = 0;
        tr.setAttribute("role", "button");
        makeCell(tr, row.path || unavailable, { title: row.path, className: "file-path-cell" });
        makeCell(tr, row.name || unavailable, { title: row.name, className: "file-name-cell" });
        makeCell(tr, formatBytes(row.readBytes));
        makeCell(tr, formatBytes(row.writeBytes));
        makeCell(tr, formatBytes(totalBytes(row)));
        makeCell(tr, formatCount(row.readOps));
        makeCell(tr, formatCount(row.writeOps));
        makeCell(tr, formatCount(totalOperations(row)));
        makeCell(tr, formatBytes(row.fileSizeBytes));
        makeCell(tr, row.source || unavailable, { title: row.source, className: "file-source-cell" });

        const key = row.fileId || row.path;
        if (selectedFile && key === (selectedFile.fileId || selectedFile.path)) tr.classList.add("selected-file-row");
        const select = () => {
            selectedFile = row;
            renderTable();
            renderDetails(row);
            if (activeMoveActionId !== null || moveRequestPending) {
                return;
            }                
            if (isDemoModeEnabled()) {
                setText("file-move-status", "Demo sample selected. Use Simulate file move to start the local-only demonstration.");
                setText("file-move-status-windows", "Move actions are disabled while viewing mock preview data.");
            } else if (fileMoveCapability === true) {
                setText("file-move-status", "Selected live file. Enter a destination branch mount before starting a move.");
                setText("file-move-status-windows", "Enter the full destination file path, including its filename.");
            } else if (fileMoveCapability === false) {
                setText("file-move-status", "The backend reports file movement unavailable. You can try the implemented route after confirming the move; its result may be incomplete.");
                setText("file-move-status-windows", "The backend reports file movement unavailable. You can try the implemented route after confirming the move; its result may be incomplete.");
            } else {
                setText("file-move-status", "Move availability is unknown; move requests remain disabled until the backend reports support.");
                setText("file-move-status-windows", "Move availability is unknown; move requests remain disabled until the backend reports support.");
            }
        };
        tr.addEventListener("click", select);
        tr.addEventListener("keydown", event => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                select();
            }
        });
        body.appendChild(tr);
    }

    if (!rows.length) {
        const tr = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 10;
        cell.textContent = pageRows === null
            ? lastLoadError ? "File activity could not be loaded. Use refresh to retry." : "Loading file activity..."
            : pageRows.length ? "No files match the current search and activity filter." : "No file activity records were returned for this measurement window.";
        tr.appendChild(cell);
        body.appendChild(tr);
    }

    let tableStatus;
    if (pageRows === null) {
        tableStatus = lastLoadError ? "File activity is unavailable." : "Loading the latest file activity...";
    } else if (!pageRows.length) {
        tableStatus = "No file activity records were returned for this measurement window.";
    } else {
        tableStatus = rows.length > MAX_RENDERED_ROWS
            ? `Showing the first ${MAX_RENDERED_ROWS} of ${rows.length} matching records (${pageRows.length} total).`
            : `${rows.length} of ${pageRows.length} file record(s) shown.`;
    }
    setText("file-table-status", tableStatus);
}

function describeEmptyResponse() {
    if (reportedCapability === false) {
        return "The API returned no file activity records, and the backend reports file-access metrics unavailable on this platform.";
    }
    if (reportedCapability === true) {
        return "The API returned no file activity records. The backend reports file-access capability, but this response does not establish that measured activity was zero.";
    }
    return "The API returned no file activity records for the latest measurement window.";
}

function renderSubscriptions(records) {
    if (!Array.isArray(records)) {
        throw new Error("Expected file subscription API data to be an array.");
    }

    const body = document.getElementById("file-subscriptions-body");
    body.replaceChildren();

    if (records.length === 0) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 4;
        cell.textContent = "The backend returned no active file or folder subscriptions.";
        row.appendChild(cell);
        body.appendChild(row);
        return;
    }

    for (const record of records) {
        if (!record || typeof record !== "object" || Array.isArray(record)) {
            throw new Error("The subscription response contains an invalid record.");
        }

        const row = document.createElement("tr");
        const path = typeof record.path === "string" ? record.path : null;
        for (const value of [path ?? "Path unavailable", record.target_type ?? "Unavailable", record.status ?? "Unavailable"]) {
            const cell = document.createElement("td");
            cell.textContent = String(value);
            row.appendChild(cell);
        }

        const actionCell = document.createElement("td");
        const removeButton = document.createElement("button");
        removeButton.type = "button";
        removeButton.textContent = "Stop tracking";
        removeButton.dataset.hasPath = String(Boolean(path));
        removeButton.disabled = !path || subscriptionsMutationPending;
        removeButton.addEventListener("click", () => {
            if (path) void removeSubscription(path);
        });
        actionCell.appendChild(removeButton);
        row.appendChild(actionCell);
        body.appendChild(row);
    }
}

function updateSubscriptionControls() {
    const disabled = subscriptionsMutationPending;
    const pathInput = document.getElementById("file-subscription-path");
    const addButton = document.getElementById("file-subscription-add");
    if (pathInput) pathInput.disabled = disabled;
    if (addButton) addButton.disabled = disabled;
    document.querySelectorAll("#file-subscriptions-body button").forEach(button => {
        button.disabled = disabled || button.dataset.hasPath !== "true";
    });
}

async function refreshSubscriptions() {
    const status = document.getElementById("file-subscriptions-status");
    status.textContent = isDemoModeEnabled() ? "Loading local demo subscriptions..." : "Loading subscriptions from the backend...";
    try {
        const records = await getFileSubscriptions();
        renderSubscriptions(records);
        status.textContent = isDemoModeEnabled()
            ? `${records.length} local demo subscription(s). Nothing was sent to the backend.`
            : `${records.length} active subscription(s) returned by the backend.`;
        updateSubscriptionControls();
        return true;
    } catch (error) {
        const body = document.getElementById("file-subscriptions-body");
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 4;
        cell.textContent = "Subscriptions could not be loaded.";
        row.appendChild(cell);
        body.replaceChildren(row);
        status.textContent = `Could not load file subscriptions: ${error.message}`;
        return false;
    }
}

async function addSubscription() {
    if (subscriptionsMutationPending) return;
    const input = document.getElementById("file-subscription-path");
    const path = input.value.trim();
    const status = document.getElementById("file-subscriptions-status");
    if (!path) {
        status.textContent = "Enter a file or folder path first.";
        input.focus();
        return;
    }
    if (!isAbsolutePath(path)) {
        status.textContent = "Enter an absolute file or folder path.";
        input.focus();
        return;
    }

    subscriptionsMutationPending = true;
    updateSubscriptionControls();
    status.textContent = isDemoModeEnabled() ? "Saving a local demo subscription..." : "Sending the tracking request to the backend...";
    try {
        const trackedPath = await createFileSubscription(path);
        if (typeof trackedPath !== "string") {
            throw new Error("The backend did not return the subscribed path.");
        }
        input.value = "";
        await refreshSubscriptions();
    } catch (error) {
        await refreshSubscriptions();
        status.textContent = `Tracking request failed: ${error.message}. Backend tracking state may have changed; refresh the list before retrying.`;
    } finally {
        subscriptionsMutationPending = false;
        updateSubscriptionControls();
    }
}

async function removeSubscription(path) {
    if (subscriptionsMutationPending) return;
    const status = document.getElementById("file-subscriptions-status");
    subscriptionsMutationPending = true;
    updateSubscriptionControls();
    status.textContent = isDemoModeEnabled() ? "Removing the local demo subscription..." : "Sending the stop-tracking request to the backend...";
    try {
        const removedPath = await deleteFileSubscription(path);
        if (typeof removedPath !== "string") {
            throw new Error("The backend did not return the unsubscribed path.");
        }
        await refreshSubscriptions();
    } catch (error) {
        await refreshSubscriptions();
        status.textContent = `Stop-tracking request failed: ${error.message}. Refresh the list to check the current backend state.`;
    } finally {
        subscriptionsMutationPending = false;
        updateSubscriptionControls();
    }
}

async function pollMoveStatus(actionId) {
    if (!pageIsActive || activeMoveActionId !== actionId || moveStatusPollingActionId === actionId) return;
    const isDemoAction = actionId.startsWith("demo-move-");
    moveStatusPollingActionId = actionId;
    try {
        const action = await getFileActionStatus(actionId);
        if (!action || typeof action !== "object" || typeof action.is_running !== "boolean") {
            throw new Error("The action status response is missing is_running.");
        }

        const progress = getDisplayMoveProgress(action.progress, { isRunning: true });
        if (action.is_running) {
            renderMoveProgress(progress, true);
            const cancelWasNotConfirmed = moveCancelState === "checking-rejected";
            const cancelFailed = moveCancelState === "error";
            if (cancelWasNotConfirmed) moveCancelState = null;
            const cancelText = moveCancelState === "accepted"
                ? isDemoAction
                    ? " Demo cancellation was requested; waiting for the local simulation to stop."
                    : " Cancellation was accepted; waiting for the backend to finish stopping the move."
                : cancelFailed
                    ? " The cancellation request failed; the move is still active. You can retry cancellation."
                    : cancelWasNotConfirmed
                        ? isDemoAction
                            ? " Local cancellation was not confirmed; the simulation is still running."
                            : " The backend did not confirm cancellation; the move is still active."
                        : "";
            setText("file-move-status", `Move ${actionId} is running.${cancelText}`);
            setText("file-move-status-windows", `Move ${actionId} is running.${cancelText}`);
            updateMoveControl();
            if (pageIsActive) movePollTimer = window.setTimeout(() => pollMoveStatus(actionId), 1000);
            return;
        }

        activeMoveActionId = null;
        moveCancelState = null;
        const result = typeof action.result === "string" ? action.result : null;
        const completedSuccessfully = Boolean(result && !/^[A-Z][A-Z0-9_]+$/.test(result));
        renderMoveProgress(completedSuccessfully ? 100 : progress, false, completedSuccessfully, isDemoAction);
        if (!result) {            
            setText("file-move-status", isDemoAction
                ? "The demo action stopped without a result. No file was moved. Reset the simulation before retrying."
                : `Move ${actionId} stopped without a result. The backend did not identify it as completed or cancelled; inspect both paths before retrying.`);
            setText("file-move-status-windows", isDemoAction
                ? "The demo action stopped without a result. No file was moved. Reset the simulation before retrying."
                : `Move ${actionId} stopped without a result. The backend did not identify it as completed or cancelled; inspect both paths before retrying.`);
        } else if (result === "MOVE_CANCELLED") {
            setText("file-move-status", isDemoAction
                ? "Demo movement cancelled. Progress stopped locally; no file was moved."
                : `The backend reported move ${actionId} as cancelled. It does not report whether partial destination cleanup succeeded; inspect the source and destination before retrying.`);
            setText("file-move-status-windows", isDemoAction
                ? "Demo movement cancelled. Progress stopped locally; no file was moved."
                : `The backend reported move ${actionId} as cancelled. It does not report whether partial destination cleanup succeeded; inspect the source and destination before retrying.`);
        } else if (result === "MOVE_CLEANUP_FAILED") {
            setText("file-move-status", `Move ${actionId} stopped, but the backend could not remove the partial destination file. Inspect both paths before retrying.`);
            setText("file-move-status-windows", `Move ${actionId} stopped, but the backend could not remove the partial destination file. Inspect both paths before retrying.`);
        } else if (/^[A-Z][A-Z0-9_]+$/.test(result)) {
            setText("file-move-status", isDemoAction && result === "DEMO_MOVE_FAILED"
                ? "Demo movement failed as selected. No file was moved. Reset the simulation to try again."
                : `Move ${actionId} ended with backend error ${result}.`);
            setText("file-move-status-windows", isDemoAction && result === "DEMO_MOVE_FAILED"
                ? "Demo movement failed as selected. No file was moved. Reset the simulation to try again."
                : `Move ${actionId} ended with backend error ${result}.`);
        } else {
            setText("file-move-status", isDemoAction
                ? "Demo movement completed. This was simulated locally; no file was moved."
                : `Move ${actionId} completed. Backend result: ${result}.`);
            setText("file-move-status-windows", isDemoAction
                ? "Demo movement completed. This was simulated locally; no file was moved."
                : `Move ${actionId} completed. Backend result: ${result}.`);
            void refreshFileActivity();
        }
        updateMoveControl();
    } catch (error) {
        if (activeMoveActionId !== actionId) return;
        setText("file-move-status", `Could not check move ${actionId}: ${error.message}. Retrying shortly.`);
        setText("file-move-status-windows", `Could not check move ${actionId}: ${error.message}. Retrying shortly.`);
        if (pageIsActive) movePollTimer = window.setTimeout(() => pollMoveStatus(actionId), 4000);
    } finally {
        if (moveStatusPollingActionId === actionId) moveStatusPollingActionId = null;
    }
}

async function cancelActiveFileMove() {
    const actionId = activeMoveActionId;
    if (!actionId ||
        ["requesting", "accepted", "checking", "checking-rejected"].includes(moveCancelState)) return;

    moveCancelState = "requesting";
    const isDemoAction = actionId.startsWith("demo-move-");
    setText("file-move-status", isDemoAction ? "Requesting local demo cancellation..." : `Sending a cancellation request for move ${actionId}...`);
    setText("file-move-status-windows", isDemoAction ? "Requesting local demo cancellation..." : `Sending a cancellation request for move ${actionId}...`);
    updateMoveControl();
    try {
        const accepted = await cancelFileAction(actionId);
        if (typeof accepted !== "boolean") {
            throw new Error("The backend did not confirm whether cancellation was accepted.");
        }
        moveCancelState = accepted ? "accepted" : "checking-rejected";
        setText("file-move-status", accepted
            ? isDemoAction
                ? "Demo cancellation requested. Waiting for the local simulation to confirm it..."
                : `The cancellation request was accepted for move ${actionId}. Checking the final action status; acceptance alone does not confirm cancellation.`
            : isDemoAction
                ? "The local simulation did not accept cancellation; checking whether it already finished..."
                : `The backend did not accept cancellation for move ${actionId}. Checking whether it already finished...`);
        setText("file-move-status-windows", accepted
            ? isDemoAction
                ? "Demo cancellation requested. Waiting for the local simulation to confirm it..."
                : `The cancellation request was accepted for move ${actionId}. Checking the final action status; acceptance alone does not confirm cancellation.`
            : isDemoAction
                ? "The local simulation did not accept cancellation; checking whether it already finished..."
                : `The backend did not accept cancellation for move ${actionId}. Checking whether it already finished...`);
    } catch (error) {
        moveCancelState = "error";
        setText("file-move-status", `Cancellation request failed: ${error.message}. Checking move ${actionId}; it may still be running.`);
        setText("file-move-status-windows", `Cancellation request failed: ${error.message}. Checking move ${actionId}; it may still be running.`);
    } finally {
        updateMoveControl();
        if (activeMoveActionId === actionId) void pollMoveStatus(actionId);
    }
}

async function startFileMove() {
    if (fileMoveCapability === null || !selectedFile?.path || activeMoveActionId !== null || moveRequestPending) return;

    const destination = document.getElementById("file-move-destination").value.trim();
    if (!destination) {
        setText("file-move-status", "Enter a destination branch mount path first.");
        document.getElementById("file-move-destination").focus();
        return;
    }
    if (!isAbsolutePath(selectedFile.path) || !isAbsolutePath(destination)) {
        setText("file-move-status", "The selected file and destination branch must use absolute paths.");
        return;
    }

    const capabilityWarning = fileMoveCapability === false
        ? " The backend reports file movement unavailable; the request may fail or start without returning a trackable action ID. Verify the file location before any retry."
        : "";
    const demoMode = isDemoModeEnabled();
    if (!demoMode && !window.confirm(
        `Move ${selectedFile.path} to ${destination}? This starts a live file move in the MergerFS pool. The destination branch must already contain the matching parent directory.${capabilityWarning}`
    )) return;

    moveRequestPending = true;
    setText("file-move-status", demoMode ? "Starting the local demo simulation..." : "Sending the move request to the backend...");
    updateMoveControl();
    try {
        const actionId = await executeFileMove(selectedFile.path, destination);
        if (typeof actionId !== "string" || !actionId) {
            throw new Error("The backend did not return a move action ID.");
        }
        activeMoveActionId = actionId;
        activeMoveSourcePath = selectedFile.path;
        activeMoveDestination = destination;
        moveCancelState = null;
        renderMoveProgress(null, true);
        setText("file-move-status", demoMode
            ? `Demo movement started with action ID ${actionId}. No file is being moved.`
            : `Move started with action ID ${actionId}. Checking progress...`);
        updateMoveControl();
        void pollMoveStatus(actionId);
    } catch (error) {
        setText("file-move-status", `Move request failed: ${error.message}. No action ID was returned, so verify the file location before retrying.`);
    } finally {
        moveRequestPending = false;
        updateMoveControl();
    }
}

async function startFileMoveWindows() {
    if (fileMoveCapability === null || !selectedFile?.path || activeMoveActionId !== null || moveRequestPending) return;

    const destination = document.getElementById("file-move-destination-windows").value.trim();
    if (!destination) {
        setText("file-move-status-windows", "Enter a destination path first.");
        document.getElementById("file-move-destination-windows").focus();
        return;
    }
    if (!isAbsolutePath(selectedFile.path) || !isAbsolutePath(destination)) {
        setText("file-move-status-windows", "Use absolute file paths, including the destination filename.");
        return;
    }

    const capabilityWarning = fileMoveCapability === false
        ? " The backend reports file movement unavailable; the request may fail or start without returning a trackable action ID. Verify the file location before any retry."
        : "";
    const demoMode = isDemoModeEnabled();
    if (!demoMode && !window.confirm(
        `Move ${selectedFile.path} to ${destination}? This is the destination filename. Its parent directory must already exist.${capabilityWarning}`
    )) return;

    moveRequestPending = true;
    setText("file-move-status-windows", demoMode ? "Starting the local demo simulation..." : "Sending the move request to the backend...");
    updateMoveControl();
    try {
        const actionId = await executeFileMove(selectedFile.path, destination);
        if (typeof actionId !== "string" || !actionId) {
            throw new Error("The backend did not return a move action ID.");
        }
        activeMoveActionId = actionId;
        activeMoveSourcePath = selectedFile.path;
        activeMoveDestination = destination;
        moveCancelState = null;
        renderMoveProgress(null, true);
        setText("file-move-status-windows", demoMode
            ? `Demo movement started with action ID ${actionId}. No file is being moved.`
            : `Move started with action ID ${actionId}. Checking progress...`);
        updateMoveControl();
        void pollMoveStatus(actionId);
    } catch (error) {
        setText("file-move-status-windows", `Move request failed: ${error.message}. No action ID was returned, so verify the file location before retrying.`);
    } finally {
        moveRequestPending = false;
        updateMoveControl();
    }
}

function renderSourceStatus() {
    const mock = isDemoModeEnabled();
    const sourceStatus = document.getElementById("file-source-status");
    const dataTag = document.getElementById("file-data-tag");
    if (sourceStatus) {
        sourceStatus.textContent = mock
            ? "DEMO MODE · simulated sample data and local-only actions"
            : "LIVE API - showing backend responses only";
        sourceStatus.dataset.mode = mock ? "demo" : "live";
    }
    if (dataTag) dataTag.textContent = mock ? "Demo simulation" : "Live API data";
    const controls = document.getElementById("file-demo-controls");
    const scenario = document.getElementById("file-demo-scenario");
    if (controls) {
        controls.hidden = !mock;
        controls.open = mock;
    }
    if (scenario) scenario.value = getDemoMoveScenario();
    updateSubscriptionControls();
    updateMoveControl();
    renderFileActivityHistory(currentFileHistory().getObservations(), isMockDataEnabled() ? "mock" : "live");
}

function currentFileHistory() {
    return isMockDataEnabled() ? mockFileHistory : liveFileHistory;
}

async function refreshFileActivity() {
    if (isLoading) {
        refreshPending = true;
        return;
    }
    isLoading = true;
    window.clearTimeout(refreshTimer);
    refreshPending = false;
    const requestGeneration = modeGeneration;
    const requestIsMock = isMockDataEnabled();
    const refreshButton = document.getElementById("file-refresh-button");
    refreshButton.disabled = true;
    setText("file-io-status", "Requesting the latest file activity...");
    setText("file-updated-status", "Request in progress...");
    if (pageRows === null) {
        setText("file-table-status", "Loading the latest file activity...");
        renderTable();
    }

    try {
        const records = await getLatestFileActivity();
        if (requestGeneration !== modeGeneration) return;
        pageRows = normalizeFileActivity(records);
        if (requestIsMock && !selectedFile) {
            selectedFile = pageRows.find(row => row.fileId === "demo-large-video") ?? null;
            if (selectedFile) {
                document.getElementById("file-move-destination").value = "D:/Transferred";
                document.getElementById("file-move-destination-windows").value = "D:/Transferred/large_video.mp4";
            }
        }
        currentFileHistory().record(pageRows);
        const observations = currentFileHistory().getObservations();
        renderFileActivityHistory(observations, requestIsMock ? "mock" : "live");
        lastLoadError = null;
        if (selectedFile) {
            const selectedKey = selectedFile.fileId || selectedFile.path;
            selectedFile = pageRows.find(row => (row.fileId || row.path) === selectedKey) ?? null;
        }
        renderSummary(pageRows, observations);
        renderTable();
        renderDetails(selectedFile);

        const checkedAt = new Date().toLocaleTimeString();
        setText("file-updated-status", `Last checked ${checkedAt}.`);
        setText("file-io-status", requestIsMock
            ? `DEMO MODE: ${pageRows.length.toLocaleString("en-CA")} simulated file record(s). No live activity or file operation is occurring.`
            : pageRows.length
            ? `${pageRows.length.toLocaleString("en-CA")} file activity record(s) returned by the live API.`
            : describeEmptyResponse());
    } catch (error) {
        if (requestGeneration !== modeGeneration) return;
        renderFileActivityHistory(currentFileHistory().getObservations(), requestIsMock ? "mock" : "live");
        lastLoadError = error?.message || "Request failed.";
        if (pageRows === null) {
            renderSummary(null);
            renderTable();
            renderDetails(null);
        }
        setText("file-io-status", `Could not load file activity: ${lastLoadError}`);
        setText("file-updated-status", pageRows === null ? "No successful response yet." : "Refresh failed; showing the last successful response.");
    } finally {
        isLoading = false;
        refreshButton.disabled = false;
        if (pageIsActive && refreshPending) {
            refreshPending = false;
            void refreshFileActivity();
        } else if (pageIsActive) {
            refreshTimer = window.setTimeout(refreshFileActivity, POLL_INTERVAL_MS);
        }
    }
}

async function loadCapabilities() {
    const generation = modeGeneration;
    try {
        const capabilities = await getCapabilities();
        if (generation === modeGeneration && !isMockDataEnabled()) {
            const fileAccessValue = capabilities && Object.hasOwn(capabilities, "file_access_metrics")
                ? capabilities.file_access_metrics
                : null;
            const fileMoveValue = capabilities && Object.hasOwn(capabilities, "file_move")
                ? capabilities.file_move
                : null;
            reportedCapability = typeof fileAccessValue === "boolean" ? fileAccessValue : null;
            fileMoveCapability = typeof fileMoveValue === "boolean" ? fileMoveValue : null;
            setText("file-move-status", fileMoveCapability === true
                ? "The backend reports file movement support. Starting a move changes the live storage system. A cancellation request is available while a move is running; its result is confirmed by action-status polling."
                : fileMoveCapability === false
                ? "The backend reports file movement unavailable. The implemented move route can still be tried after confirmation; its result may be incomplete."
                : "The backend did not report file movement support; move requests remain disabled.");
            setText("file-move-status-windows", fileMoveCapability === true
                ? "The backend reports file movement support. Starting a move changes the live storage system."
                : fileMoveCapability === false
                ? "The backend reports file movement unavailable. The implemented move route can still be tried after confirmation; its result may be incomplete."
                : "The backend did not report file movement support; move requests remain disabled.");
            updateMoveControl();
        }
    } catch (error) {
        if (generation === modeGeneration) {
            reportedCapability = null;
            fileMoveCapability = null;
            setText("file-move-status", `Could not determine move availability: ${error.message}. Move requests remain disabled.`);
            setText("file-move-status-windows", `Could not determine move availability: ${error.message}. Move requests remain disabled.`);
            updateMoveControl();
        }
    }
}

async function changeDataSource() {
    const demoMode = isDemoModeEnabled();
    modeGeneration += 1;
    const selectedGeneration = modeGeneration;
    reportedCapability = null;
    fileMoveCapability = demoMode ? true : null;
    lastLoadError = null;
    pageRows = null;
    selectedFile = null;
    window.clearTimeout(refreshTimer);
    renderSourceStatus();
    renderSummary(null);
    renderTable();
    renderDetails(null);
    setText("file-io-status", demoMode
        ? "Loading simulated activity; no live activity is being measured."
        : "Loading file activity from the live backend API.");
    setText("file-move-status", demoMode
        ? "Demo Mode is active. File movement is simulated locally; no real file is moved."
        : "Loading move availability from the backend...");
    setText("file-move-status-windows", demoMode
        ? "Move actions are disabled while viewing mock preview data."
        : "Loading move availability from the backend...");

    if (!demoMode) await loadCapabilities();
    if (selectedGeneration !== modeGeneration) return;
    await refreshSubscriptions();
    await refreshFileActivity();
}

function syncDemoMove() {
    if (!isDemoModeEnabled()) return;
    const action = getDemoAction();
    if (!action) {
        if (activeMoveActionId?.startsWith("demo-move-")) {
            activeMoveActionId = null;
            moveCancelState = null;
            window.clearTimeout(movePollTimer);
            setText("file-move-status", "Demo simulation reset. Select the sample file to start again.");
            setText("file-move-status-windows", "Demo simulation reset. Select the sample file to start again.");
        }
        document.getElementById("file-move-progress").hidden = true;
        document.getElementById("file-move-progress-windows").hidden = true;
        renderMoveProgress(null, false);
        updateMoveControl();
        return;
    }
    activeMoveSourcePath = action.sourcePath;
    activeMoveDestination = action.destinationPath;
    activeMoveActionId = action.actionId;
    document.getElementById("file-move-destination").value = action.destinationPath;
    document.getElementById("file-move-destination-windows").value = action.destinationPath;
    renderMoveProgress(action.progress, action.status === "running" || action.status === "cancelling");
    updateMoveControl();
    void pollMoveStatus(action.actionId);
}

function resetFileMoveSimulation() {
    resetDemoMove();
    if (activeMoveActionId?.startsWith("demo-move-")) {
        activeMoveActionId = null;
        moveCancelState = null;
        window.clearTimeout(movePollTimer);
    }
    activeMoveSourcePath = null;
    activeMoveDestination = null;
    if (isDemoModeEnabled()) {
        selectedFile = null;
        renderDetails(null);
    }
    document.getElementById("file-move-progress").hidden = true;
    document.getElementById("file-move-progress-windows").hidden = true;
    renderMoveProgress(null, false);
    setText("file-move-status", "Demo simulation reset. Ready to simulate the sample file again.");
    setText("file-move-status-windows", "Demo simulation reset. Ready to simulate the sample file again.");
    updateMoveControl();
    if (isDemoModeEnabled()) void refreshFileActivity();
}

async function initialize() {
    const search = document.getElementById("file-search");
    const activityFilter = document.getElementById("file-activity-filter");
    const sort = document.getElementById("file-sort");
    document.getElementById("file-refresh-button").addEventListener("click", refreshFileActivity);
    document.getElementById("file-subscription-add").addEventListener("click", addSubscription);
    document.getElementById("file-subscriptions-refresh").addEventListener("click", refreshSubscriptions);
    document.getElementById("file-subscription-path").addEventListener("keydown", event => {
        if (event.key === "Enter") {
            event.preventDefault();
            addSubscription();
        }
    });
    document.getElementById("file-move-button").addEventListener("click", startFileMove);
    document.getElementById("file-move-button-windows").addEventListener("click", startFileMoveWindows);
    document.getElementById("file-move-cancel-button").addEventListener("click", cancelActiveFileMove);
    document.getElementById("file-move-cancel-button-windows").addEventListener("click", cancelActiveFileMove);
    document.getElementById("file-demo-scenario")?.addEventListener("change", event => setDemoMoveScenario(event.target.value));
    document.getElementById("file-demo-reset")?.addEventListener("click", resetFileMoveSimulation);
    search.addEventListener("input", renderTable);
    activityFilter.addEventListener("change", renderTable);
    sort.addEventListener("change", renderTable);
    renderSourceStatus();
    renderSummary(null);
    renderTable();
    void refreshSubscriptions();

    subscribeDemoMode(enabled => {
        if (!enabled && activeMoveActionId?.startsWith("demo-move-")) {
            activeMoveActionId = null;
            moveCancelState = null;
            window.clearTimeout(movePollTimer);
        }
        void detectOperatingSystem();
        void changeDataSource();
    });
    subscribeDemoSimulation(() => {
        if (!isDemoModeEnabled()) return;
        syncDemoMove();
        void refreshFileActivity();
    });

    const initialGeneration = modeGeneration;
    if (isDemoModeEnabled()) {
        fileMoveCapability = true;
        reportedCapability = true;
        setText("file-move-status", "Demo Mode is active. File movement is simulated locally; no real file is moved.");
        setText("file-move-status-windows", "Demo Mode is active. File movement is simulated locally; no real file is moved.");
    } else await loadCapabilities();
    if (initialGeneration === modeGeneration) await refreshFileActivity();
    if (isDemoModeEnabled()) syncDemoMove();
}

async function detectOperatingSystem() {
    try {
        const system = await getOS();
        const os = String(system.os || '').toLowerCase();
        document.body.classList.toggle(
            'windows',
            os.includes('windows')
        );
        document.body.classList.toggle(
            'linux',
            os.includes('linux')
        );
    } catch (error) {
        console.error('Unable to detect operating system:', error);

        document.body.classList.remove('windows', 'linux');
    }
}

initialize();

function handleVisibilityChange() {
    pageIsActive = !document.hidden;
    if (!pageIsActive) {
        window.clearTimeout(refreshTimer);
        window.clearTimeout(movePollTimer);
        return;
    }
    if (activeMoveActionId !== null) void pollMoveStatus(activeMoveActionId);
    if (!isLoading) void refreshFileActivity();
}

function handlePageHide() {
    pageIsActive = false;
    window.clearTimeout(refreshTimer);
    window.clearTimeout(movePollTimer);
}

function handlePageShow() {
    pageIsActive = !document.hidden;
    if (!pageIsActive) return;
    if (isDemoModeEnabled()) syncDemoMove();
    else if (activeMoveActionId !== null) void pollMoveStatus(activeMoveActionId);
    if (!isLoading) void refreshFileActivity();
}

document.addEventListener("visibilitychange", handleVisibilityChange);
document.addEventListener('DOMContentLoaded', detectOperatingSystem);
window.addEventListener("pagehide", handlePageHide);
window.addEventListener("pageshow", handlePageShow);
