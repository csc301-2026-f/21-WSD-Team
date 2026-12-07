import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../frontend/js/recommendations.js", import.meta.url), "utf8");

test("Algorithm 2 cache recommendations use confirmation and the shared action status/cancel flow", () => {
    assert.match(source, /recommendation\.mode !== "ssd_caching" \|\| recommendation\.action !== "cache"/);
    assert.match(source, /openCopyConfirmation\(recommendation\)/);
    assert.match(source, /copyController = createController\(executeRecommendedFileCopy, "copy"\)/);
    assert.match(source, /getStatus: getFileActionStatus/);
    assert.match(source, /cancelAction: cancelFileAction/);
    assert.match(source, /data-cancel-copy-recommendation/);
    const progressRenderer = source.slice(
        source.indexOf("function updateActionProgressUI"),
        source.indexOf("function updateRunningMoveAction")
    );
    assert.match(progressRenderer, /getDisplayMoveProgress\(state\.progress/);
    assert.match(progressRenderer, /track\.setAttribute\("aria-valuenow", String\(progress\)\)/);
    assert.match(progressRenderer, /fill\.style\.width = `\$\{progress\}%`/);
    assert.match(progressRenderer, /value\.textContent = `\$\{progressLabel\}%`/);
    assert.match(progressRenderer, /aria-valuetext/);
    assert.match(progressRenderer, /simulated \?/);
});

test("copy UI distinguishes source-preserving cache copies from file moves and reports backend-confirmed completion", () => {
    assert.match(source, /the source file will remain in place/i);
    assert.match(source, /Backend confirmed the copy .*source remains in place/i);
    assert.match(source, /partial-copy cleanup/);
    assert.match(source, /cache_population_execution_not_confirmed/);
});

test("demo cache copy uses the local simulation and never shares the RAID 0 preview button", () => {
    const apiSource = readFileSync(new URL("../frontend/js/api.js", import.meta.url), "utf8");
    const demoSource = readFileSync(new URL("../frontend/js/demoSimulation.js", import.meta.url), "utf8");
    assert.match(apiSource, /if \(isDemoModeEnabled\(\)\) return startDemoCopy/);
    assert.match(demoSource, /operation: "copy"/);
    assert.match(source, /Demo cache copy .*No real file is being copied/);
});
