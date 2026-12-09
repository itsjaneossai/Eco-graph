# EcoGraph

**Understand your AI habits. Make better model choices from what actually works.**

EcoGraph is a graph-memory application for recording AI activity, connecting tasks to models and outcomes, and learning from that history. It uses **Relate by Neo4j** as its persistent graph database.

## What it does

1. **Provider playground:** send a prompt through your own API key from Groq, OpenRouter, Gemini, OpenAI, SambaNova, Cerebras, Mistral or Together AI. Choose a response style: balanced, concise, detailed, step-by-step, code-first or creative.
2. **Measured usage:** when the provider returns token usage metadata, EcoGraph records input, output and total tokens as provider-measured values.
3. **Manual activity log:** record work done in ChatGPT, Gemini or another AI website without needing to know token counts. An optional token estimate is clearly marked as an estimate.
4. **Graph-based history:** connect users, interactions, task categories, models and outcomes in Relate.
5. **Agent planning:** describe a task and EcoGraph queries Relate history for evidence, confidence and a proposed workflow before execution.
6. **Human-approved execution:** the user approves the plan before a request is sent to Gemini or OpenAI. The response, provider usage and user rating are saved back to Relate, closing the learning loop.
7. **Evidence-based suggestions:** compare recorded quality ratings for models used on similar task categories. Recommendations reflect the local history, not universal model rankings.

EcoGraph does **not** read browser conversations or automatically monitor other AI applications. Provider tracking currently happens only for prompts sent through the EcoGraph playground.

## Graph model

- `(:User)-[:MADE]->(:Interaction)`
- `(:Interaction)-[:FOR_TASK]->(:TaskType)`
- `(:Interaction)-[:USED_MODEL]->(:Model)`
- `(:Interaction)-[:HAS_OUTCOME]->(:Outcome)`

Interactions distinguish provider-measured usage (`tokenSource: "provider"`), user-entered estimates (`tokenSource: "estimate"`), and missing token information (`tokenSource: "not-provided"`). Input, output and total provider token counts are stored separately from estimates.

## Run locally

Requirements: Node.js 20+ and npm.

```powershell
git clone https://github.com/itsjaneossai/Eco-graph.git
cd Eco-graph
npm install
npm start
```

Open http://localhost:3030.

The first run creates an empty `data/ecograph.rl` graph. EcoGraph does not seed synthetic interactions. Counts and recommendations appear only after real interactions are recorded. When upgrading from an earlier prototype, records explicitly marked as synthetic demo data are removed; real user-recorded interactions are preserved.

## Provider API keys and safety

- Bring your own API key from a supported provider (Gemini, OpenAI, Groq, OpenRouter, SambaNova, Cerebras, Mistral or Together AI) to use the playground. Select a provider-supported model ID; model availability and pricing depend on your provider account.
- The key is sent in the request to the local EcoGraph server and is not written to the graph or saved in project files.
- Do not paste API keys into public issues, screenshots, source code, or commit history.
- Provider API calls may incur charges under the provider's terms; check your account and pricing before use.
- **The playground endpoint is intended for local development. Do not expose this server publicly as-is.** A public deployment needs authentication, per-user isolation, rate limiting, abuse controls and a secure secret-handling design before accepting user API keys.
- Manual logging works without an API key and does not require token counts.

## API

- `GET /api/health`
- `GET /api/summary`
- `GET /api/graph`
- `GET /api/recommendations?taskType=coding`
- `POST /api/agent/plan` — query graph history and prepare an approval-gated plan
- `POST /api/ai/run` — run a provider request and record returned usage metadata
- `POST /api/interactions` — manually record an interaction

## Limitations and data integrity

- EcoGraph intentionally starts with no sample records. All displayed interaction counts, quality averages, token usage and recommendations come from records saved by the user.
- Token usage is provider-measured only for supported API requests made through the playground. Manual activity can have an estimate or no token count.
- Recommendations are only as useful as the quantity and quality of recorded outcomes. A small demo dataset is not statistically conclusive.
- The project does not claim measured energy savings or carbon reductions.
- The graph is stored locally in `data/ecograph.rl`; back it up before moving or deleting it.
- Do not enter sensitive prompts or private information into a shared demo.

## Relate

The project uses the `@relate/relate` Node.js client, persistent local graph storage and parameterised Cypher queries. The agent planning endpoint queries this graph for task-specific model/outcome evidence; execution remains approval-gated. Documentation: https://relatedb.ai/docs/llms.txt

## Reuse and originality disclosure

EcoGraph is a standalone project created during the Relate by Neo4j Hackathon period. It builds on the earlier ComputeLess product idea and reuses the general concept of AI-efficiency assistance. The earlier ComputeLess repository and its production deployment are separate and are not modified by this repository. The Relate graph schema, persistence layer, graph queries, recommendation logic, provider-usage capture and EcoGraph interface are implemented in this repository. Ensure the final submission accurately describes any reused code or ideas.

## AI-assisted development

AI coding assistance was used during implementation. The project owner is responsible for reviewing, testing, licensing and validating the final submission.
