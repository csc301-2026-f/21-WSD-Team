import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
    createRecommendationMoveController,
    formatMoveProgressPercent,
    getDisplayMoveProgress,
    isMoveErrorResult,
    isMoveCancelledResult,
    normalizeMoveProgress,
    resolveRecommendationMove
} from "../frontend/js/recommendationMoveActions.js";

const recommendation = (id, overrides = {}) => ({
    recommendation_id: id,
    mode: "raid0",
    action: "move",
    file_id: "42",
    source_device_id: "disk-a",
    target_device_id: "disk-b",
    ...overrides
});

test("move details resolve the matching source path and recommended destination device", () => {
    const details = resolveRecommendationMove(
        recommendation("rec-1"),
        [
            { fileId: "42", deviceId: "disk-other", path: "/other/file.txt", name: "file.txt" },
            { fileId: "42", deviceId: "disk-a", path: "/pool/file.txt", name: "file.txt" }
        ],
        [{ device_id: "disk-b", display_name: "Fast SSD" }],
        true
    );

    assert.equal(details.available, true);
    assert.equal(details.file.path, "/pool/file.txt");
    assert.equal(details.targetDevice.display_name, "Fast SSD");
});

test("move details are unavailable without capability, source path, or target drive", () => {
    const rec = recommendation("rec-2");
    const file = [{ fileId: "42", deviceId: "disk-a", path: "/pool/file.txt" }];
    const device = [{ device_id: "disk-b" }];

    assert.equal(resolveRecommendationMove(rec, file, device, false).available, false);
    assert.match(resolveRecommendationMove(rec, [], device, true).reason, /source path/i);
    assert.match(resolveRecommendationMove(rec, file, [], true).reason, /destination drive/i);
    assert.equal(resolveRecommendationMove(recommendation("rec-3", { action: "none" }), file, device, true).available, false);
});

test("move controller polls concurrent actions independently and only confirms terminal outcomes", async () => {
    const requests = [];
    const statusCalls = new Map();
    const toasts = [];
    const timers = [];
    let nextTimer = 0;
    const controller = createRecommendationMoveController({
        execute: async recommendationId => {
            requests.push(recommendationId);
            return `action-${recommendationId}`;
        },
        getStatus: async actionId => {
            const calls = (statusCalls.get(actionId) ?? 0) + 1;
            statusCalls.set(actionId, calls);
            if (actionId === "action-rec-a" && calls === 1) {
                return { progress: 40, is_running: true, result: null };
            }
            if (actionId === "action-rec-a") {
                return { progress: 1, is_running: false, result: "/ssd/file.txt" };
            }
            return { progress: 0, is_running: false, result: "FILE_NOT_FOUND" };
        },
        onToast: toast => toasts.push(toast),
        schedule: (callback, delay) => {
            const timer = { id: ++nextTimer, callback, delay };
            timers.push(timer);
            return timer.id;
        },
        cancel: id => {
            const index = timers.findIndex(timer => timer.id === id);
            if (index !== -1) timers.splice(index, 1);
        }
    });
    const settle = async () => { await Promise.resolve(); await Promise.resolve(); };

    await Promise.all([
        controller.start(recommendation("rec-a")),
        controller.start(recommendation("rec-b"))
    ]);
    await settle();

    assert.deepEqual(requests.sort(), ["rec-a", "rec-b"]);
    assert.equal(controller.getState("rec-a").status, "running");
    assert.equal(controller.getState("rec-a").progress, 40);
    assert.equal(controller.getState("rec-b").status, "failed");
    assert.equal(controller.getState("rec-b").retryAllowed, true);
    assert.ok(toasts.some(toast => toast.type === "failed" && toast.recommendation.recommendation_id === "rec-b"));
    assert.equal(toasts.some(toast => toast.type === "completed"), false);
    assert.equal(await controller.start(recommendation("rec-a")), false);

    const timer = timers.find(item => item.delay === 1000);
    timer.callback();
    await settle();
    assert.equal(controller.getState("rec-a").status, "completed");
    assert.equal(controller.getState("rec-a").result, "/ssd/file.txt");
    assert.equal(toasts.filter(toast => toast.type === "completed").length, 1);
    controller.dispose();
});

