import express from "express";
import { Database } from "@relate/relate";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(root, "data");
await mkdir(dataDir, { recursive: true });

const db = Database.open(path.join(dataDir, "ecograph.rl"));
const conn = db.connect();
const app = express();
const PORT = Number(process.env.PORT || 3030);

app.use(express.json({ limit: "32kb" }));
app.use(express.static(path.join(root, "public")));

const demoInteractions = [
  { taskType: "summarization", prompt: "Summarise a long project brief into key actions", model: "Gemini Flash", quality: 5, estimatedTokens: 720, outcome: "Clear action list with no follow-up needed" },
  { taskType: "summarization", prompt: "Condense meeting notes into decisions and owners", model: "Gemini Flash", quality: 4, estimatedTokens: 610, outcome: "Useful summary; one detail needed clarification" },
  { taskType: "summarization", prompt: "Summarise a research article", model: "Gemini Pro", quality: 5, estimatedTokens: 1680, outcome: "High detail, more than the task required" },
  { taskType: "coding", prompt: "Explain a JavaScript error and suggest a fix", model: "Gemini Flash", quality: 4, estimatedTokens: 940, outcome: "Correct fix with one refinement" },
  { taskType: "coding", prompt: "Review a complex React state bug", model: "Gemini Pro", quality: 5, estimatedTokens: 2140, outcome: "Resolved a multi-step issue" },
  { taskType: "brainstorming", prompt: "Generate names for a small product feature", model: "Gemini Flash", quality: 4, estimatedTokens: 520, outcome: "Enough useful options to choose from" },
  { taskType: "brainstorming", prompt: "Explore a new product positioning", model: "Gemini Pro", quality: 5, estimatedTokens: 1920, outcome: "Strong strategic alternatives" }
];

function writeInteraction(item, index = Date.now()) {
  const id = `interaction-${index}-${Math.random().toString(36).slice(2, 7)}`;
  conn.query(`
    MERGE (u:User {id: $userId})
    MERGE (t:TaskType {name: $taskType})
    MERGE (m:Model {name: $model})
    CREATE (i:Interaction {id: $id, prompt: $prompt, estimatedTokens: $estimatedTokens, createdAt: $createdAt, source: $source})
    CREATE (o:Outcome {id: $outcomeId, quality: $quality, note: $outcome})
    CREATE (u)-[:MADE]->(i)
    CREATE (i)-[:FOR_TASK]->(t)
    CREATE (i)-[:USED_MODEL]->(m)
    CREATE (i)-[:HAS_OUTCOME]->(o)
    RETURN i.id AS id
  `, {
    userId: "demo-user", taskType: item.taskType, model: item.model, id,
    prompt: item.prompt, estimatedTokens: item.estimatedTokens,
    createdAt: new Date().toISOString(), source: item.source || "demo",
    outcomeId: `outcome-${id}`, quality: item.quality, outcome: item.outcome
  });
}

function transaction(work) {
  conn.begin();
  try {
    const result = work();
    conn.commit();
    db.checkpoint();
    return result;
  } catch (error) {
    conn.rollback();
    throw error;
  }
}

function seedIfEmpty() {
  const count = conn.query("MATCH (i:Interaction) RETURN count(i) AS count").single().count;
  if (Number(count) > 0) return false;
  transaction(() => demoInteractions.forEach((item, index) => writeInteraction(item, index + 1)));
  return true;
}
const seeded = seedIfEmpty();

function getSummary() {
  const overall = conn.query(`
    MATCH (i:Interaction)-[:FOR_TASK]->(t:TaskType), (i)-[:HAS_OUTCOME]->(o:Outcome)
    RETURN count(i) AS interactions, count(DISTINCT t.name) AS taskCount,
           avg(o.quality) AS avgQuality, sum(i.estimatedTokens) AS estimatedTokens
  `).single();
  const taskRows = conn.query(`
    MATCH (i:Interaction)-[:FOR_TASK]->(t:TaskType)
    RETURN t.name AS taskType, count(i) AS runs ORDER BY runs DESC LIMIT 8
  `).rows;
  const modelRows = conn.query(`
    MATCH (i:Interaction)-[:USED_MODEL]->(m:Model)
    RETURN m.name AS model, count(i) AS runs, avg(i.estimatedTokens) AS avgTokens
    ORDER BY runs DESC LIMIT 8
  `).rows;
  return {
    interactions: Number(overall.interactions || 0),
    taskCount: Number(overall.taskCount || 0),
    avgQuality: Number(overall.avgQuality || 0),
    estimatedTokens: Number(overall.estimatedTokens || 0),
    taskRows, modelRows
  };
}

