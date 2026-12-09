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
  { taskType: "summarization", prompt: "Summarise a long project brief into key actions", model: "Gemini Flash", quality: 5, estimatedTokens: 720, tokenSource: "estimate", outcome: "Clear action list with no follow-up needed" },
  { taskType: "summarization", prompt: "Condense meeting notes into decisions and owners", model: "Gemini Flash", quality: 4, estimatedTokens: 610, tokenSource: "estimate", outcome: "Useful summary; one detail needed clarification" },
  { taskType: "summarization", prompt: "Summarise a research article", model: "Gemini Pro", quality: 5, estimatedTokens: 1680, tokenSource: "estimate", outcome: "High detail, more than the task required" },
  { taskType: "coding", prompt: "Explain a JavaScript error and suggest a fix", model: "Gemini Flash", quality: 4, estimatedTokens: 940, tokenSource: "estimate", outcome: "Correct fix with one refinement" },
  { taskType: "coding", prompt: "Review a complex React state bug", model: "Gemini Pro", quality: 5, estimatedTokens: 2140, tokenSource: "estimate", outcome: "Resolved a multi-step issue" },
  { taskType: "brainstorming", prompt: "Generate names for a small product feature", model: "Gemini Flash", quality: 4, estimatedTokens: 520, tokenSource: "estimate", outcome: "Enough useful options to choose from" },
  { taskType: "brainstorming", prompt: "Explore a new product positioning", model: "Gemini Pro", quality: 5, estimatedTokens: 1920, tokenSource: "estimate", outcome: "Strong strategic alternatives" }
];

function writeInteraction(item, index = Date.now()) {
  const id = "interaction-" + index + "-" + Math.random().toString(36).slice(2, 7);
  conn.query(
    "MERGE (u:User {id: $userId}) " +
    "MERGE (t:TaskType {name: $taskType}) " +
    "MERGE (m:Model {name: $model}) " +
    "CREATE (i:Interaction {id: $id, prompt: $prompt, estimatedTokens: $estimatedTokens, inputTokens: $inputTokens, outputTokens: $outputTokens, totalTokens: $totalTokens, tokenSource: $tokenSource, createdAt: $createdAt, source: $source}) " +
    "CREATE (o:Outcome {id: $outcomeId, quality: $quality, note: $outcome}) " +
    "CREATE (u)-[:MADE]->(i) CREATE (i)-[:FOR_TASK]->(t) " +
    "CREATE (i)-[:USED_MODEL]->(m) CREATE (i)-[:HAS_OUTCOME]->(o) RETURN i.id AS id",
    {
      userId: "demo-user", taskType: item.taskType, model: item.model, id,
      prompt: item.prompt, estimatedTokens: item.estimatedTokens ?? null,
      inputTokens: item.inputTokens ?? null, outputTokens: item.outputTokens ?? null,
      totalTokens: item.totalTokens ?? null, tokenSource: item.tokenSource || "estimate",
      createdAt: new Date().toISOString(), source: item.source || "manual",
      outcomeId: "outcome-" + id, quality: item.quality, outcome: item.outcome
    }
  );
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
  transaction(() => demoInteractions.forEach((item, index) => writeInteraction({ ...item, source: "demo" }, index + 1)));
  return true;
}
// Backfill the token-source label for interactions created by the earlier prototype.
conn.query(
  "MATCH (i:Interaction) WHERE i.tokenSource IS NULL " +
  "SET i.tokenSource = CASE WHEN i.estimatedTokens IS NOT NULL THEN 'estimate' ELSE 'not-provided' END"
);
const seeded = seedIfEmpty();

function getSummary() {
  const overall = conn.query(
    "MATCH (i:Interaction)-[:FOR_TASK]->(t:TaskType), (i)-[:HAS_OUTCOME]->(o:Outcome) " +
    "RETURN count(i) AS interactions, count(DISTINCT t.name) AS taskCount, avg(o.quality) AS avgQuality, " +
    "sum(i.estimatedTokens) AS estimatedTokens, sum(i.totalTokens) AS measuredTokens"
  ).single();
  const taskRows = conn.query(
    "MATCH (i:Interaction)-[:FOR_TASK]->(t:TaskType) " +
    "RETURN t.name AS taskType, count(i) AS runs ORDER BY runs DESC LIMIT 8"
  ).rows;
  const modelRows = conn.query(
    "MATCH (i:Interaction)-[:USED_MODEL]->(m:Model) " +
    "RETURN m.name AS model, count(i) AS runs ORDER BY runs DESC LIMIT 8"
  ).rows;
  return {
    interactions: Number(overall.interactions || 0),
    taskCount: Number(overall.taskCount || 0),
    avgQuality: Number(overall.avgQuality || 0),
    estimatedTokens: Number(overall.estimatedTokens || 0),
    measuredTokens: Number(overall.measuredTokens || 0),
    taskRows, modelRows
  };
}

