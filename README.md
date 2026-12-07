# Wise Storage Director (WSD) — Team 21

Wise Storage Director (WSD) is a cross-platform storage management and optimization application designed to help users make better use of storage devices with different performance characteristics.

## Final Project Demo

- [D5 Final Demo Video](https://youtu.be/74t0RRpioWQ)

Permission: Teaching team only

## Project Overview

Wise Storage Director (WSD) is a storage monitoring and optimization application designed to help users manage systems containing both SSDs and HDDs.

Different storage devices provide different levels of performance, yet users often lack the information needed to decide which files and workloads should benefit from faster storage.

Our project addresses this problem by monitoring disk, process, and file I/O activity, presenting performance information through a web interface, and providing recommendations for storage optimization.

**Partner Information:** WSD is a student-proposed CSC301 project without an external partner organization.

## Project Description

Many computers contain a mix of fast and slow storage devices, such as SSDs and HDDs. Users often have to manually decide where applications and files should be stored without knowing which data would benefit most from faster storage.

WSD monitors storage activity, presents information such as throughput, IOPS, latency, and workload behaviour, and provides recommendations about where data should be placed or cached.

The project aims to improve storage performance while keeping storage-management decisions understandable and controllable by the user.

## Current Features

WSD supports disk, process, and file I/O monitoring on Linux and Windows.

### US-01: Real-Time Process I/O Monitoring

- Identify running processes by name and PID.
- Monitor per-process read and write activity.
- Display updated I/O statistics through the frontend.
- Search processes by name or PID, and select a process to view its historical I/O activity.

### US-02: Historical I/O Statistics

- Collect and store I/O measurements using SQLite.
- Display historical process I/O activity.
- Visualize disk throughput and IOPS over time.

### US-03: RAID0 Mode

- On Linux, use an existing mergerfs pool to manage file placement across HDDs and SSDs.
- Move a file between drives from **File I/O Monitoring** or from a recommendation, with a progress bar and **Request cancellation**. Linux moves files between mergerfs branches; Windows supports manual file movement to a specified destination file path on a managed drive. Recommendation-based movement preserves the source-relative path.

### US-05: Storage Optimization Recommendations

- Monitor file activity and analyze storage capacity. On Linux, users select files or folders to track; Windows collects file activity through ETW.
- **ALGO-01 (RAID0):** Predicts future read activity by selecting among Ridge regression, moving average, and the latest observed read rate. It considers spatial locality and uses Knapsack optimization with state pruning to select files within the available SSD capacity. Greedy selection serves as a fallback when the DP budget is exceeded.
- **ALGO-02 (SSD caching):** Uses logistic regression to estimate whether HDD files will remain useful in an SSD cache, then greedily selects eligible files by read activity per byte within the available capacity. It loads a saved model when available; otherwise it uses a cold-start model fitted to four synthetic examples. Training on recorded history is a separate developer step. CORE supports recommendation generation for both storage modes.
- Display recommended source and target devices, reasons, and constraints.
- On Windows, evaluate real file activity for eligible HDD-to-SSD/NVMe placement recommendations.
- **Copy to SSD Cache (Linux):** an Algorithm 2 recommendation can copy a file to the SSD branch after confirmation. The original stays on the HDD. With the mergerfs `category.search=newest` setting, reads prefer the file copy with the latest modification time, which may be the SSD copy.(see [mergerfs setup](backend/linux/mergerfs_setup.txt)).
- **Demo Mode:** the File I/O, Recommendations, Settings, drives and analytics pages have a **Demo Mode** switch at the top. It uses sample data stored in the browser and simulates moves and copies (success, slow start or failure) without contacting the backend or changing files. Turn it off to return to **LIVE** data.

On **Recommendations**, choose **Generate using** Algorithm 1 (RAID 0 / File-Level Pooling) or Algorithm 2 (SSD Caching) and click **Generate recommendations**. The choice is remembered in the browser. Generating advice leaves files in place; nothing moves until you confirm a move or copy. The **Main Dashboard** shows the three latest saved recommendations.

See the [ALGO-01 Developer Guide](backend/algorithms/docs/policy_1_readme.md) for algorithm details.

## Installation and Usage

Download the release marked **Latest** from [GitHub Releases](https://github.com/csc301-2026-f/21-WSD-Team/releases). It includes the Linux package, the Windows zip and their SHA-256 checksums. Releases named `dev-*` are pre-releases built from every merge to `main` and are not stable.

### Linux package

Follow the [Linux Installation Guide](packaging/linux/README.md), then run `~/.local/bin/wsd` for monitoring or `~/.local/bin/wsd --demo` for sample recommendations. Open http://127.0.0.1:5000/ and press Ctrl+C to stop before switching modes.

### Linux setup from source

On Ubuntu 24.04, run these commands from the repository root. The virtual environment uses the system Python so it can load Ubuntu’s BCC bindings. Live file tracing also requires a kernel with BTF and fentry/fexit support. [Linux installation guide](packaging/linux/README.md)

```bash
sudo apt install python3-venv python3-bpfcc util-linux "linux-headers-$(uname -r)"
/usr/bin/python3 -m venv --system-site-packages .venv
.venv/bin/python -m pip install Flask 'scikit-learn>=1.5,<2'
sudo .venv/bin/python -m backend.main
```

Open [the local dashboard](http://127.0.0.1:5000/). For sample recommendations, stop the server with Ctrl+C and run `.venv/bin/python -m backend.main --demo --data-dir /tmp/wsd-demo`.

### Windows

See the **[Windows Setup Guide](packaging/windows/README.md)** for the desktop launcher, source setup, portable builds, and screenshots. Choose **Start Monitoring** for real activity or **Start Demo** for sample data. Real monitoring requests Administrator access.

### Verify on Linux

1. **Track a file.** In a second terminal, run `sample=$(mktemp /tmp/wsd-io.XXXXXX)`, then `head -c 1048576 /dev/zero > "$sample"` and `echo "$sample"`. In **File I/O Monitoring**, make sure **Demo Mode** is off (**LIVE**), paste the printed path and click **Track path**. You can also track a directory to subscribe to the regular files currently under it.
2. **Observe reads.** Allow eight seconds for the first measurement window. In the same terminal, run `for i in {1..15}; do dd if="$sample" of=/dev/null bs=64K status=none; sleep 1; done` in Bash. During the loop, click **Refresh file activity** and check the file’s read bytes and operations.
3. **Generate placement advice.** For a real RAID0 recommendation, configure one mergerfs pool with HDD and SSD branches. Repeat the tracking and read steps with a disposable file on the HDD accessed through its pool path. Keep it active through a complete 60-second collection window, then select **RAID 0 / File-Level Pooling** and **Generate recommendations**. The result depends on file activity, device identification and free SSD capacity. [mergerfs setup](backend/linux/mergerfs_setup.txt)
4. **Verify a manual move.** For example, if the pool path is `/srv/pool/docs/sample.bin` and the SSD branch is `/mnt/ssd`, first confirm that `/mnt/ssd/docs` exists, the target filename is unused, and writers have closed the file. Select the file in **File I/O Monitoring**, enter `/mnt/ssd` as the destination branch and choose **Move selected file**. After completion, verify that `/mnt/ssd/docs/sample.bin` exists, the old HDD branch copy is gone, and `/srv/pool/docs/sample.bin` is still readable.
5. **Move a recommendation.** On **Recommendations**, click **Move File** on an eligible RAID0 suggestion, review the source and destination, then choose **Confirm Move**. The card shows progress and whether the move completed or failed. **Show Move Preview** demonstrates the confirmation using a sample card without moving a file.
6. **Cancel a move.** While a move is running, click **Request cancellation**. The card reports whether the backend confirmed the cancellation; the source file stays in place.
7. **Copy to the SSD cache.** Choose **Generate using** Algorithm 2 · SSD Caching and generate recommendations. On an eligible card click **Copy to SSD Cache**, confirm, and wait for **Copy completed**. Check that the file now exists on the SSD branch and the HDD original is unchanged.

## Testing the Main Features

| User Story | Mode | How to Test |
|---|---|---|
| US-01: Real-Time Process I/O | Real | Open **Disk Usage Statistics**, locate the **Application I/O** table, search by process name or PID, and observe read/write activity. |
| US-02: Historical I/O | Real | Select a process in **Application I/O** or under **Process I/O History**, and observe its historical activity. |
| US-05: Storage Recommendations | Demo | Turn on **Demo Mode**, open **Recommendations**, choose an algorithm and click **Generate recommendations**. Use **Interactive D5 demo controls** to try a successful, slow-start or failed simulated move. |
| US-03: File move | Windows Real | Run WSD with Administrator access. In **File I/O Monitoring**, select a file, enter the complete destination file path (e.g. `D:\Documents\sample.bin`), ensure its parent directory exists, click **Move selected file**, and watch the progress bar. |
| US-03: File move | Linux Real | With a mergerfs pool, select a pool file in **File I/O Monitoring**, enter the destination branch and click **Move selected file**, or use **Move File** on a RAID 0 recommendation. |
| US-05: SSD cache copy | Linux Real | Generate Algorithm 2 recommendations and click **Copy to SSD Cache** on an eligible card. |
| US-05: Storage Recommendations | Windows Real | Run WSD with Administrator access, generate file read activity on an HDD, and refresh recommendations. |
| US-05: Storage Recommendations | Linux Real | Configure a mergerfs pool for RAID0 mode, track a file or folder on the pool, generate read activity, and refresh recommendations after activity has been collected. |

For predictive recommendations, keep WSD running while it collects historical file activity. See the **[Windows Setup Guide](packaging/windows/README.md)** for startup screenshots. The **[D2 Frontend Walkthrough](deliverables/D2/WSD_TA_Frontend_Walkthrough.md)** documents the earlier D2 interface.

## System Architecture

WSD uses a modular architecture:

**OS Agent → CORE → Database / Algorithms → HTTP API → Frontend**

- **OS Agent:** Collects storage device information and I/O statistics.
- **CORE:** Coordinates communication and data processing across components.
- **Database:** Stores devices, historical I/O measurements, file subscriptions, recommendations, and file migration records using SQLite.
- **Algorithms:** Generate file placement and caching recommendations using device information and historical file activity.
- **HTTP API:** Exposes monitoring data and recommendations through Flask.
- **Frontend:** Presents device information, performance charts, process statistics, and recommendations.

For detailed component interfaces and data structures, see [API Contracts](docs/api-contracts.md).

## Current Limitations

- Linux file I/O monitoring requires users to select files or folders to track. RAID0 file placement requires an existing mergerfs pool.
- File moves work on Linux (between mergerfs branches) and Windows (to an existing folder on another drive). Copying to the SSD cache is Linux only.
- SSD caching copies files to the SSD while retaining the original HDD copies. Read selection depends on the mergerfs `category.search=newest` policy. WSD does not automatically maintain consistency between the original file and its cached copy.
- Demo Mode runs entirely in the browser; it does not show real devices or change files.
- Predictive recommendations depend on the availability and quality of historical file activity.
- Physical RAID creation is outside the current implementation.
- File movement depends on accurate storage device identification, sufficient destination capacity, and appropriate file permissions.
- Complex storage configurations and concurrent file modifications may not be fully supported.

## Development and GitHub Workflow

Team development is organized using feature branches and pull requests.

Changes are reviewed before being merged into `main`. GitHub Actions runs automated Python tests on Windows and Ubuntu using Python 3.10 and 3.12, including algorithm, CORE, HTTP, database, and integration tests. Frontend tests run with `npm test`. The pipeline also runs lint and package build checks.

The CI/CD workflow in [`.github/workflows/tests.yml`](.github/workflows/tests.yml) builds Linux and Windows packages and publishes them only after every test, lint and build job passes. Pushes to `main` publish development pre-releases (`dev-N`) to the dev environment. Pushes to the `release` branch publish release builds (`release-N`, marked Latest) to the production environment. Publishing a release with a new `v*` or `D*` tag (for example `D5`) attaches the tested packages to it automatically. See [Releases and deployments](docs/testing.md#releases-and-deployments) in the Testing Guide.

For local testing, see the [Testing Guide](docs/testing.md). The Linux real-machine test script is available at [`scripts/linux_local_test.sh`](scripts/linux_local_test.sh).

Team coordination takes place through regular meetings, GitHub Issues, and Discord.

## Developer Guide

Use the platform setup guides below to install dependencies and run the application from source. The algorithms use scikit-learn, and the Python tests use pytest; the CI workflow records the dependencies used in automated checks.

The main implementation is organized under `backend/` and `frontend/`. CORE connects the OS agents, database, algorithms, and HTTP API. When changing a shared interface, update the API documentation and the relevant contract tests. See the component guides and testing instructions below for development and maintenance.

## Non-Functional Requirements

- **Performance:** ALGO-01 uses dominated-state pruning and bounded computational budgets to control the cost of file selection.
- **Reliability:** Input validation, sampling tolerance, and adaptive prediction and selection fallbacks help the algorithm handle incomplete history and varying workloads.
- **Maintainability:** Candidate filtering, prediction, and file selection are separated into independent modules, with automated tests and a dedicated developer guide.
- **Safety:** ALGO-01 reserves SSD capacity and includes approval and execution-validation requirements in its recommendations.
- **Accessibility:** The D3 frontend introduced semantic HTML, labelled controls, keyboard navigation, and improved colour contrast. The pages tested in D3 achieved a Lighthouse accessibility score of 100.

## Documentation

### User Guides

- [Linux Installation Guide](packaging/linux/README.md)
- [Windows Setup Guide](packaging/windows/README.md)
- [mergerfs Setup Guide](backend/linux/mergerfs_setup.txt)
- [D2 Frontend Walkthrough](deliverables/D2/WSD_TA_Frontend_Walkthrough.md)

### Developer Guides

- [Database Developer Guide](backend/db/README.md)
- [CORE and HTTP API Guide](docs/core-and-http-api.md)
- [Windows Backend Developer Guide](backend/windows/README.md)
- [ALGO-01: Adaptive File Placement](backend/algorithms/docs/policy_1_readme.md)
- [ALGO-02: ML-Assisted SSD Caching](backend/algorithms/docs/policy_2_readme.md)
- [File I/O Monitoring Frontend Design Notes](docs/file-io-monitoring-frontend.md)
- [API Contracts](docs/api-contracts.md)
- [Testing Guide](docs/testing.md)

### Project Deliverables

- [D1 Project Planning](deliverables/D1/planning.md)
- [D2 Iteration Review](deliverables/D2/iteration-02-review.md)
- [D2 Individual Contributions](deliverables/D2/Individual_Contributions_Deliverable2.md)
- [D2 AI Usage Disclosure](deliverables/D2/AI_usage.md)
- [D3 Product Evolution Report](deliverables/D3/product-evolution.md)
- [D3 Individual Contributions](deliverables/D3/Individual_Contributions_Deliverable3.md)
- [D3 AI Usage Disclosure](deliverables/D3/AI_usage.md)
- [D4 Individual Contributions](deliverables/D4/Individual_Contributions_Deliverable4.md)
- [D4 AI Usage Disclosure](deliverables/D4/AI_usage.md)

## License

Wise Storage Director is licensed under the **GNU General Public License version 3 (GPLv3)**.

We selected GPLv3 to keep WSD open source and ensure that redistributed derivative versions preserve the freedoms to access, modify, and share the software under the same license.

See [LICENSE](LICENSE) for the complete license terms and [COPYRIGHT.md](COPYRIGHT.md) for ownership and third-party licensing.

## Team

- **John Deng:** Team Lead, Algorithm Design, and Integration
- **Shengrong Wang:** CORE and HTTP API Integration
- **Mohan Sun:** Linux Backend
- **Enrique Alvarez Habegger:** Windows Backend
- **Sahil Pathak:** Database
- **Jesslyn Perdana:** Algorithm Design
- **Danny Tran:** Frontend
- **Juan Alexander:** QA, Testing, and CI
