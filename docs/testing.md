# Testing

This guide covers how WSD is tested and released: how to run the tests, what each test covers, how the Linux backend is tested without real hardware, how CI builds and publishes releases, and how to maintain the tests after the team hands the project over.

## 1. Setup

You need:

- **Python 3.10 or newer**
- **Node.js 22** (for the frontend tests)
- The Python test dependencies:

```bash
python -m pip install pytest flask "scikit-learn>=1.5,<2"
```

On Windows, the Windows collector tests also need:

```bash
python -m pip install WMI pywin32 pywintrace psutil
```

All commands below are run from the repository root.

---

## 2. Running the tests locally

| What | Command |
|---|---|
| All backend tests (CORE, HTTP API, database, Linux backend, integration) | `python -B -m pytest tests -q` |
| ALGO-01 unit tests (without the slow ML benchmarks) | `python -B -m pytest backend/algorithms/algo01/tests -q -m "not benchmark"` |
| ALGO-01 ML benchmarks only | `python -B -m pytest backend/algorithms/algo01/tests -q -m benchmark` |
| ALGO-02 unit tests | `python -B -m pytest backend/algorithms/algo02/tests -q` |
| Windows launcher tests | `python -B -m pytest packaging/windows/tests -q` |
| Frontend tests | `npm test` (runs `node --test` on `tests/*.test.js`) |
| Lint (same rules as CI) | `ruff check . --select E9,F63,F7,F82` |