function getTaskTypes() {
  return conn.query("MATCH (t:TaskType) RETURN t.name AS name ORDER BY name LIMIT 30")
    .rows.map(row => row.name);
}

function getRecommendations(taskType) {
  const rows = conn.query(
    "MATCH (i:Interaction)-[:FOR_TASK]->(t:TaskType {name: $taskType}), " +
    "(i)-[:USED_MODEL]->(m:Model), (i)-[:HAS_OUTCOME]->(o:Outcome) " +
    "WHERE o.quality >= 3 " +
    "RETURN m.name AS model, count(i) AS successfulRuns, avg(o.quality) AS avgQuality " +
    "ORDER BY avgQuality DESC, successfulRuns DESC LIMIT 5",
    { taskType }
  ).rows;
  if (!rows.length) return {
    taskType, recommendation: null, alternatives: [],
    explanation: "There is not enough connected history for this task yet. Record a few outcomes to build a recommendation."
  };
  const best = rows[0];
  return {
    taskType, recommendation: best.model, alternatives: rows,
    explanation: best.model + " has the strongest quality history for " + taskType +
      " in this graph (" + Number(best.avgQuality).toFixed(1) + "/5 average across " +
      best.successfulRuns + " recorded runs). Recommendations are based on your recorded outcomes, not a universal model ranking."
  };
}

function extractOpenAIText(data) {
  return (data.output || []).flatMap(item => item.content || [])
    .filter(part => part.type === "output_text" && typeof part.text === "string")
    .map(part => part.text).join("\n");
}

app.post("/api/agent/plan", (req, res) => {
  const taskType = String(req.body.taskType || "").trim().toLowerCase();
  const goal = String(req.body.goal || "").trim();
  if (!taskType || taskType.length > 60 || !goal || goal.length > 12000) {
    return res.status(400).json({ error: "Describe your task and choose a task category." });
  }
  try {
    const history = getRecommendations(taskType);
    const hasEvidence = Boolean(history.recommendation);
    const runs = hasEvidence ? Number(history.alternatives[0].successfulRuns || 0) : 0;
    const avgQuality = hasEvidence ? Number(history.alternatives[0].avgQuality || 0) : 0;
    res.json({
      goal, taskType,
      suggestedHistoricalModel: history.recommendation,
      evidenceRuns: runs,
      averageQuality: avgQuality,
      confidence: !hasEvidence ? "low" : runs >= 4 ? "strong" : runs >= 2 ? "moderate" : "early",
      reasoning: hasEvidence
        ? history.explanation
        : "This graph does not have enough recorded outcomes for this task yet. EcoGraph will use the provider and model you select, then learn from your rating.",
      steps: [
        "Use your task description as the execution brief.",
        hasEvidence ? "Compare the best-performing model in your history with the provider model selected for this run. EcoGraph will not switch models without your approval." : "Run a first attempt and establish a baseline in your graph.",
        "Review the response and rate its usefulness so the graph can learn."
      ],
      requiresApproval: true
    });
  } catch (error) { res.status(500).json({ error: error.message }); }
});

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
    const rows = conn.query(
      "MATCH (i:Interaction)-[:FOR_TASK]->(t:TaskType), (i)-[:USED_MODEL]->(m:Model), (i)-[:HAS_OUTCOME]->(o:Outcome) " +
      "RETURN i.id AS id, i.prompt AS prompt, i.estimatedTokens AS estimatedTokens, " +
      "i.inputTokens AS inputTokens, i.outputTokens AS outputTokens, i.totalTokens AS totalTokens, " +
      "i.tokenSource AS tokenSource, t.name AS task, m.name AS model, o.quality AS quality, i.source AS source " +
      "ORDER BY i.createdAt DESC LIMIT 40"
    ).rows;
    res.json({ rows });
  } catch (error) { res.status(500).json({ error: error.message }); }
});

