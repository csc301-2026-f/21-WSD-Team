import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDashboardRecommendationPreview } from "../frontend/js/dashboardRecommendations.js";

class FakeElement {
    constructor(tag = "div") {
        this.tagName = tag.toUpperCase();
        this.children = [];
        this.dataset = {};
        this.attributes = new Map();
        this.listeners = new Map();
        this.textContent = "";
        this.disabled = false;
        this.className = "";
    }
    get childElementCount() { return this.children.length; }
    append(...nodes) { this.children.push(...nodes); }
    appendChild(node) { this.children.push(node); return node; }
    replaceChildren(...nodes) { this.children = [...nodes]; }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    removeAttribute(name) { this.attributes.delete(name); if (name === "data-stale") delete this.dataset.stale; }
    addEventListener(name, callback) {
        const callbacks = this.listeners.get(name) ?? [];
        callbacks.push(callback);
        this.listeners.set(name, callbacks);
    }
    dispatch(name, event = {}) { for (const callback of this.listeners.get(name) ?? []) callback(event); }
    get text() { return `${this.textContent} ${this.children.map(child => child.text).join(" ")}`.trim(); }
}

class FakeTarget {
    constructor() { this.listeners = new Map(); }
    addEventListener(name, callback) {
        const callbacks = this.listeners.get(name) ?? [];
        callbacks.push(callback);
        this.listeners.set(name, callbacks);
    }
    removeEventListener(name, callback) {
        this.listeners.set(name, (this.listeners.get(name) ?? []).filter(item => item !== callback));
    }
    dispatch(name, event = {}) { for (const callback of this.listeners.get(name) ?? []) callback(event); }
}

function setup({
    getRecommendations = async () => [],
    mode = "raid0",
    demo = false,
    subscribeDemoMode = () => () => {},
    documentRef = null
} = {}) {
    const container = new FakeElement();
    const statusElement = new FakeElement("p");
    const refreshButton = new FakeElement("button");
    const documentTarget = documentRef ?? new FakeTarget();
    documentTarget.hidden = false;
    documentTarget.createElement ??= tag => new FakeElement(tag);
    const windowRef = new FakeTarget();
    windowRef.setTimeout = callback => { callback(); return 1; };
    windowRef.clearTimeout = () => {};
    const controller = createDashboardRecommendationPreview({
        container,
        statusElement,
        refreshButton,
        getRecommendationsFn: getRecommendations,
        getDemoMode: () => demo,
        subscribeDemoModeFn: subscribeDemoMode,
        getMode: () => mode,
        documentRef: documentTarget,
        windowRef
    });
    return { container, statusElement, refreshButton, controller, windowRef, documentRef: documentTarget,
        setMode(value) { mode = value; }, setDemo(value) { demo = value; } };
}

const recommendation = (id, fields = {}) => ({
    recommendation_id: id,
    mode: "raid0",
    action: "move",
    reason: `Reason ${id}`,
    ...fields
});

test("dashboard preview initializes without a mode selector and loads the saved mode read-only", async () => {
    const requestedModes = [];
    const page = setup({
        mode: "ssd_caching",
        getRecommendations: async mode => {
            requestedModes.push(mode);
            return [recommendation("cache", { mode, action: "cache" })];
        }
    });
    await page.controller.load();

    assert.deepEqual(requestedModes, ["ssd_caching"]);
    assert.match(page.container.text, /Reason cache/);
    assert.match(page.container.text, /Algorithm 2/);
    assert.equal(page.container.children[0].children.some(child => child.tagName === "BUTTON"), false);
    page.controller.dispose();
});

test("demo recommendations use shared filtering and are clearly identified", async () => {
    const page = setup({
        demo: true,
        getRecommendations: async () => [
            recommendation("demo-cache", { action: "none", mode: "ssd_caching", demoSample: true }),
            recommendation("demo-preview", { action: "none", mode: "ssd_caching", demoPreview: true })
        ]
    });
    await page.controller.load();
    assert.match(page.container.text, /Demo sample/);
    assert.match(page.statusElement.textContent, /simulated recommendation/);
    assert.equal(page.container.children.length, 2);
    page.controller.dispose();
});

test("dashboard filters placeholders, displays at most three, and shows priority only when supplied", async () => {
    const page = setup({ getRecommendations: async () => [
        recommendation("one", { priority: "high" }),
        recommendation("placeholder", { action: "none" }),
        recommendation("two"),
        recommendation("three"),
        recommendation("four")
    ] });
    await page.controller.load();
    assert.equal(page.container.children.length, 3);
    assert.match(page.container.text, /Priority: high/);
    assert.doesNotMatch(page.container.text, /placeholder/);
    assert.match(page.statusElement.textContent, /Showing 3 of 4/);
    assert.equal(page.container.children.some(child => child.tagName === "BUTTON"), false);
    page.controller.dispose();
});

test("empty saved results and initial API failures have useful states", async () => {
    const empty = setup({ getRecommendations: async () => [] });
    await empty.controller.load();
    assert.match(empty.container.text, /No recommendations are currently available/);
    assert.match(empty.statusElement.textContent, /No saved recommendations/);
    empty.controller.dispose();

    const failed = setup({ getRecommendations: async () => { throw new Error("offline"); } });
    await failed.controller.load();
    assert.match(failed.statusElement.textContent, /offline/);
    assert.match(failed.container.text, /Unable to load saved recommendations/);
    failed.controller.dispose();
});

test("manual refresh reloads saved data only and labels preserved results as stale on failure", async () => {
    let requests = 0;
    const page = setup({ getRecommendations: async () => {
        requests += 1;
        if (requests > 1) throw new Error("offline");
        return [recommendation("saved")];
    } });
    await page.controller.load();
    page.refreshButton.dispatch("click");
    await page.controller.load();

    assert.equal(requests, 2);
    assert.equal(page.container.dataset.stale, "true");
    assert.match(page.statusElement.textContent, /previous successful load/);
    assert.match(page.container.text, /Reason saved/);
    page.controller.dispose();
});

test("mode preference, Demo Mode changes, and persisted-page return trigger a reload", async () => {
    let demoSubscriber;
    const requestedModes = [];
    const page = setup({
        getRecommendations: async mode => {
            requestedModes.push(mode);
            return [recommendation(`result-${mode}`)];
        },
        subscribeDemoMode: callback => { demoSubscriber = callback; return () => {}; }
    });
    await page.controller.load();
    page.setMode("ssd_caching");
    page.windowRef.dispatch("storage", { key: "wsd.recommendationMode" });
    await page.controller.load();
    assert.deepEqual(requestedModes.slice(0, 2), ["raid0", "ssd_caching"]);

    page.setDemo(true);
    demoSubscriber(true);
    await page.controller.load();
    assert.match(page.statusElement.textContent, /simulated recommendation/);

    page.windowRef.dispatch("pageshow", { persisted: true });
    await page.controller.load();
    assert.ok(requestedModes.length >= 4);
    page.controller.dispose();
});

test("dashboard implementation has no movement or generation API dependencies; dedicated page keeps them", () => {
    const dashboardSource = readFileSync(new URL("../frontend/js/dashboardRecommendations.js", import.meta.url), "utf8");
    const dedicatedSource = readFileSync(new URL("../frontend/js/recommendations.js", import.meta.url), "utf8");
    assert.doesNotMatch(dashboardSource, /refreshRecommendations|executeRecommendedFileMove|cancelFileAction|createRecommendationMoveController/);
    assert.match(dedicatedSource, /refreshRecommendations/);
    assert.match(dedicatedSource, /createRecommendationMoveController/);
    assert.match(dedicatedSource, /cancelFileAction/);
});
