# ContextProv for Codex

Analyze a Codex session and open an interactive report in your browser. You can follow a goal across agents, inspect the input of a tool call, and review the evidence for each diagnosis.

## Install the plugin

Use Node.js 22.12 or newer, uv, and a signed-in Codex CLI with plugin support. Download the plugin ZIP from the [ContextProv release](https://github.com/Selvalim/ContextProv/releases/tag/v0.2.0-rc.10). Extract it and change into the `ContextProv` directory that contains `.agents` and `contextprov`.

```sh
codex plugin marketplace add "$PWD"
codex plugin add contextprov@contextprov-release
```

Keep the extracted directory in place. In a new Codex session, ask

> Use ContextProv to analyze this session and open the report.

You can also specify a thread ID or the absolute path to a rollout JSONL file.

## Run from source

Run these commands in the `codex-plugin` directory. The source checkout and the plugin use the same entry point.

```sh
npm ci
npm run build
npm start -- /absolute/path/to/rollout.jsonl
```

Replace the path with a thread ID to find a session in `$CODEX_HOME/sessions` or `$CODEX_HOME/archived_sessions`. Codex home defaults to `~/.codex`. Inside Codex, `npm start` uses `CODEX_THREAD_ID` when available. Add `--no-open` after the target to print the HTML path without opening the browser.

## What the report can tell you

The runner captures the records available at launch. When the session is in a Codex session directory, the capture includes descendants explicitly linked to it in the same project. A file outside those directories is analyzed on its own. Encrypted message bodies and image contents are unavailable to the text analysis.

The runner calls `codex exec` to identify Context Units, summarize operations, group actions, extract rules, and evaluate them. It validates the outputs automatically. The research workflow adds separate analyst and verifier rounds.

- In **Provenance View**, hover over a unit to trace it or click to keep it selected. Flip an action card to inspect individual operations.
- In **Snapshot View**, compare the context associated with each agent and the recorded input of the selected operation. Delivery alone cannot establish what the model retained or used.
- In **Diagnosis View**, select a rule and inspect its evidence. A question mark indicates insufficient evidence. For redundancy, two similar results must come from the same source under unchanged conditions and add no information or verification evidence. Rerunning tests after editing them can provide new evidence even when both runs print the same summary.

## Data handling

Live analysis consumes model usage. The configured provider can receive messages, tool arguments, and results from the capture. Only analyze sessions you may share with that provider. The resulting HTML contains session content and opens offline. Keep reports in `~/.local/share/contextprov/reports/` private unless you have reviewed them for sharing.

## Development

```sh
npx playwright install chromium
npm test
npm run package
```

The browser test uses a synthetic session and fixed model responses. Packaging requires `zip` and writes the plugin and source archives to `release/`.
