// SPDX-FileCopyrightText: 2026 Wise Storage Director contributors
// SPDX-License-Identifier: GPL-3.0-only

const STORAGE_KEY = "wsd.demoMode";
const subscribers = new Set();
let demoEnabled = readStoredMode();

function readStoredMode(storage = globalThis.localStorage) {
    try {
        return storage?.getItem(STORAGE_KEY) === "true";
    } catch {
        return false;
    }
}

function notify() {
    for (const subscriber of subscribers) subscriber(demoEnabled);
    if (typeof globalThis.dispatchEvent === "function" && typeof globalThis.CustomEvent === "function") {
        globalThis.dispatchEvent(new CustomEvent("wsd-demo-mode-change", { detail: { enabled: demoEnabled } }));
    }
}

if (typeof globalThis.addEventListener === "function") {
    globalThis.addEventListener("storage", event => {
        if (event.key !== STORAGE_KEY) return;
        demoEnabled = event.newValue === "true";
        notify();
    });
}

export function isDemoModeEnabled() {
    return demoEnabled;
}

export function setDemoModeEnabled(enabled, storage = globalThis.localStorage) {
    const next = Boolean(enabled);
    try {
        storage?.setItem(STORAGE_KEY, String(next));
    } catch {
        // The mode remains usable in this page session if browser storage is blocked.
    }
    if (next !== demoEnabled) {
        demoEnabled = next;
        notify();
    }
    return demoEnabled;
}

export function subscribeDemoMode(subscriber) {
    subscribers.add(subscriber);
    return () => subscribers.delete(subscriber);
}

export function mountDemoModeControl() {
    const host = document.querySelector(".page-intro");
    if (!host || host.querySelector("[data-demo-mode-control]")) return;

    const control = document.createElement("div");
    control.className = "demo-mode-control";
    control.dataset.demoModeControl = "true";
    const label = document.createElement("label");
    label.className = "demo-mode-toggle";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = isDemoModeEnabled();
    input.setAttribute("aria-label", "Enable Demo Mode");
    const labelText = document.createElement("span");
    labelText.textContent = "Demo Mode";
    label.append(input, labelText);
    const state = document.createElement("span");
    state.className = "demo-mode-state";
    state.setAttribute("role", "status");
    control.append(label, state);
    host.appendChild(control);

    const render = enabled => {
        input.checked = enabled;
        control.dataset.mode = enabled ? "demo" : "live";
        state.textContent = enabled
            ? "DEMO · simulated data and local actions only"
            : "LIVE · connected backend data";
    };
    input.addEventListener("change", () => setDemoModeEnabled(input.checked));
    render(isDemoModeEnabled());
    subscribeDemoMode(render);
}
