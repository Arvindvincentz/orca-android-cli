export type QuickCommand = {
  id: string
  label: string
  command: string
  args: string[]
  description: string
}

export type ReferenceGuide = {
  id: 'overview' | 'interact' | 'journeys'
  title: string
  summary: string
  content: string
}

export const QUICK_COMMANDS: readonly QuickCommand[] = [
  {
    id: 'info',
    label: 'Info',
    command: 'android info',
    args: ['info'],
    description: 'Print SDK location, connected devices, and configuration variables.'
  },
  {
    id: 'create',
    label: 'Create (--list)',
    command: 'android create --list',
    args: ['create', '--list'],
    description: 'List available Android project templates (e.g. empty-activity).'
  },
  {
    id: 'emulator',
    label: 'Emulators',
    command: 'android emulator list',
    args: ['emulator', 'list'],
    description: 'List available Android Virtual Devices (AVDs).'
  },
  {
    id: 'run',
    label: 'Run (--help)',
    command: 'android run --help',
    args: ['run', '--help'],
    description: 'Build, deploy, and launch an Android app on a connected device or emulator.'
  },
  {
    id: 'layout',
    label: 'Layout',
    command: 'android layout --pretty',
    args: ['layout', '--pretty'],
    description: 'Extract the live UI layout tree in pretty-printed JSON.'
  },
  {
    id: 'screen',
    label: 'Screen (--help)',
    command: 'android screen --help',
    args: ['screen', '--help'],
    description: 'Capture device screenshots and resolve visual bounding-box coordinates.'
  },
  {
    id: 'docs',
    label: 'Docs Search',
    command: 'android docs search "Jetpack Compose"',
    args: ['docs', 'search', 'Jetpack Compose'],
    description: 'Search the official Android Knowledge Base.'
  }
]

export const INSTALL_COMMANDS = {
  windows:
    'curl -fsSL https://dl.google.com/android/cli/latest/windows_x86_64/install.cmd -o "%TEMP%\\i.cmd" && "%TEMP%\\i.cmd"',
  macArm: 'curl -fsSL https://dl.google.com/android/cli/latest/darwin_arm64/install.sh | bash',
  macIntel: 'curl -fsSL https://dl.google.com/android/cli/latest/darwin_x86_64/install.sh | bash',
  linux: 'curl -fsSL https://dl.google.com/android/cli/latest/linux_x86_64/install.sh | bash'
} as const

