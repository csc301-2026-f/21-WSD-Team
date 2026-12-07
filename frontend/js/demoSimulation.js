// SPDX-FileCopyrightText: 2026 Wise Storage Director contributors
// SPDX-License-Identifier: GPL-3.0-only

export const DEMO_ACTION_PREFIX = "demo-move-";
export const DEMO_SOURCE_PATH = "C:/Users/Demo/Documents/large_video.mp4";
export const DEMO_DESTINATION_PATH = "D:/Transferred/large_video.mp4";
export const DEMO_FILE_SIZE_BYTES = 2_576_980_377;
export const DEMO_MOVE_DURATION_MS = 24_000;
const ACTION_KEY = "wsd.demoMovement";
const SCENARIO_KEY = "wsd.demoMovementScenario";
const CANCEL_DELAY_MS = 350;
const SCENARIOS = new Set(["success", "small-progress", "failure"]);
const simulationSubscribers = new Set();

export function createDemoSimulation({
    storage = globalThis.localStorage,
    now = () => Date.now(),
    notify = () => {}
} = {}) {
    let sequence = 0;

    function read(key) {
        try {
            const value = storage?.getItem(key);
            return value == null ? null : JSON.parse(value);
        } catch {
            return null;
        }
    }

    function write(key, value) {
        try {
            if (value == null) storage?.removeItem(key);
            else storage?.setItem(key, JSON.stringify(value));
        } catch {
            // This simulation still works for the current page session.
        }
        notify();
    }

    function scenario() {
        const saved = read(SCENARIO_KEY);
        return SCENARIOS.has(saved) ? saved : "success";
    }

    function setScenario(value) {
        const next = SCENARIOS.has(value) ? value : "success";
        write(SCENARIO_KEY, next);
        return next;
    }

    function progressAt(action, time = now()) {
        if (typeof action.frozenProgress === "number") return action.frozenProgress;
        const elapsed = Math.max(0, time - action.startedAt);
        const initial = action.initialProgress ?? 0;
        if (action.scenario === "failure" && elapsed >= 18_000) return 72;
        if (elapsed >= DEMO_MOVE_DURATION_MS) return 100;
        const progress = initial + (100 - initial) * elapsed / DEMO_MOVE_DURATION_MS;
        return Math.min(99.9, Math.max(initial, progress));
    }

    function getAction(actionId = null) {
        const action = read(ACTION_KEY);
        if (!action || (actionId && action.actionId !== actionId)) return null;
        const time = now();
        if (action.status === "cancelling" && time - action.cancelRequestedAt >= CANCEL_DELAY_MS) {
            action.status = "cancelled";
            action.result = "MOVE_CANCELLED";
            action.finishedAt = time;
            action.progress = action.frozenProgress;
            write(ACTION_KEY, action);
        } else if (action.status === "running" && action.scenario === "failure" && time - action.startedAt >= 18_000) {
            action.status = "failed";
            action.result = "DEMO_MOVE_FAILED";
            action.finishedAt = time;
            action.progress = 72;
            write(ACTION_KEY, action);
        } else if (action.status === "running" && time - action.startedAt >= DEMO_MOVE_DURATION_MS) {
            action.status = "completed";
            action.result = action.destinationPath;
            action.finishedAt = time;
            action.progress = 100;
            write(ACTION_KEY, action);
        }
        if (action.status === "running") action.progress = progressAt(action, time);
        return { ...action };
    }

    function startMove({ sourcePath = DEMO_SOURCE_PATH, destinationMount = "D:/Transferred", recommendationId = "demo-recommendation-video", operation = "move" } = {}) {
        const current = getAction();
        if (current && ["running", "cancelling"].includes(current.status)) {
            throw new Error("A demo movement is already running.");
        }
        const filename = String(sourcePath).split(/[\\/]/).filter(Boolean).at(-1) || "large_video.mp4";
        const destinationPath = String(destinationMount).match(/\.mp4$/i)
            ? String(destinationMount)
            : `${String(destinationMount).replace(/[\\/]+$/, "")}/${filename}`;
        const moveScenario = scenario();
        const action = {
            actionId: `${DEMO_ACTION_PREFIX}${now()}-${++sequence}`,
            recommendationId,
            operation,
            sourcePath: DEMO_SOURCE_PATH,
            destinationPath: DEMO_DESTINATION_PATH,
            fileSizeBytes: DEMO_FILE_SIZE_BYTES,
            startedAt: now(),
            durationMs: DEMO_MOVE_DURATION_MS,
            initialProgress: moveScenario === "small-progress" ? 0.5 : 0,
            scenario: moveScenario,
            status: "running",
            progress: moveScenario === "small-progress" ? 0.5 : 0,
            result: null
        };
        // Keep the standard example paths unless the caller supplied another path.
        if (sourcePath !== DEMO_SOURCE_PATH) action.sourcePath = String(sourcePath);
        if (destinationMount !== "D:/Transferred") action.destinationPath = destinationPath;
        write(ACTION_KEY, action);
        return action.actionId;
    }

    function startCopy({ recommendationId = "demo-cache-recommendation" } = {}) {
        return startMove({
            sourcePath: DEMO_SOURCE_PATH,
            destinationMount: "D:/Cache",
            recommendationId,
            operation: "copy"
        });
    }

    function getStatus(actionId) {
        const action = getAction(actionId);
        if (!action) throw new Error("The requested demo action no longer exists.");
        const running = action.status === "running" || action.status === "cancelling";
        return {
            progress: action.status === "running" ? progressAt(action) : action.progress,
            is_running: running,
            result: action.result,
            operation: action.operation ?? "move",
            demo: true,
            status: action.status
        };
    }

    function cancel(actionId) {
        const action = getAction(actionId);
        if (!action || action.status !== "running") return false;
        const time = now();
        action.status = "cancelling";
        action.cancelRequestedAt = time;
        action.frozenProgress = progressAt(action, time);
        action.progress = action.frozenProgress;
        write(ACTION_KEY, action);
        return true;
    }

    function reset() {
        write(ACTION_KEY, null);
    }

    return { getAction, startMove, startCopy, getStatus, cancel, reset, getScenario: scenario, setScenario };
}

function dispatchSimulationChange() {
    for (const subscriber of simulationSubscribers) subscriber();
    if (typeof globalThis.dispatchEvent === "function" && typeof globalThis.CustomEvent === "function") {
        globalThis.dispatchEvent(new CustomEvent("wsd-demo-simulation-change"));
    }
}

if (typeof globalThis.addEventListener === "function") {
    globalThis.addEventListener("storage", event => {
        if (event.key === ACTION_KEY) dispatchSimulationChange();
    });
}

export const demoSimulation = createDemoSimulation({ notify: dispatchSimulationChange });

export const getDemoAction = () => demoSimulation.getAction();
export const startDemoMove = options => demoSimulation.startMove(options);
export const startDemoCopy = options => demoSimulation.startCopy(options);
export const getDemoActionStatus = actionId => demoSimulation.getStatus(actionId);
export const cancelDemoAction = actionId => demoSimulation.cancel(actionId);
export const resetDemoMove = () => demoSimulation.reset();
export const getDemoMoveScenario = () => demoSimulation.getScenario();
export const setDemoMoveScenario = scenario => demoSimulation.setScenario(scenario);
export const subscribeDemoSimulation = subscriber => {
    simulationSubscribers.add(subscriber);
    return () => simulationSubscribers.delete(subscriber);
};
