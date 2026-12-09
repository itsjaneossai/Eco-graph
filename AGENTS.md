# EcoGraph engineering notes

- Persistent Relate store: ./data/ecograph.rl
- Inspect existing graph data before changing the schema.
- Use parameterised Cypher; never interpolate user input into a query.
- Bound graph reads with LIMIT or aggregates.
- Seed demo records only when there are no Interaction nodes.
- Never clear, replace or re-seed an existing store without explicit approval.
- Write related graph records in a transaction and verify with a read.
- Never commit API keys, private prompts or personal data.
- Relate documentation: https://relatedb.ai/docs/llms.txt
