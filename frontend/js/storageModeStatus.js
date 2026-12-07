// SPDX-FileCopyrightText: 2026 Wise Storage Director contributors
// SPDX-License-Identifier: GPL-3.0-only

/** Describe the backend's reported capability without treating it as mode state. */
export function getStorageModeStatus(mode, capabilities) {
    if (mode === "raid0") {
        const detected = capabilityValue(capabilities, "file_level_pooling");
        if (detected === true) {
            return {
                state: "available",
                label: "MergerFS pool detected",
                detail: "An existing pool was detected. WSD cannot create, mount, configure, or switch it."
            };
        }
        if (detected === false) {
            return {
                state: "unavailable",
                label: "No pool detected",
                detail: "No existing MergerFS pool was reported. WSD cannot activate file-level pooling."
            };
        }
        return {
            state: "unknown",
            label: "Status unavailable",
            detail: "The backend did not report whether an existing MergerFS pool was detected."
        };
    }

    if (mode === "ssd_caching") {
        const cacheExecution = capabilityValue(capabilities, "ssd_caching");
        if (cacheExecution === true) {
            return {
                state: "available",
                label: "Recommendations supported",
                detail: "Algorithm 2 can generate SSD caching recommendations. The backend reports cache capability, but this does not confirm that a cache is active."
            };
        }
        if (cacheExecution === false) {
            return {
                state: "available",
                label: "Recommendations supported",
                detail: "Algorithm 2 can generate SSD caching recommendations. The current backend reports cache routing and execution as unavailable."
            };
        }
        return {
            state: "available",
            label: "Recommendations supported",
            detail: "Algorithm 2 can generate SSD caching recommendations. The backend has not reported cache execution support."
        };
    }

    return {
        state: "unknown",
        label: "Status unavailable",
        detail: "This storage mode is not recognized."
    };
}

function capabilityValue(capabilities, key) {
    return capabilities && Object.hasOwn(capabilities, key) && typeof capabilities[key] === "boolean"
        ? capabilities[key]
        : null;
}