test("a move request without an action ID stays unconfirmed and cannot be auto-retried", async () => {
    let attempts = 0;
    const notifications = [];
    const controller = createRecommendationMoveController({
        execute: async () => {
            attempts += 1;
            throw new Error("Network timeout");
        },
        getStatus: async () => ({ is_running: true }),
        onToast: notification => notifications.push(notification)
    });
    const rec = recommendation("rec-unknown");

    assert.equal(await controller.start(rec), false);
    assert.equal(controller.getState("rec-unknown").status, "unknown");
    assert.equal(controller.getState("rec-unknown").retryAllowed, false);
    assert.equal(await controller.start(rec), false);
    assert.equal(attempts, 1);
    assert.equal(notifications[0].type, "unknown");
    controller.dispose();
});

test("error results are distinct from completed destination paths", () => {
    assert.equal(isMoveErrorResult("FILE_NOT_FOUND"), true);
    assert.equal(isMoveErrorResult("/mnt/ssd/report.pdf"), false);
});

test("move progress preserves Core percentage points, including values below one percent", () => {
    assert.equal(normalizeMoveProgress(0), 0);
    assert.equal(normalizeMoveProgress(0.5), 0.5);
    assert.equal(normalizeMoveProgress(1), 1);
    assert.equal(normalizeMoveProgress(25), 25);
    assert.equal(normalizeMoveProgress(42.5), 42.5);
    assert.equal(normalizeMoveProgress(100), 100);
    assert.equal(formatMoveProgressPercent(0), "0");
    assert.equal(formatMoveProgressPercent(0.5), "0.5");
    assert.equal(formatMoveProgressPercent(1), "1");
    assert.equal(formatMoveProgressPercent(25), "25");
    assert.equal(formatMoveProgressPercent(100), "100");
    assert.equal(normalizeMoveProgress(null), null);
    assert.equal(normalizeMoveProgress(undefined), null);
    assert.equal(normalizeMoveProgress(Number.NaN), null);
    assert.equal(normalizeMoveProgress(-0.1), null);
    assert.equal(normalizeMoveProgress(100.1), null);
    assert.equal(normalizeMoveProgress("25"), null);
    assert.equal(getDisplayMoveProgress(100, { isRunning: true }), 99.9);
    assert.equal(getDisplayMoveProgress(100), 99.9);
    assert.equal(getDisplayMoveProgress(100, { completedSuccessfully: true }), 100);
    assert.equal(getDisplayMoveProgress(99, { completedSuccessfully: true }), 99);
    assert.equal(getDisplayMoveProgress(undefined, { isRunning: true }), null);
});

test("Recommendations and File I/O Monitoring share percentage formatting without platform conversion", () => {
    const recommendations = readFileSync(new URL("../frontend/js/recommendations.js", import.meta.url), "utf8");
    const fileIo = readFileSync(new URL("../frontend/js/fileIoMonitoring.js", import.meta.url), "utf8");

    for (const source of [recommendations, fileIo]) {
        assert.match(source, /import\s*\{[^}]*formatMoveProgressPercent[^}]*getDisplayMoveProgress[^}]*\}/);
        assert.match(source, /getDisplayMoveProgress\(/);
        assert.match(source, /formatMoveProgressPercent\(/);
    }
});

test("missing and invalid backend progress stay unknown while the action keeps polling", async () => {
    const timers = [];
    const progressValues = [null, 101, 0.7];
    const controller = createRecommendationMoveController({
        execute: async () => "action-progress",
        getStatus: async () => ({
            progress: progressValues.shift(),
            is_running: true,
            result: null
        }),
        schedule: (callback, delay) => {
            timers.push({ callback, delay });
            return timers.length;
        },
        cancel: () => {}
    });
    const settle = async () => { await Promise.resolve(); await Promise.resolve(); };

    await controller.start(recommendation("rec-progress"));
    await settle();
    assert.equal(controller.getState("rec-progress").progress, null);

    timers.shift().callback();
    await settle();
    assert.equal(controller.getState("rec-progress").progress, null);

    timers.shift().callback();
    await settle();
    assert.equal(controller.getState("rec-progress").progress, 0.7);
    controller.dispose();
});

