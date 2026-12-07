import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(
    new URL("../frontend/js/fileIoMonitoring.js", import.meta.url), "utf8"
);
const renderer = source.slice(
    source.indexOf("function renderDetails("),
    source.indexOf("function updateMoveControl(")
);

// A small DOM double retains node identity so cloning is checked too.
class Element {
    children = [];
    textContent = "";
    append(...items) { this.children.push(...items); }
    appendChild(item) { this.children.push(item); }
    replaceChildren() { this.children = []; }
    cloneNode() {
        const clone = new Element();
        clone.textContent = this.textContent;
        if (this.className) clone.className = this.className;
        clone.children = this.children.map(item => item.cloneNode(true));
        return clone;
    }
}

test("selected file details appear in both OS panels and clear on deselection", () => {
    const elements = new Map();
    const element = id => {
        if (!elements.has(id)) elements.set(id, new Element());
        return elements.get(id);
    };
    const context = vm.createContext({
        document: { getElementById: element, createElement: () => new Element() },
        setText: (id, text) => { element(id).textContent = text; },
        updateMoveControl() {},
        formatBytes: String, formatCount: String, formatRate: String,
        formatTime: String, totalBytes: row => row.readBytes + row.writeBytes,
        unavailable: "Unavailable",
    });
    vm.runInContext(renderer, context);
    context.renderDetails({
        path: "D:/data/example.bin", name: "example.bin", fileId: "42",
        deviceId: "disk", readBytes: 2048, writeBytes: 1024,
        readOps: 2, writeOps: 1, source: "windows_etw",
    });
    const linux = element("file-detail-grid");
    const windows = element("file-detail-grid-windows");
    assert.equal(windows.children.length, 17);
    assert.deepEqual(windows, linux);
    assert.notEqual(windows.children[0], linux.children[0]);
    assert.equal(windows.children[0].children[1].textContent, "D:/data/example.bin");
    assert.equal(windows.children[6].children[1].textContent, "2048");
    context.renderDetails(null);
    assert.equal(windows.children.length, 0);
    assert.equal(linux.children.length, 0);
});
