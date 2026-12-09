# EcoGraph

**A graph-memory agent that learns from AI task outcomes.**

EcoGraph uses Relate as its persistent graph store to connect task categories, AI interactions, models and user-rated outcomes. It traverses those relationships to recommend a model that has historically performed well for a similar task, while considering estimated request size.

## Graph model
- `(:User)-[:MADE]->(:Interaction)`
- `(:Interaction)-[:FOR_TASK]->(:TaskType)`
- `(:Interaction)-[:USED_MODEL]->(:Model)`
- `(:Interaction)-[:HAS_OUTCOME]->(:Outcome)`

## Run locally
Requirements: Node.js 20+ and npm.

```powershell
npm install
npm start
```

Open http://localhost:3030.

The first run creates the Relate store and seeds seven illustrative sample interactions only if the graph has no Interaction nodes. Later runs preserve existing data.

## API
- `GET /api/health`
- `GET /api/summary`
- `GET /api/graph`
- `GET /api/recommendations?taskType=coding`
- `POST /api/interactions`

## Limitations and data integrity
- Sample records are synthetic demonstrations, not real user telemetry.
- Token counts are user-entered estimates, not measured provider usage.
- The app does not claim measured energy savings or carbon reductions.
- Recommendations reflect recorded history; they are not guarantees of model performance.
- The graph is stored locally in `data/ecograph.rl`; back it up before moving or deleting it.
- Do not enter sensitive prompts or private information into a public demo.

## Relate
The project uses the `@relate/relate` Node.js client and parameterised Cypher queries. Documentation: https://relatedb.ai/docs/llms.txt . CLI installation: https://relatedb.ai/docs/get-started/install/ .

## Reuse and originality disclosure
EcoGraph is a standalone project created during the Relate by Neo4j Hackathon period. It builds on the earlier ComputeLess product idea and reuses the general concept of AI-efficiency assistance. The earlier ComputeLess repository and its production deployment are separate and are not modified by this repository. The Relate graph schema, persistence layer, graph queries, recommendation logic and EcoGraph interface are the implementation in this repository. Ensure the final submission accurately describes any reused code or ideas.

## AI-assisted development
AI coding assistance was used during implementation. The project owner is responsible for reviewing, testing, licensing and validating the final submission.