A normal run of `pytest tests` ends with **passed**, **skipped** and **xfailed** results and no failures. Skipped and xfailed tests are expected; see [section 5](#5-maintenance).

---

## 3. What the tests cover

| Area | Where | How it is tested |
|---|---|---|
| HTTP API contract | `tests/contract/test_http_contract.py` | Every endpoint returns the documented `{status, data, error}` envelope and fields ([API contracts](api-contracts.md)). |
| Algorithm contract | `tests/contract/test_algorithm_contract.py` | ALGO-01 and ALGO-02 return recommendations in the shared format. |
| End to end | `tests/integration/test_e2e_demo.py` | Starts the whole app in demo mode and calls it like the frontend does. |
| Process history (US-02) | `tests/integration/test_us02_history.py`, `tests/test_us02_identity.py` | History is stored and processes are identified by PID **and** start time. |
| Database | `tests/test_db_contract.py`, `tests/test_db_file_io.py` | Real SQLite database in a temporary folder: devices, metrics, file activity, file subscriptions, move and copy records (`action` is `move` or `copy`), and that older databases get new columns added automatically, including data surviving a restart. |
| CORE ↔ Linux backend | `tests/test_linux_core_adapter.py` | A **fake Linux backend** returns normal results or any backend error code on demand. Checks that errors are caught and returned as JSON errors, and that file activity has exactly the contract fields, in UTC. |
| CORE file subscriptions and moves | `tests/test_core_file_subscriptions.py` | Track/untrack files and folders, start a move and read its progress, saving file activity every minute, and the `ssd_caching` mode switch. |
| Recommendation refresh | `tests/test_recommendation_refresh.py` | Runs the real algorithms, the real SQLite database and the real HTTP API across **several refreshes at different times**, the way a user presses **Refresh** repeatedly. Checks each run returns at most one empty ("none") recommendation, the saved list matches the latest refresh, and refreshing one mode (`raid0` or `ssd_caching`) does not change the other. Added in D5 after repeated refreshes stacked empty cards in the frontend. |
| CORE helpers and demo data | `tests/test_core_normalization.py`, `tests/test_demo_data.py`, `tests/test_collector_agent.py` | CORE turns raw Windows and Linux device, metric, process and file activity data into the shared format; the demo data loads with the caller's host and time and gives advice without moving files; the background collector starts and stops cleanly. |
| Windows backend | `tests/test_windows_path_recovery.py` | File I/O events get the right file path and process, even when Windows reports the file name late or reuses a process ID. Runs on every platform with fake events. |
| Linux backend | `tests/linux/` | Drive detection with fake `lsblk` output, process and disk stats from the runner's real `/proc`, and file tracking with a stand-in for BCC. |
| Frontend: core pages | `tests/api.test.js`, `tests/fileIo*.test.js`, `tests/process*.test.js`, `tests/formatting.test.js` and the other `tests/*.test.js` files | API client, formatting, process rendering, mock data and the File I/O page. |
| Frontend: recommendations | `tests/recommendationMoveActions.test.js`, `tests/recommendationCopyIntegration.test.js`, `tests/recommendationUtils.test.js`, `tests/recommendationMode.test.js`, `tests/dashboardRecommendations.test.js`, `tests/cancelFileActionApi.test.js` | Move and SSD-cache copy flows need confirmation and show 0–100 progress; empty `action: "none"` records are hidden; the chosen algorithm (RAID 0 or SSD caching) is remembered; the dashboard shows the latest saved recommendations; cancel requests send the action ID and a failed cancel is reported as a failure. |
| Frontend: Demo Mode and storage status | `tests/demoApi.test.js`, `tests/demoSimulation.test.js`, `tests/storageModeStatus.test.js` | Demo Mode serves local sample data and never contacts the backend; the simulated move and copy report progress, can fail or be cancelled, and change no real files; the Settings page describes what each storage mode supports without claiming WSD activated it. |
| Algorithms | `backend/algorithms/algo01/tests`, `backend/algorithms/algo02/tests` | Unit tests for each policy. |
| Windows launcher | `packaging/windows/tests` | The Windows launcher serves the frontend in demo mode, reports a busy port instead of starting, and stops WSD if the launcher closes. |

`tests/windowsFileIoTest.py` is not a test: it is a helper script that creates file reads and writes for 30 seconds so you can watch the Windows file I/O page by hand. pytest does not collect it.

### Why the Linux backend uses fakes

The Linux backend traces file reads and writes with **eBPF through BCC**. That needs root, a real kernel and real disks, which CI runners do not have. So testing is split in two:

- **In CI (every PR):** `tests/linux/conftest.py` loads a small stand-in `bcc` module when BCC is not installed, so the tracking logic can be tested without the kernel. On Windows, the Linux tests skip themselves.
- **On a real Linux machine (manual):** the real-machine script below.

### Real-machine script (Linux only)

```bash
sudo bash scripts/linux_local_test.sh            # default port 5055
sudo bash scripts/linux_local_test.sh --port 6000
sudo bash scripts/linux_local_test.sh --skip-server
```

It runs four steps and prints a PASS / FAIL / SKIP summary:

1. **Requirements:** Linux, root, Python 3.10+, flask, pytest, BCC (`python3-bcc` on Fedora, `python3-bpfcc` on Ubuntu), `lsblk` and `curl`.
2. **Unit tests:** runs `tests/linux` with pytest.
3. **Real BCC file monitoring:** tracks a real file and checks reads and writes are seen.
4. **WSD in real mode:** starts WSD without `--demo`, writes about 2 GB with `dd` to create disk activity, and checks `/api/v1/devices`, `/api/v1/metrics/latest` and `/api/v1/processes/latest` report real values (including the `dd` process). `--skip-server` skips this step.

This script does **not** test mergerfs pooling or file moves; those are tested by hand on the Linux test machine.

---

## 4. Tests in CI

Every pull request runs the tests automatically on GitHub Actions ([`.github/workflows/tests.yml`](../.github/workflows/tests.yml)):

| Job | Runs on | Tests |
|---|---|---|
| `algo01-unit-tests` | Ubuntu and Windows, Python 3.10 and 3.12 | ALGO-01 (without benchmarks), ALGO-02, all of `tests/` and the Windows launcher tests |
| `frontend-tests` | Ubuntu, Node 22 | `npm test` |
| `lint` | Ubuntu | `ruff check . --select E9,F63,F7,F82` |

| `build` | Ubuntu | Builds the Linux package, installs it, starts WSD in demo mode and calls the API (smoke test) |
| `build-windows` | Windows | Builds the Windows zip and checks it was created |

A pull request cannot be merged until all of these pass. On Windows, the Linux backend tests in `tests/linux/` skip themselves.

### Releases and deployments

Packages are only published after **all** the jobs above pass, so every download has been tested.

| When | Job | Environment | What is published |
|---|---|---|---|
| A pull request | none | none | Nothing; the packages are kept as run artifacts only. |
| A merge to `main` | `deploy-dev` | `dev` | A **pre-release** `dev-<run>.<attempt>` with the Linux package, the Windows zip and their SHA-256 checksums. |
| A push to the `release` branch | `deploy-release` | `production` | A release `release-<run>.<attempt>`, marked **Latest**. |
| A new tag starting with `v` or `D` (e.g. `v1.1.0`, `D5`) | `deploy-release` | `production` | The tested packages are attached to the release with that tag (it is created if it does not exist) and it is marked **Latest**. |

**To publish a stable release:** merge the changes into `main`, then update the `release` branch from `main` (a pull request from `main` into `release`). The workflow builds, tests and publishes `release-N.M` by itself.

**To publish a named release (for example a deliverable):** on GitHub, go to **Releases → Draft a new release**, create a new tag such as `D5` on `main`, write the notes and click **Publish release**. Do not attach files by hand: the tag starts a workflow run that attaches the 4 tested files about 10–15 minutes later. When it finishes, the release shows **Assets 6** (the 4 files plus GitHub's 2 source code archives).

If a release is still missing its packages after the run finishes, open the run in **Actions**: a failed test or build stops the deploy job on purpose.

---

## 5. Maintenance

- **Tests that skip themselves until code is merged.** Some test files test code that lives on another branch. They check for that code first and skip if it is not on `main` yet, so CI stays green. They turn on automatically when the branch merges.
- **`xfail(strict=True)` marks known bugs.** These tests describe what the API contract asks for but the code does not do yet (for example, some invalid requests return 500 instead of 4xx). They show as **xfailed** and do not fail CI. When the bug is fixed, the test **XPASSes** and fails the run on purpose: remove the `xfail` marker **in the same pull request as the fix**, so it becomes a normal test. The same applies to `@unittest.expectedFailure` in the `unittest` files.
- **Do not use a marker to hide a bug for good.** A bug marked as expected-to-fail stays green in CI forever, so nobody is reminded to fix it. Open a GitHub Issue for it and put the issue in the marker's `reason`.
- **Test repeated actions, not only one call.** The D5 empty-cards bug passed every single-run algorithm test: it only appeared after pressing **Refresh** several times, because each refresh saved new records without removing the old ones. When a feature is used repeatedly (refresh, track/untrack, move, cancel), add a test that does it several times and checks what the user would see afterwards.
- **When a value's format or scale changes, update both sides.** In D5, CORE changed move progress from 0–1 to 0–100; the CORE tests, the frontend and the frontend tests all had to change, or CI would stay green while the page showed the wrong value. Move and copy progress is now always 0–100 on both platforms.
- **ML benchmarks are not run in CI.** They are marked `benchmark` (see `pytest.ini`) and excluded with `-m "not benchmark"`.
- **After `main` changes, close and reopen a PR to re-test it.** A PR's checks test the PR merged with `main`. **Re-run jobs** can repeat the old merge preview, so it may fail even after the fix is on `main`. Closing and reopening the PR, or pushing a new commit, creates a fresh run.
- **Tests must not depend on the real clock.** Pass fixed times into code under test. A test that compares a fixed timestamp to the current time will pass for a few minutes and then fail on every PR.
- **Keep fakes in line with the real backend.** The fake Linux backend uses the real `ErrorCode` values and data models from `backend/linux`. If a backend function changes what it returns, update the fake in the same PR.
- **When adding a test file for Linux-only code**, put it in `tests/linux/` so it skips on Windows.

---

## 6. Non-functional requirements (testing)

| Requirement | How it is met |
|---|---|
| **Reliability:** broken code must not reach `main` | Every PR runs the full test suite and lint, and cannot merge until they pass. |
| **Portability:** WSD must work on the platforms we support | Backend tests run on Windows and Ubuntu with Python 3.10 and 3.12. |
| **Maintainability:** tests must run anywhere, without special hardware | Fakes replace the kernel tracer and disk listings, so the tests need no root, BCC or extra disks. Linux-only tests skip on Windows. |
| **Testability of real hardware** | One `sudo` script checks BCC, real disks and WSD in real mode on an actual Linux machine. |
| **Fast feedback** | Slow ML benchmarks are excluded from CI, and a newer push to a PR cancels the older run. |
| **Safe releases** | Packages are published only after every test, lint and build job passes, and each download has a SHA-256 checksum. |
| **Contract correctness** | Contract tests check every HTTP endpoint and both algorithms against the documented formats in [API contracts](api-contracts.md). |

---

## 7. Known limitations

- The real-machine script is **manual**: a regression in the kernel-tracing code only shows up when someone runs it.
- CI does not run eBPF, mergerfs or real file moves.
- Line coverage is not measured yet.
- Some invalid requests to the file subscription and move endpoints still return HTTP 500 instead of a 4xx error. Each one has an `xfail` test in `tests/test_core_file_subscriptions.py`.
