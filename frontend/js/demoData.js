// SPDX-FileCopyrightText: 2026 Wise Storage Director contributors
// SPDX-License-Identifier: GPL-3.0-only

import { mockDevices, getMockFileActivity, getMockMetrics, getMockProcesses } from "./mockData.js";
import { DEMO_FILE_SIZE_BYTES, DEMO_MOVE_DURATION_MS, DEMO_SOURCE_PATH, getDemoAction } from "./demoSimulation.js";

const DEMO_RECOMMENDATION_ID = "demo-recommendation-video";
const demoSubscriptions = "wsd.demoSubscriptions";

export function getDemoOS(){
    return {os: "linux"};
}

export function getDemoDevices() {
    return mockDevices.map(device => {
        if (device.device_id === "disk_123") {
            return { ...device, display_name: "Demo Source HDD (C:)", media_type: "hdd", mount_points: ["C:/"] };
        }
        if (device.device_id === "disk_456") {
            return { ...device, display_name: "Demo Destination SSD (D:)", media_type: "ssd", mount_points: ["D:/"] };
        }
        return { ...device };
    });
}

export function getDemoCapabilities() {
    return {
        device_metrics: true,
        process_metrics: true,
        process_to_device_attribution: true,
        file_access_metrics: true,
        file_level_pooling: true,
        ssd_caching: true,
        file_move: true,
        dry_run_action: false,
        demo: true
    };
}

function recommendation(mode) {
    const now = new Date().toISOString();
    if (mode === "ssd_caching") {
        return {
            recommendation_id: "demo-cache-recommendation",
            mode: "ssd_caching",
            action: "cache",
            file_id: "demo-large-video",
            source_device_id: "disk_123",
            target_device_id: "disk_456",
            reason: "Demo only: simulate copying a frequently accessed file to an SSD cache while retaining the source.",
            created_at_utc: now,
            requires_approval: true,
            estimated_benefit: null,
            constraints: ["Demo copy only; no real file is copied and no cache is activated."],
            demoSample: true
        };
    }
    return {
        recommendation_id: DEMO_RECOMMENDATION_ID,
        mode: "raid0",
        action: "move",
        file_id: "demo-large-video",
        source_device_id: "disk_123",
        target_device_id: "disk_456",
        reason: "Simulated example: move a large, frequently read file to the demo destination drive.",
        created_at_utc: now,
        requires_approval: true,
        estimated_benefit: null,
        constraints: ["Local simulation only; no file is moved."],
        demoSample: true
    };
}

export function getDemoRecommendations(mode = null) {
    const modes = mode ? [mode] : ["raid0", "ssd_caching"];
    return modes.filter(value => value === "raid0" || value === "ssd_caching").map(recommendation);
}

export function getDemoMetrics() {
    return getMockMetrics().map(metric => ({ ...metric, source: "demo:simulated-metrics" }));
}

export function getDemoProcesses() {
    return getMockProcesses().map(process => ({ ...process, source: "demo:simulated-processes" }));
}

export function getDemoFileActivity() {
    const now = new Date();
    const baseline = getMockFileActivity().map((record, index) => ({
        ...record,
        source: "demo:simulated-activity",
        process_name: ["chrome.exe", "explorer.exe", "Code.exe", "demo-copy.exe"][index % 4]
    }));
    const action = getDemoAction();
    if (!action) {
        baseline.push({
            host_id: "host_demo", file_id: "demo-large-video",
            path: DEMO_SOURCE_PATH, device_id: "disk_123",
            read_bytes: 16_384, write_bytes: 0,
            read_ops: 4, write_ops: 0, file_size_bytes: DEMO_FILE_SIZE_BYTES,
            window_start_utc: new Date(Date.now() - 8_000).toISOString(),
            window_end_utc: new Date().toISOString(), timestamp_utc: new Date().toISOString(),
            source: "demo:simulated-activity", process_name: "demo-video-editor.exe"
        });
        return baseline;
    }

    const endMs = Math.max(action.startedAt + 1, now.getTime());
    const startMs = Math.max(action.startedAt, endMs - 8_000);
    const activeUntil = action.status === "cancelled"
        ? action.cancelRequestedAt
        : action.finishedAt ?? endMs;
    const activeMs = Math.max(0, Math.min(endMs, activeUntil) - startMs);
    const bytesPerMs = DEMO_FILE_SIZE_BYTES / DEMO_MOVE_DURATION_MS;
    const bytesInWindow = Math.round(bytesPerMs * activeMs);
    const ops = Math.floor(bytesInWindow / (1024 * 1024));
    if (activeMs > 0) {
        const window = {
            window_start_utc: new Date(startMs).toISOString(),
            window_end_utc: new Date(endMs).toISOString(),
            timestamp_utc: now.toISOString()
        };
        if (action.operation === "copy") {
            baseline.push({
                host_id: "host_demo", file_id: "demo-large-video",
                path: action.sourcePath, device_id: "disk_123",
                read_bytes: bytesInWindow, write_bytes: 0,
                read_ops: ops, write_ops: 0, file_size_bytes: DEMO_FILE_SIZE_BYTES,
                ...window, source: "demo:simulated-cache-copy", process_name: "demo-cache-copy.exe"
            });
            baseline.push({
                host_id: "host_demo", file_id: "demo-large-video-cache-copy",
                path: action.destinationPath, device_id: "disk_456",
                read_bytes: 0, write_bytes: bytesInWindow,
                read_ops: 0, write_ops: ops, file_size_bytes: DEMO_FILE_SIZE_BYTES,
                ...window, source: "demo:simulated-cache-copy", process_name: "demo-cache-copy.exe"
            });
        } else {
            const completed = action.status === "completed";
            baseline.push({
                host_id: "host_demo",
                file_id: "demo-large-video",
                path: completed ? action.destinationPath : action.sourcePath,
                device_id: completed ? "disk_456" : "disk_123",
                read_bytes: bytesInWindow,
                write_bytes: bytesInWindow,
                read_ops: ops,
                write_ops: ops,
                file_size_bytes: DEMO_FILE_SIZE_BYTES,
                ...window,
                source: "demo:simulated-move",
                process_name: "demo-copy.exe"
            });
        }
    }
    return baseline;
}

export function getDemoSubscriptions() {
    try {
        return JSON.parse(globalThis.localStorage?.getItem(demoSubscriptions) ?? "[]");
    } catch {
        return [];
    }
}

export function addDemoSubscription(path) {
    const records = getDemoSubscriptions();
    if (!records.some(record => record.path === path)) {
        records.push({ path, target_type: "file", status: "demo-only" });
        globalThis.localStorage?.setItem(demoSubscriptions, JSON.stringify(records));
    }
    return path;
}

export function removeDemoSubscription(path) {
    const records = getDemoSubscriptions().filter(record => record.path !== path);
    globalThis.localStorage?.setItem(demoSubscriptions, JSON.stringify(records));
    return path;
}