app.post("/api/ai/run", async (req, res) => {
  const provider = String(req.body.provider || "").trim().toLowerCase();
  const apiKey = String(req.body.apiKey || "").trim();
  const model = String(req.body.model || "").trim();
  const prompt = String(req.body.prompt || "").trim();
  const taskType = String(req.body.taskType || "").trim().toLowerCase();
  const quality = Number(req.body.quality || 4);

  if (!["gemini", "openai"].includes(provider)) return res.status(400).json({ error: "Choose Gemini or OpenAI." });
  if (!apiKey || apiKey.length > 500) return res.status(400).json({ error: "Enter a valid provider API key." });
  if (!model || model.length > 100 || !prompt || prompt.length > 12000 || !taskType || taskType.length > 60) {
    return res.status(400).json({ error: "Model, task category and a prompt (up to 12,000 characters) are required." });
  }
  if (!Number.isInteger(quality) || quality < 1 || quality > 5) return res.status(400).json({ error: "Choose a quality rating from 1 to 5." });

  try {
    let reply = "";
    let usage;
    let actualModel = model;

    if (provider === "gemini") {
      const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" +
        encodeURIComponent(model) + ":generateContent", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
        signal: AbortSignal.timeout(90000)
      });
      const data = await response.json();
      if (!response.ok) return res.status(response.status >= 500 ? 502 : response.status).json({
        error: data.error?.message || "Gemini could not complete the request. Check the API key, model and API access."
      });
      reply = (data.candidates || []).flatMap(candidate => candidate.content?.parts || [])
        .map(part => part.text || "").join("\n");
      const meta = data.usageMetadata || {};
      usage = {
        inputTokens: Number(meta.promptTokenCount || 0),
        outputTokens: Number(meta.candidatesTokenCount || 0),
        totalTokens: Number(meta.totalTokenCount || 0)
      };
      actualModel = data.modelVersion || model;
    } else {
      const response = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + apiKey },
        body: JSON.stringify({ model, input: prompt, store: false }),
        signal: AbortSignal.timeout(90000)
      });
      const data = await response.json();
      if (!response.ok) return res.status(response.status >= 500 ? 502 : response.status).json({
        error: data.error?.message || "OpenAI could not complete the request. Check the API key, model and API access."
      });
      reply = extractOpenAIText(data);
      usage = {
        inputTokens: Number(data.usage?.input_tokens || 0),
        outputTokens: Number(data.usage?.output_tokens || 0),
        totalTokens: Number(data.usage?.total_tokens || 0)
      };
      actualModel = data.model || model;
    }

    if (!usage.totalTokens) {
      return res.status(502).json({ error: "The provider returned a response without token usage metadata. No measured-usage record was saved." });
    }

    transaction(() => writeInteraction({
      taskType, prompt, model: actualModel, quality,
      inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
      totalTokens: usage.totalTokens, tokenSource: "provider",
      outcome: "Provider response captured; user-rated " + quality + "/5",
      source: provider
    }));
    res.json({
      reply, provider, model: actualModel, usage,
      summary: getSummary(), recommendation: getRecommendations(taskType)
    });
  } catch (error) {
    const message = error.name === "TimeoutError" ? "The provider request timed out. Try again." : "The AI request failed. Check your connection and provider settings.";
    res.status(502).json({ error: message });
  }
});

app.post("/api/interactions", (req, res) => {
  const taskType = String(req.body.taskType || "").trim().toLowerCase();
  const prompt = String(req.body.prompt || "").trim();
  const model = String(req.body.model || "").trim();
  const quality = Number(req.body.quality);
  const rawTokens = req.body.estimatedTokens;
  const estimatedTokens = rawTokens === "" || rawTokens === null || rawTokens === undefined ? null : Number(rawTokens);

  if (!taskType || !prompt || !model) return res.status(400).json({ error: "Task type, description and model are required." });
  if (taskType.length > 60 || model.length > 100 || prompt.length > 600) return res.status(400).json({ error: "Task type, model or description exceeds the allowed length." });
  if (!Number.isInteger(quality) || quality < 1 || quality > 5) return res.status(400).json({ error: "Quality must be a whole number from 1 to 5." });
  if (estimatedTokens !== null && (!Number.isInteger(estimatedTokens) || estimatedTokens < 1 || estimatedTokens > 100000)) {
    return res.status(400).json({ error: "If supplied, estimated tokens must be between 1 and 100,000." });
  }
  try {
    transaction(() => writeInteraction({
      taskType, prompt, model, quality, estimatedTokens,
      tokenSource: estimatedTokens === null ? "not-provided" : "estimate",
      outcome: String(req.body.outcome || "User-rated result").slice(0, 300), source: "manual"
    }));
    res.status(201).json({ saved: true, summary: getSummary(), recommendation: getRecommendations(taskType) });
  } catch (error) { res.status(500).json({ error: error.message }); }
});

app.listen(PORT, () => {
  console.log("EcoGraph running at http://localhost:" + PORT);
  console.log("Relate store: " + path.join(dataDir, "ecograph.rl"));
});