test("cancellation targets the action ID, remains pending until status confirms it, and prevents duplicates", async () => {
    let finishCancel;
    const cancelIds = [];
    const statusCalls = [];
    const controller = createRecommendationMoveController({
        execute: async () => "action-cancel-me",
        getStatus: async actionId => {
            statusCalls.push(actionId);
            return statusCalls.length === 1
                ? { progress: 0.25, is_running: true, result: null }
                : { progress: 0.25, is_running: false, result: "MOVE_CANCELLED" };
        },
        cancelAction: actionId => {
            cancelIds.push(actionId);
            return new Promise(resolve => { finishCancel = resolve; });
        },
        schedule: () => 1,
        cancel: () => {}
    });
    const settle = async () => { await Promise.resolve(); await Promise.resolve(); };

    await controller.start(recommendation("rec-cancel"));
    await settle();
    assert.equal(controller.getState("rec-cancel").status, "running");

    const request = controller.cancel("rec-cancel");
    assert.equal(controller.getState("rec-cancel").cancelInFlight, true);
    assert.equal(await controller.cancel("rec-cancel"), false);
    finishCancel(true);
    assert.equal(await request, true);
    await settle();

    assert.deepEqual(cancelIds, ["action-cancel-me"]);
    assert.deepEqual(statusCalls, ["action-cancel-me", "action-cancel-me"]);
    assert.equal(controller.getState("rec-cancel").status, "cancelled");
    assert.equal(isMoveCancelledResult(controller.getState("rec-cancel").result), true);
    controller.dispose();
});

test("completed moves cannot be cancelled and a rejected request keeps polling", async () => {
    let cancelCalls = 0;
    let statusCalls = 0;
    const timers = [];
    const controller = createRecommendationMoveController({
        execute: async id => `action-${id}`,
        getStatus: async () => {
            statusCalls += 1;
            return statusCalls === 1
                ? { progress: 1, is_running: false, result: "/ssd/file.txt" }
                : { progress: 0.5, is_running: true, result: null };
        },
        cancelAction: async () => { cancelCalls += 1; return false; },
        schedule: callback => { timers.push(callback); return timers.length; },
        cancel: () => {}
    });
    const settle = async () => { await Promise.resolve(); await Promise.resolve(); };

    await controller.start(recommendation("rec-done"));
    await settle();
    assert.equal(controller.getState("rec-done").status, "completed");
    assert.equal(await controller.cancel("rec-done"), false);
    assert.equal(cancelCalls, 0);

    const runningController = createRecommendationMoveController({
        execute: async () => "action-rejected",
        getStatus: async () => ({ progress: 0.5, is_running: true, result: null }),
        cancelAction: async actionId => {
            assert.equal(actionId, "action-rejected");
            return false;
        },
        schedule: callback => { timers.push(callback); return timers.length; },
        cancel: () => {}
    });
    await runningController.start(recommendation("rec-rejected"));
    await settle();
    assert.equal(await runningController.cancel("rec-rejected"), false);
    await settle();
    assert.equal(runningController.getState("rec-rejected").status, "running");
    assert.equal(runningController.getState("rec-rejected").cancelRequestStatus, null);
    assert.ok(timers.length > 0);
    controller.dispose();
    runningController.dispose();
});

test("cancellation API errors keep polling and restore the request control for retry", async () => {
    let cancelCalls = 0;
    let pollCalls = 0;
    const controller = createRecommendationMoveController({
        execute: async () => "action-cancel-error",
        getStatus: async () => {
            pollCalls += 1;
            return { progress: 0.2, is_running: true, result: null };
        },
        cancelAction: async () => {
            cancelCalls += 1;
            throw new Error("network failure");
        },
        schedule: () => 1,
        cancel: () => {}
    });
    const settle = async () => { await Promise.resolve(); await Promise.resolve(); };

    await controller.start(recommendation("rec-cancel-error"));
    await settle();
    const beforeCancelPoll = pollCalls;
    assert.equal(await controller.cancel("rec-cancel-error"), false);
    await settle();
    assert.equal(controller.getState("rec-cancel-error").status, "running");
    assert.equal(controller.getState("rec-cancel-error").cancelRequestStatus, "error");
    assert.equal(controller.getState("rec-cancel-error").cancelInFlight, false);
    assert.ok(pollCalls > beforeCancelPoll);
    assert.equal(await controller.cancel("rec-cancel-error"), false);
    assert.equal(cancelCalls, 2);
    controller.dispose();
});