function getTaskTypes() {
  return conn.query("MATCH (t:TaskType) RETURN t.name AS name ORDER BY name LIMIT 30")
    .rows.map(row => row.name);
}

function getRecommendations(taskType) {
  const rows = conn.query(`
    MATCH (i:Interaction)-[:FOR_TASK]->(t:TaskType {name: $taskType}),
          (i)-[:USED_MODEL]->(m:Model), (i)-[:HAS_OUTCOME]->(o:Outcome)
    WHERE o.quality >= 3
    RETURN m.name AS model, count(i) AS successfulRuns,
           avg(o.quality) AS avgQuality, avg(i.estimatedTokens) AS avgTokens
    ORDER BY avgQuality DESC, avgTokens ASC LIMIT 5
  `, { taskType }).rows;
  if (!rows.length) return {
    taskType, recommendation: null, alternatives: [],
    explanation: "There is not enough connected history for this task yet. Log a few outcomes to build a recommendation."
  };
  const best = rows[0];
  return {
    taskType, recommendation: best.model, alternatives: rows,
    explanation: `${best.model} has the strongest quality history for ${taskType} in this graph (${Number(best.avgQuality).toFixed(1)}/5 average across ${best.successfulRuns} recorded runs). Average estimated request size: ${Math.round(best.avgTokens)} tokens. These are local estimates, not provider-measured usage.`
  };
}

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", database: "Relate", store: "data/ecograph.rl", seededDemoData: seeded });
});
app.get("/api/summary", (_req, res) => {
  try { res.json({ ...getSummary(), taskTypes: getTaskTypes() }); }
  catch (error) { res.status(500).json({ error: error.message }); }
});
app.get("/api/recommendations", (req, res) => {
  const taskType = String(req.query.taskType || "").trim().toLowerCase();
  if (!taskType) return res.status(400).json({ error: "taskType is required" });
  try { res.json(getRecommendations(taskType)); }
  catch (error) { res.status(500).json({ error: error.message }); }
});
app.get("/api/graph", (_req, res) => {
  try {
    const rows = conn.query(`
      MATCH (i:Interaction)-[:FOR_TASK]->(t:TaskType),
            (i)-[:USED_MODEL]->(m:Model), (i)-[:HAS_OUTCOME]->(o:Outcome)
      RETURN i.id AS id, i.prompt AS prompt, i.estimatedTokens AS tokens,
             t.name AS task, m.name AS model, o.quality AS quality, i.source AS source
      ORDER BY i.createdAt DESC LIMIT 40
    `).rows;
    res.json({ rows });
  } catch (error) { res.status(500).json({ error: error.message }); }
});
app.post("/api/interactions", (req, res) => {
  const taskType = String(req.body.taskType || "").trim().toLowerCase();
  const prompt = String(req.body.prompt || "").trim();
  const model = String(req.body.model || "").trim();
  const quality = Number(req.body.quality);
  const estimatedTokens = Number(req.body.estimatedTokens);
  if (!taskType || !prompt || !model) return res.status(400).json({ error: "Task type, prompt and model are required." });
  if (taskType.length > 60 || model.length > 80 || prompt.length > 600) return res.status(400).json({ error: "Task type, model or prompt exceeds the allowed length." });
  if (!Number.isInteger(quality) || quality < 1 || quality > 5) return res.status(400).json({ error: "Quality must be a whole number from 1 to 5." });
  if (!Number.isInteger(estimatedTokens) || estimatedTokens < 1 || estimatedTokens > 100000) return res.status(400).json({ error: "Estimated tokens must be between 1 and 100,000." });
  try {
    transaction(() => writeInteraction({
      taskType, prompt, model, quality, estimatedTokens,
      outcome: String(req.body.outcome || "User-rated result").slice(0, 300), source: "user"
    }));
    res.status(201).json({ saved: true, summary: getSummary(), recommendation: getRecommendations(taskType) });
  } catch (error) { res.status(500).json({ error: error.message }); }
});

app.listen(PORT, () => {
  console.log(`EcoGraph running at http://localhost:${PORT}`);
  console.log(`Relate store: ${path.join(dataDir, "ecograph.rl")}`);
});
