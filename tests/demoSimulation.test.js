import test from "node:test";
import assert from "node:assert/strict";
import {
    createDemoSimulation,
    DEMO_MOVE_DURATION_MS,
    DEMO_FILE_SIZE_BYTES
} from "../frontend/js/demoSimulation.js";

function memoryStorage() {
    const values = new Map();
    return {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, String(value)),
        removeItem: key => values.delete(key)
    };
}

test("demo move reports progress from 0 to completion over 24 seconds", () => {
    const storage = memoryStorage();
    let now = 1_000;
    const simulation = createDemoSimulation({ storage, now: () => now });
    const actionId = simulation.startMove();

    assert.match(actionId, /^demo-move-/);
    assert.equal(simulation.getStatus(actionId).progress, 0);
    now += DEMO_MOVE_DURATION_MS / 2;
    assert.equal(simulation.getStatus(actionId).progress, 50);
    now += DEMO_MOVE_DURATION_MS / 2;
    const complete = simulation.getStatus(actionId);
    assert.equal(complete.is_running, false);
    assert.equal(complete.progress, 100);
    assert.equal(complete.result, "D:/Transferred/large_video.mp4");
    assert.equal(simulation.getAction().fileSizeBytes, DEMO_FILE_SIZE_BYTES);
});

test("demo SSD cache copy uses progress simulation and leaves source data untouched", () => {
    const storage = memoryStorage();
    let now = 1_000;
    const simulation = createDemoSimulation({ storage, now: () => now });
    const actionId = simulation.startCopy({ recommendationId: "demo-cache-recommendation" });
    const running = simulation.getAction();

    assert.equal(running.operation, "copy");
    assert.equal(running.sourcePath, "C:/Users/Demo/Documents/large_video.mp4");
    assert.equal(running.destinationPath, "D:/Cache/large_video.mp4");
    assert.equal(simulation.getStatus(actionId).progress, 0);
    now += DEMO_MOVE_DURATION_MS;
    const completed = simulation.getStatus(actionId);
    assert.equal(completed.is_running, false);
    assert.equal(completed.operation, "copy");
    assert.equal(completed.result, "D:/Cache/large_video.mp4");
});

test("small-progress scenario starts at 0.5 percent", () => {
    const simulation = createDemoSimulation({ storage: memoryStorage(), now: () => 5_000 });
    simulation.setScenario("small-progress");
    const actionId = simulation.startMove();
    assert.equal(simulation.getStatus(actionId).progress, 0.5);
});

test("demo cancellation is pending until local status confirms it", () => {
    const storage = memoryStorage();
    let now = 10_000;
    const simulation = createDemoSimulation({ storage, now: () => now });
    const actionId = simulation.startMove();
    now += 2_000;
    assert.equal(simulation.cancel(actionId), true);
    assert.equal(simulation.getStatus(actionId).is_running, true);
    now += 351;
    const cancelled = simulation.getStatus(actionId);
    assert.equal(cancelled.is_running, false);
    assert.equal(cancelled.result, "MOVE_CANCELLED");
});

test("failure scenario ends at partial simulated progress, and reset clears it", () => {
    const storage = memoryStorage();
    let now = 20_000;
    const simulation = createDemoSimulation({ storage, now: () => now });
    simulation.setScenario("failure");
    const actionId = simulation.startMove();
    now += 18_000;
    const failed = simulation.getStatus(actionId);
    assert.equal(failed.is_running, false);
    assert.equal(failed.progress, 72);
    assert.equal(failed.result, "DEMO_MOVE_FAILED");
    simulation.reset();
    assert.equal(simulation.getAction(), null);
});