test("copy controller uses copy-specific action labels and keeps request failures unconfirmed", async () => {
    const controller = createRecommendationMoveController({
        operation: "copy",
        execute: async () => { throw new Error("NOT_FOUND: Endpoint Not Found (HTTP 404)"); },
        getStatus: async () => ({ progress: null, is_running: false, result: null })
    });

    await controller.start({ recommendation_id: "rec-copy-1" });
    const state = controller.getState("rec-copy-1");
    assert.equal(state.status, "unknown");
    assert.match(state.error, /No copy action ID was returned/);
    assert.match(state.error, /NOT_FOUND: Endpoint Not Found/);
    assert.doesNotMatch(state.error, /No move action ID/);
    controller.dispose();
});

test("accepted cancellation keeps polling through status failures until a terminal result arrives", async () => {
    const timers = [];
    let statusCalls = 0;
    const controller = createRecommendationMoveController({
        execute: async () => "action-cancel-retry",
        getStatus: async () => {
            statusCalls += 1;
            if (statusCalls === 2) throw new Error("temporary status outage");
            return statusCalls === 1
                ? { progress: 0.1, is_running: true, result: null }
                : { progress: 0.1, is_running: false, result: "MOVE_CANCELLED" };
        },
        cancelAction: async () => true,
        maxStatusCheckFailures: 1,
        schedule: callback => {
            const timer = { callback, cancelled: false };
            timers.push(timer);
            return timer;
        },
        cancel: timer => { timer.cancelled = true; }
    });
    const settle = async () => { await Promise.resolve(); await Promise.resolve(); };

    await controller.start(recommendation("rec-cancel-retry"));
    await settle();
    assert.equal(await controller.cancel("rec-cancel-retry"), true);
    await settle();
    assert.equal(controller.getState("rec-cancel-retry").status, "running");
    assert.equal(controller.getState("rec-cancel-retry").cancelRequestStatus, "accepted");

    timers.find(timer => !timer.cancelled).callback();
    await settle();
    assert.equal(controller.getState("rec-cancel-retry").status, "cancelled");
    controller.dispose();
});

test("an accepted cancellation with no terminal result stays unconfirmed", async () => {
    let statusChecks = 0;
    const controller = createRecommendationMoveController({
        execute: async () => "action-cancel-unknown",
        getStatus: async () => {
            statusChecks += 1;
            return statusChecks === 1
                ? { progress: 0.2, is_running: true, result: null }
                : { progress: 0.2, is_running: false, result: null };
        },
        cancelAction: async () => true,
        schedule: () => 1,
        cancel: () => {}
    });
    const settle = async () => { await Promise.resolve(); await Promise.resolve(); };

    await controller.start(recommendation("rec-cancel-unknown"));
    await settle();
    await controller.cancel("rec-cancel-unknown");
    await settle();

    assert.equal(controller.getState("rec-cancel-unknown").status, "unknown");
    assert.match(controller.getState("rec-cancel-unknown").error, /no final result to confirm cancellation/i);
    controller.dispose();
});

test("resetting a completed or running demo action clears its card state for another run", async () => {
    const timers = [];
    const controller = createRecommendationMoveController({
        execute: async () => "demo-move-reset-case",
        getStatus: async () => ({ progress: 42, is_running: true, result: null }),
        schedule: callback => {
            const timer = { callback, cancelled: false };
            timers.push(timer);
            return timer;
        },
        cancel: timer => { timer.cancelled = true; }
    });
    await controller.start(recommendation("demo-reset"));
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(controller.getState("demo-reset").status, "running");

    controller.resetDemoActions();
    assert.equal(controller.getState("demo-reset"), null);
    assert.ok(timers.every(timer => timer.cancelled));
    controller.dispose();
});
