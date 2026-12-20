# ContextProv

ContextProv helps you trace how context moves between agents and diagnose context assembly issues in multi-agent systems.

## Run locally

The [local application](local/) includes a sample dataset that loads automatically. You’ll need Node.js 22.12 or later and npm.

```sh
git clone https://github.com/Selvalim/ContextProv.git
cd ContextProv/local
npm ci
npm run dev
```

Open the URL printed by Vite, usually [http://127.0.0.1:5173](http://127.0.0.1:5173).

## Use the Codex plugin

[Download the plugin](https://github.com/Selvalim/ContextProv/releases/download/v0.2.0-rc.10/ContextProv-0.2.0-rc.10.zip) and follow the [installation instructions](codex-plugin/README.md). In a new Codex session, ask

> Use ContextProv to analyze this session and open the report.

The plugin uses your configured Codex model to analyze the session and saves an interactive HTML report locally.
