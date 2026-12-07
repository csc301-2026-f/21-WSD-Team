import test from "node:test";
import assert from "node:assert/strict";

test("demo APIs serve local recommendations and move lifecycle without contacting backend", async () => {
    const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const originalFetch = globalThis.fetch;
    const values = new Map([["wsd.demoMode", "true"]]);
    Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
            getItem: key => values.get(key) ?? null,
            setItem: (key, value) => values.set(key, String(value)),
            removeItem: key => values.delete(key)
        }
    });
    let fetchCount = 0;
    globalThis.fetch = async () => {
        fetchCount += 1;
        throw new Error("Demo mode must not call fetch.");
    };

    try {
        const api = await import(`../frontend/js/api.js?demo-test=${Date.now()}`);
        assert.deepEqual(await api.getOS(), { os: "linux" });
        const recommendations = await api.getRecommendations("raid0");
        assert.equal(recommendations.length, 1);
        assert.equal(recommendations[0].demoSample, true);
        assert.equal(recommendations[0].action, "move");

        const actionId = await api.executeRecommendedFileMove(recommendations[0].recommendation_id);
        assert.match(actionId, /^demo-move-/);
        const activity = await api.getLatestFileActivity();
        const simulatedFile = activity.find(record => record.file_id === "demo-large-video");
        assert.ok(simulatedFile);
        assert.ok(simulatedFile.read_bytes < simulatedFile.file_size_bytes);
        assert.ok(Date.parse(simulatedFile.window_end_utc) >= Date.parse(simulatedFile.window_start_utc));
        assert.equal((await api.getFileActionStatus(actionId)).is_running, true);
        assert.equal(await api.cancelFileAction(actionId), true);
        assert.equal((await api.getFileActionStatus(actionId)).is_running, true);
        await new Promise(resolve => setTimeout(resolve, 375));
        const cancelled = await api.getFileActionStatus(actionId);
        assert.equal(cancelled.is_running, false);
        assert.equal(cancelled.result, "MOVE_CANCELLED");

        const cacheRecommendations = await api.getRecommendations("ssd_caching");
        assert.equal(cacheRecommendations[0].action, "cache");
        const copyId = await api.executeRecommendedFileCopy(cacheRecommendations[0].recommendation_id);
        assert.match(copyId, /^demo-move-/);
        assert.equal((await api.getFileActionStatus(copyId)).operation, "copy");
        assert.equal(fetchCount, 0);
    } finally {
        globalThis.fetch = originalFetch;
        if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
        else delete globalThis.localStorage;
    }
});
