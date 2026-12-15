<p align="center">
  <img src="assets/logo.png" alt="Android CLI Logo" width="120" />
</p>

# Android CLI (`orca-android-cli`)

An Orca `worker-panel` plugin that brings the **Android CLI** (`android`) quick-action runner, command reference, and bundled interaction & journey testing guides into Orca's sidebar.

Adapted for Orca from the `android-cli-plugin` by **Android Developer Tools Team** under the **Apache-2.0** license.

## Features

- **Quick-Action Command Runner**: Run or copy core `android` CLI commands directly from the panel (`android info`, `android create`, `android emulator`, `android run`, `android layout`, `android screen`, `android docs search`) as well as custom `android` arguments.
- **Safe Worker Execution**: Runs `android` via Node's `execFile` in the trusted worker (`shell: false`), detects when `android` is missing from `PATH` with platform install instructions, and persists recent run history in `orca.storage` (`storage:own`).
- **Bundled Reference Guides**:
  - **CLI Overview & Setup**: Installation, SDK management, project scaffolding, emulators, skills, and Studio integration.
  - **UI Interaction (`interact.md`)**: `android layout` / `--diff`, `android screen capture --annotate`, `android screen resolve`, and `adb shell input` rules.
  - **Journey Testing (`journeys.md`)**: XML `<journey>` format, action execution, expectation verification, and Markdown report format.

## Development & Verification

```bash
orca plugin validate .
orca plugin check .
orca plugin test .
```

Load locally in Orca:

```bash
orca plugin dev load .
```

## License

Apache-2.0 — see [LICENSE](./LICENSE). Original plugin & documentation by **Android Developer Tools Team**.
