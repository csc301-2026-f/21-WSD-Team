// SPDX-FileCopyrightText: 2026 Wise Storage Director contributors
// SPDX-License-Identifier: GPL-3.0-only

export function resolveRecommendationMove(recommendation, fileActivity, devices, fileMoveAvailable) {
    if (recommendation?.mode !== "raid0" || recommendation?.action !== "move") {
        return { available: false, reason: "This recommendation does not describe a file move." };
    }
    if (typeof recommendation.recommendation_id !== "string" || !recommendation.recommendation_id) {
        return { available: false, reason: "The recommendation has no action identifier." };
    }
    if (fileMoveAvailable !== true) {
        return {
            available: false,
            reason: fileMoveAvailable === false
                ? "The backend reports file movement is unavailable."
                : "Backend file-move support could not be confirmed."
        };
    }

    const fileId = recommendation.file_id == null ? "" : String(recommendation.file_id);
    const matches = Array.isArray(fileActivity)
        ? fileActivity.filter(file => file.fileId === fileId && file.path)
        : [];
    const file = recommendation.source_device_id == null
        ? null
        : matches.find(item => item.deviceId === String(recommendation.source_device_id)) ?? null;
    if (!file || !isAbsoluteFilePath(file.path)) {
        return { available: false, reason: "A valid absolute source path is not present in current FileActivity data." };
    }

    const targetId = recommendation.target_device_id == null
        ? ""
        : String(recommendation.target_device_id);
    const targetDevice = Array.isArray(devices)
        ? devices.find(device => String(device.device_id) === targetId)
        : null;
    if (!targetDevice) {
        return { available: false, reason: "The recommended destination drive is not present in device data." };
    }

    return { available: true, file, targetDevice };
}

export function isMoveErrorResult(result) {
    return typeof result === "string" && /^[A-Z][A-Z0-9_]+$/.test(result);
}

export function isMoveCancelledResult(result) {
    return result === "MOVE_CANCELLED";
}

/** Core reports progress as percentage points in the inclusive range 0..100. */
export function normalizeMoveProgress(progress) {
    if (typeof progress !== "number" || !Number.isFinite(progress) || progress < 0 || progress > 100) {
        return null;
    }
    return progress;
}

export function formatMoveProgressPercent(progress) {
    const percentage = normalizeMoveProgress(progress);
    return percentage === null ? null : String(Number(percentage.toFixed(1)));
}

/** Do not present a running, failed, or ambiguous action as fully complete. */
export function getDisplayMoveProgress(progress, { isRunning = false, completedSuccessfully = false } = {}) {
    const percentage = normalizeMoveProgress(progress);
    if (percentage === null) return null;
    const maximum = isRunning || !completedSuccessfully ? 99.9 : 100;
    return Math.min(percentage, maximum);
}

function isAbsoluteFilePath(path) {
    return typeof path === "string" && (
        path.startsWith("/") ||
        /^[A-Za-z]:[\\/]/.test(path) ||
        path.startsWith("\\\\")
    );
}

