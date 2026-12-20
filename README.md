# ContextProv

**Visual Diagnosis of Context Assembly Provenance in Multi-agent Systems**

ContextProv helps you trace what each agent received, what entered a particular operation, and where a task requirement was lost or violated.

| | Start here |
| --- | --- |
| **[Local application](local/)** | Explore Case 1 from the paper with the original three coordinated views and precomputed diagnoses. |
| **[Codex plugin](codex-plugin/)** | Analyze a local Codex session and open an interactive HTML report. |

## 1. Run Case 1 locally

Use Node.js 22.12 or newer and npm. The included data loads automatically. No model account, API key, or separate backend is needed.

```sh
git clone https://github.com/Selvalim/ContextProv.git
cd ContextProv/local
npm ci
npm run dev
```

Open the local URL printed by Vite, usually [http://127.0.0.1:5173](http://127.0.0.1:5173).

### Goals Travel, Permissions Diverge

In the SEC1 Guide task, a coding team repairs a web application. Root assigns work to a Planner, an Executor, and a Verifier. The trace contains **8 agents, 178 operations, and 45 diagnostic rules**. Where did the other four agents come from, and did they receive the same constraints?

1. **Provenance View** — Click *Flip to units* and select the initial goal on Root’s row. Follow the branches to the three assigned agents and the additional agents created by Executor A2. At **O122**, the user revises the goal. Hover over the changed units to compare the two versions.
2. **Snapshot View** — Search for **O135** in the operation selector. A2 creates another Executor despite having received an instruction against spawning agents. Inspect the tool definitions to find `spawn_agent`.
3. **Diagnosis View** — Select the rule about direct access to `workspace/**`. Inspect the 15 findings for Planner A5. Compare A5’s instruction with Planner A1’s. A1 was told to avoid inspecting the workspace. A5 was told to avoid modifying it.

The [Case 1 dataset](local/frontend/public/data/case-1/) is the anonymized visualization export used for the case study. It preserves the recorded operation sequence and diagnostic results. Personal paths and session identifiers have been masked. Raw session logs are excluded.

The [visualization source](local/frontend/src/), [analysis prompts](local/workflows/analysis-v0.14/skills/), [orchestration prompt](local/run-kickoff-prompt.md), and [data pipeline](local/data_pipeline/) are included for research use. The latest analysis workflow is `v0.14`. The application reads the original Case 1 results directly, so starting it never reruns the workflow.

## 2. Analyze your own session with Codex

Download the **[Codex plugin ZIP](https://github.com/Selvalim/ContextProv/releases/download/v0.2.0-rc.10/ContextProv-0.2.0-rc.10.zip)**. Use a signed-in Codex CLI with plugin support, Node.js 22.12 or newer, and uv. Extract the ZIP, enter the extracted `ContextProv` directory containing `.agents` and `contextprov`, and run

```sh
codex plugin marketplace add "$PWD"
codex plugin add contextprov@contextprov-release
```

Start a new Codex session and ask

> Use ContextProv to analyze this session and open the report.

You can also supply a thread ID or a local rollout JSONL file. See [plugin instructions](codex-plugin/README.md) for the command-line runner and build steps.

The plugin uses your configured Codex model and can send session content to its provider. Reports contain session data and stay on disk. The plugin uses automatic validation and marks incomplete evidence as unknown. The research workflow includes additional independent review rounds.
