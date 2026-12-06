import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cancelFileAction } from "../frontend/js/api.js";

test("cancel API posts the selected action ID and returns only the backend decision", async () => {
    const originalFetch = globalThis.fetch;
    let request;
    let callCount = 0;
    globalThis.fetch = async (url, options) => {
        callCount += 1;
        request = { url, options };
        return {
            ok: true,
            json: async () => ({ status: "success", data: true })
        };
    };

    try {
        assert.equal(await cancelFileAction("action-abc"), true);
        assert.equal(request.url, "/api/v1/actions/cancel");
        assert.equal(request.options.method, "POST");
        assert.equal(request.options.headers["Content-Type"], "application/json");
        assert.deepEqual(JSON.parse(request.options.body), { action_id: "action-abc" });
        assert.equal(callCount, 1);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("cancel API failures remain failures instead of becoming simulated success", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
        ok: false,
        status: 409,
        json: async () => ({
            status: "error",
            error: { code: "CANCELLATION_UNAVAILABLE", message: "Cancellation is unavailable" }
        })
    });

    try {
        await assert.rejects(cancelFileAction("action-xyz"), /CANCELLATION_UNAVAILABLE.*HTTP 409/);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("Recommendations and File I/O Monitoring both use the shared cancellation API", () => {
    const recommendations = readFileSync(new URL("../frontend/js/recommendations.js", import.meta.url), "utf8");
    const fileIo = readFileSync(new URL("../frontend/js/fileIoMonitoring.js", import.meta.url), "utf8");

    assert.match(recommendations, /cancelAction:\s*cancelFileAction/);
    assert.match(recommendations, /data-cancel-move-recommendation/);
    assert.match(fileIo, /await cancelFileAction\(actionId\)/);
    assert.match(fileIo, /file-move-cancel-button.*addEventListener\("click", cancelActiveFileMove\)/s);
    assert.doesNotMatch(recommendations + fileIo, /supportsFileMoveCancellation|method:\s*["']OPTIONS["']/);
    assert.doesNotMatch(recommendations + fileIo, /source was preserved|original file was retained/i);
});