/** Tracks independent recommendation moves and polls each accepted action once at a time. */
export function createRecommendationMoveController({
    execute,
    getStatus,
    cancelAction = null,
    operation = "move",
    onChange = () => {},
    onToast = () => {},
    schedule = (callback, delay) => window.setTimeout(callback, delay),
    cancel = timer => window.clearTimeout(timer),
    pollIntervalMs = 1000,
    retryIntervalMs = 4000,
    maxStatusCheckFailures = 8
}) {
    const operationLabel = operation === "copy" ? "copy" : "move";
    const states = new Map();
    let paused = false;
    let disposed = false;

    function publish(recommendationId) {
        const state = states.get(recommendationId);
        if (state) onChange(recommendationId, { ...state });
    }

    function clearTimer(state) {
        if (state.timer !== null) {
            cancel(state.timer);
            state.timer = null;
        }
    }

    function schedulePoll(recommendationId, delay) {
        const state = states.get(recommendationId);
        if (!state || paused || disposed || state.status !== "running" || state.polling) return;
        clearTimer(state);
        state.timer = schedule(() => {
            state.timer = null;
            void poll(recommendationId, state.actionId);
        }, delay);
    }

    async function poll(recommendationId, actionId) {
        const state = states.get(recommendationId);
        if (!state || paused || disposed || state.actionId !== actionId || state.polling) return;
        state.polling = true;
        try {
            const action = await getStatus(actionId);
            if (!action || typeof action !== "object" || typeof action.is_running !== "boolean") {
                throw new Error("The action status response is missing is_running.");
            }

            state.progress = normalizeMoveProgress(action.progress);
            state.statusError = null;
            state.statusCheckFailures = 0;
            if (action.is_running) {
                if (state.cancelRequestStatus === "checking") {
                    state.cancelRequestStatus = null;
                    onToast({
                        type: "cancel-rejected",
                        recommendation: state.recommendation,
                        message: `The backend reports that this ${operationLabel} is still running.`
                    });
                }
                publish(recommendationId);
                return;
            }

            state.result = typeof action.result === "string" ? action.result : null;
            if (isMoveCancelledResult(state.result)) {
                state.status = "cancelled";
                state.cancelRequestStatus = "confirmed";
                onToast({ type: "cancelled", recommendation: state.recommendation, result: state.result,
                    message: "The backend reported cancellation; inspect the source and destination because cleanup is not reported." });
            } else if (state.result && !isMoveErrorResult(state.result)) {
                state.status = "completed";
                onToast({ type: "completed", recommendation: state.recommendation, result: state.result });
            } else if (!state.result && state.cancelRequestStatus === "accepted") {
                state.status = "unknown";
                state.error = `The ${operationLabel} stopped after the cancellation request, but the backend returned no final result to confirm cancellation.`;
                onToast({ type: "unknown", recommendation: state.recommendation, message: state.error });
            } else {
                state.status = "failed";
                state.error = state.result || "The backend ended the action without a result.";
                state.retryAllowed = Boolean(state.result && isMoveErrorResult(state.result) && state.result !== "MOVE_CLEANUP_FAILED");
                onToast({ type: "failed", recommendation: state.recommendation, message: state.error });
            }
            publish(recommendationId);
        } catch (error) {
            state.statusError = error instanceof Error ? error.message : String(error);
            state.statusCheckFailures += 1;
            const cancellationOutcomePending = ["requesting", "accepted", "checking", "error"]
                .includes(state.cancelRequestStatus);
            if (state.statusCheckFailures >= maxStatusCheckFailures && !cancellationOutcomePending) {
                state.status = "unknown";
                state.error = `Could not confirm the ${operationLabel} status after repeated checks.`;
                onToast({ type: "unknown", recommendation: state.recommendation, message: state.error });
            }
            publish(recommendationId);
        } finally {
            state.polling = false;
            if (state.status === "running") {
                schedulePoll(recommendationId, state.statusError ? retryIntervalMs : pollIntervalMs);
            }
        }
    }

    async function start(recommendation) {
        const recommendationId = recommendation?.recommendation_id;
        if (typeof recommendationId !== "string" || !recommendationId || disposed) return false;

        const previous = states.get(recommendationId);
        if (previous && ["starting", "running", "completed", "unknown"].includes(previous.status)) return false;

        const state = {
            recommendation,
            status: "starting",
            actionId: null,
            progress: null,
            result: null,
            error: null,
            retryAllowed: false,
            cancelInFlight: false,
            cancelRequestStatus: null,
            cancelError: null,
            statusCheckFailures: 0,
            statusError: null,
            polling: false,
            timer: null
        };
        states.set(recommendationId, state);
        publish(recommendationId);

        try {
            const actionId = await execute(recommendationId);
            if (typeof actionId !== "string" || !actionId) {
                throw new Error(`The backend did not return a ${operationLabel} action ID.`);
            }
            state.actionId = actionId;
            state.status = "running";
            onToast({ type: "started", recommendation, actionId });
            publish(recommendationId);
            void poll(recommendationId, actionId);
            return actionId;
        } catch (error) {
            state.status = "unknown";
            const detail = error instanceof Error ? error.message : String(error);
            state.error = `No ${operationLabel} action ID was returned. The operation may have started; verify the source and destination before retrying. ${detail}`;
            onToast({ type: "unknown", recommendation, message: state.error });
            publish(recommendationId);
            return false;
        }
    }

    return {
        getState(recommendationId) {
            const state = states.get(recommendationId);
            return state ? { ...state } : null;
        },
        start,
        adopt(recommendation, actionId) {
            const recommendationId = recommendation?.recommendation_id;
            if (typeof recommendationId !== "string" || !recommendationId ||
                typeof actionId !== "string" || !actionId.startsWith("demo-move-") || disposed) return false;
            const existing = states.get(recommendationId);
            if (existing?.actionId === actionId) return true;
            const state = {
                recommendation, status: "running", actionId, progress: null, result: null,
                error: null, retryAllowed: false, cancelInFlight: false,
                cancelRequestStatus: null, cancelError: null, statusCheckFailures: 0,
                statusError: null, polling: false, timer: null
            };
            states.set(recommendationId, state);
            publish(recommendationId);
            void poll(recommendationId, actionId);
            return true;
        },
        resetDemoActions() {
            for (const [recommendationId, state] of states) {
                if (typeof state.actionId === "string" && state.actionId.startsWith("demo-move-")) {
                    clearTimer(state);
                    states.delete(recommendationId);
                }
            }
        },
        async cancel(recommendationId) {
            const state = states.get(recommendationId);
            if (!cancelAction || !state || state.status !== "running" || !state.actionId ||
                state.cancelInFlight || state.cancelRequestStatus === "accepted" ||
                state.cancelRequestStatus === "checking") return false;

            state.cancelInFlight = true;
            state.cancelRequestStatus = "requesting";
            state.cancelError = null;
            publish(recommendationId);
            try {
                const accepted = await cancelAction(state.actionId);
                if (typeof accepted !== "boolean") {
                    throw new Error("The cancellation response did not confirm whether the request was accepted.");
                }
                state.cancelInFlight = false;
                state.cancelRequestStatus = accepted ? "accepted" : "checking";
                onToast({
                    type: accepted ? "cancel-requested" : "cancel-checking",
                    recommendation: state.recommendation,
                    message: accepted
                        ? "Cancellation was accepted; waiting for the final action status."
                        : `Cancellation was not accepted; checking whether the ${operationLabel} already finished.`
                });
                publish(recommendationId);
                clearTimer(state);
                void poll(recommendationId, state.actionId);
                return accepted;
            } catch (error) {
                state.cancelInFlight = false;
                state.cancelRequestStatus = "error";
                state.cancelError = error instanceof Error ? error.message : String(error);
                onToast({
                    type: "cancel-error",
                    recommendation: state.recommendation,
                    message: state.cancelError
                });
                publish(recommendationId);
                // Keep polling the original action: a failed cancel call says nothing
                // about whether the file operation itself is still running.
                clearTimer(state);
                void poll(recommendationId, state.actionId);
                return false;
            }
        },
        pause() {
            paused = true;
            for (const state of states.values()) clearTimer(state);
        },
        resume() {
            if (disposed) return;
            paused = false;
            for (const [recommendationId, state] of states) {
                if (state.status === "running" && !state.polling) {
                    void poll(recommendationId, state.actionId);
                }
            }
        },
        dispose() {
            disposed = true;
            for (const state of states.values()) clearTimer(state);
        }
    };
}