export const REFERENCE_GUIDES: readonly ReferenceGuide[] = [
  {
    id: 'overview',
    title: 'CLI Overview & Setup',
    summary: 'Installation, SDK management, project creation, emulators, docs, and skills.',
    content: `# Android CLI Overview

The \`android\` CLI standardizes core Android development workflows: scaffolding projects, managing SDKs and emulators, deploying builds, inspecting UI layouts, and searching official Android documentation.

## Installation

- **Windows:** \`curl -fsSL https://dl.google.com/android/cli/latest/windows_x86_64/install.cmd -o "%TEMP%\\i.cmd" && "%TEMP%\\i.cmd"\`
- **macOS (Apple Silicon):** \`curl -fsSL https://dl.google.com/android/cli/latest/darwin_arm64/install.sh | bash\`
- **macOS (Intel):** \`curl -fsSL https://dl.google.com/android/cli/latest/darwin_x86_64/install.sh | bash\`
- **Linux (x86-64):** \`curl -fsSL https://dl.google.com/android/cli/latest/linux_x86_64/install.sh | bash\`

Initialize default configuration and skills with \`android init\`, and update with \`android update\`.

## Core Commands

| Command | Purpose |
| :--- | :--- |
| \`android info [<field>]\` | Print SDK location, connected devices, and config variables. |
| \`android create <template>\` | Scaffold a new project (e.g. \`android create empty-activity --name="My App" --output=./my-app\`). Use \`--list\` to see templates. |
| \`android sdk <cmd>\` | Manage SDK packages (\`list --all\`, \`install <pkg>[@ver]\`, \`update\`, \`remove\`). |
| \`android emulator <cmd>\` | Manage AVDs (\`list\`, \`create\`, \`start\`, \`stop\`, \`remove\`). |
| \`android run\` | Build, deploy (with delta install), and launch on a device or emulator. |
| \`android install\` | Install APKs without activating components. |
| \`android describe\` | Output JSON metadata paths for build targets and APKs. |
| \`android layout\` | Return the active UI layout tree in JSON (\`--pretty\`, \`--flat\`, \`--full\`). |
| \`android screen\` | Capture PNG screenshots (\`capture\`) or resolve \`#N\` labels (\`resolve\`). |
| \`android docs search "<q>"\` | Search the official Android Knowledge Base; fetch with \`android docs fetch kb://...\`. |
| \`android skills <cmd>\` | Discover and manage Android agent skills (\`list\`, \`find\`, \`add\`, \`update\`, \`remove\`). |
| \`android studio <cmd>\` | Connect to a running Android Studio instance (\`check\`, \`analyze-file\`, \`render-compose-preview\`). |`
  },
  {
    id: 'interact',
    title: 'UI Interaction (interact.md)',
    summary: 'Inspecting layouts, annotated screenshots, coordinate resolution, and adb input.',
    content: `# Interacting with Android Devices

Use \`android layout\` as the primary way to inspect an Android app's UI hierarchy, and \`android screen\` when visual inspection or WebView targeting is needed.

## UI Layout Dump

- \`android layout\` — Returns a flat JSON list of UI elements on screen.
- \`android layout --pretty\` — Pretty-prints the returned JSON.
- \`android layout --diff\` — Returns elements changed since the last \`layout\` call.

Each element may include:
- \`text\`, \`resourceId\`, \`contentDesc\`
- \`interactions\`: \`checkable\`, \`clickable\`, \`focusable\`, \`scrollable\`, \`long-clickable\`, \`password\`
- \`state\`: \`checked\`, \`focused\`, \`selected\`
- \`bounds\`: \`[minX,minY][maxX,maxY]\` and \`center\`: \`[x,y]\`
- \`off-screen\`: \`true\` if in hierarchy but requires scrolling

> Note: \`android layout\` may fail on a \`WebView\` or active animation. Fall back to \`android screen capture --annotate\`.

## Screenshots & Annotated Targeting

- \`android screen capture -o <path>\` — Save a PNG of the current device screen.
- \`android screen capture --annotate -o <path>\` — Draw numerical bounding-box labels (\`#N\`).
- \`android screen resolve --screenshot <path> --string "#3"\` — Resolve \`#3\` to \`<x> <y>\`.

Combine with \`adb\`:
\`\`\`bash
adb shell input $(android screen resolve --screenshot screen.png --string "tap #34")
\`\`\`

## ADB Input Rules

- **Tap:** \`adb shell input tap <x> <y>\`
- **Scroll slowly:** \`adb shell input swipe 250 400 250 200 500\` (5th arg is duration in ms)
- **Text:** Ensure \`"focused"\` is in \`state\`, replace spaces with \`%s\`, and escape shell metacharacters:
  \`adb shell input text "Hello%sworld"\`
- **Submit / Enter:** \`adb shell input keyevent 66\`
- Wait a few seconds after actions for content to load, then check \`android layout --diff\`.`
  },
  {
    id: 'journeys',
    title: 'Journey Testing (journeys.md)',
    summary: 'XML journey format, step-by-step evaluation, expectations, and Markdown reporting.',
    content: `# Journey Testing

A **Journey** is an XML-specified end-to-end test of an Android app's behavior consisting of sequential \`<action>\` elements.

\`\`\`xml
<journey name="My Journey">
  <description>A sample journey to illustrate the format</description>
  <actions>
    <action>Tap the "Home" icon</action>
    <action>Verify that the app is on its Home screen</action>
  </actions>
</journey>
\`\`\`

## Evaluation Rules

1. **Sequential & Literal:** Execute each \`<action>\` in exact order, independently, as written.
2. **Stop on Crash/Freeze:** If the app exits, crashes, or freezes, evaluation stops and the journey fails.
3. **Taking Actions:** Perform the UI interaction and verify the app does not crash. Break compound actions into sub-actions. If a required UI element is missing, the journey fails.
4. **Verifying Expectations:** \`<action>\` items starting with \`check\` or \`verify\` inspect the *current* screen without scrolling or interacting. All expectations in the step must hold.
5. **Handling Failure:** Do not debug mid-run; record failures accurately and keep suggestions for the final summary.

## Markdown Report Format

\`\`\`markdown
# Journey: <Name of the journey>

## Results

### Action: Click the blue button ✅
- **Commands**:
  - \`adb shell input tap 45 920\`
- **Comment**: Tapped target button

### Action: The home screen is shown ❌
- **Comment**: The settings page was shown
\`\`\``
  }
]
