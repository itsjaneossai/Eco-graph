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
  return id;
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

// Remove synthetic prototype rows from earlier versions. Real user records are preserved.
conn.query("MATCH (i:Interaction {source: 'demo'})-[:HAS_OUTCOME]->(o:Outcome) DETACH DELETE i, o");
const seeded = false;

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
  res.json({ status: "ok", database: "Relate", store: "data/ecograph.rl", seededDemoData: false });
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
  if (!["gemini", "openai", "groq", "openrouter", "sambanova", "cerebras", "mistral", "together"].includes(provider)) return res.status(400).json({ error: "Choose a supported AI provider." });
  if (!apiKey || apiKey.length > 500) return res.status(400).json({ error: "Enter a valid provider API key." });
  if (!model || model.length > 100 || !prompt || prompt.length > 12000 || !taskType || taskType.length > 60) {
    return res.status(400).json({ error: "Model, task category and a prompt (up to 12,000 characters) are required." });
  }

  const responseStyles = {
    balanced: "Give a clear, well-structured answer with enough explanation to be useful.",
    concise: "Be concise and direct. Prioritize the answer and omit unnecessary background.",
    detailed: "Explain thoroughly with context, reasoning, examples and important caveats.",
    steps: "Present the solution as clear, numbered steps in the order they should be followed.",
    code: "For programming tasks, present working code first, then explain it and include useful tests. For non-code tasks, use a practical answer-first structure.",
    creative: "Explore original ideas and alternatives while staying relevant and practical."
  };
  const responseStyle = String(req.body.responseStyle || "balanced");
  if (!Object.hasOwn(responseStyles, responseStyle)) return res.status(400).json({ error: "Choose a valid response style." });
  const executionPrompt = prompt + "\\n\\nResponse preference: " + responseStyles[responseStyle];

  try {
    let reply = "";
    let usage;
    let actualModel = model;

    if (provider === "gemini") {
      const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" +
        encodeURIComponent(model) + ":generateContent", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({ contents: [{ parts: [{ text: executionPrompt }] }] }),
        signal: AbortSignal.timeout(150000)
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
    } else if (provider === "openai") {
      const response = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + apiKey },
        body: JSON.stringify({ model, input: executionPrompt, store: false }),
        signal: AbortSignal.timeout(90000)
      });
      const data = await response.json();
      if (!response.ok) return res.status(response.status >= 500 ? 502 : response.status).json({
        error: data.error?.message || "OpenAI could not complete the request. Check the API key and API billing."
      });
      reply = extractOpenAIText(data);
      usage = {
        inputTokens: Number(data.usage?.input_tokens || 0),
        outputTokens: Number(data.usage?.output_tokens || 0),
        totalTokens: Number(data.usage?.total_tokens || 0)
      };
      actualModel = data.model || model;
    } else {
      const baseUrls = {
        groq: "https://api.groq.com/openai/v1",
        openrouter: "https://openrouter.ai/api/v1",
        sambanova: "https://api.sambanova.ai/v1",
        cerebras: "https://api.cerebras.ai/v1",
        mistral: "https://api.mistral.ai/v1",
        together: "https://api.together.xyz/v1"
      };
      const response = await fetch(baseUrls[provider] + "/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + apiKey,
          ...(provider === "openrouter" ? { "HTTP-Referer": "http://localhost:3030", "X-Title": "EcoGraph" } : {})
        },
        body: JSON.stringify({ model, messages: [{ role: "user", content: executionPrompt }] }),
        signal: AbortSignal.timeout(120000)
      });
      const data = await response.json();
      if (!response.ok) return res.status(response.status >= 500 ? 502 : response.status).json({
        error: data.error?.message || provider + " could not complete the request. Check the key, model access, rate limits and billing."
      });
      reply = data.choices?.[0]?.message?.content || "";
      usage = {
        inputTokens: Number(data.usage?.prompt_tokens || data.usage?.input_tokens || 0),
        outputTokens: Number(data.usage?.completion_tokens || data.usage?.output_tokens || 0),
        totalTokens: Number(data.usage?.total_tokens || 0)
      };
      actualModel = data.model || model;
    }

    if (!usage.totalTokens) {
      return res.status(502).json({ error: "The provider returned a response without token usage metadata. No measured-usage record was saved." });
    }

    const interactionId = transaction(() => writeInteraction({
      taskType, prompt, model: actualModel, quality: null,
      inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
      totalTokens: usage.totalTokens, tokenSource: "provider",
      outcome: "Provider response captured; awaiting user rating",
      source: provider
    }));
    res.json({
      reply, provider, model: actualModel, usage,
      interactionId,
      summary: getSummary(), recommendation: getRecommendations(taskType)
    });
  } catch (error) {
    const message = error.name === "TimeoutError" ? "The provider did not respond within 150 seconds. No usage was saved. Check your internet connection, API access and model ID, then retry." : "The request could not reach the provider: " + String(error.cause?.code || error.code || error.message || "unknown network error") + ". No usage was saved.";
    res.status(502).json({ error: message, diagnostic: { name: error.name || "Error", code: error.cause?.code || error.code || null } });
  }
});

app.post("/api/interactions/:id/rate", (req, res) => {
  const quality = Number(req.body.quality);
  if (!Number.isInteger(quality) || quality < 1 || quality > 5) {
    return res.status(400).json({ error: "Choose a quality rating from 1 to 5." });
  }
  try {
    const result = conn.query(
      "MATCH (i:Interaction {id: $id})-[:HAS_OUTCOME]->(o:Outcome) " +
      "SET o.quality = $quality, o.note = $note RETURN i.id AS id",
      { id: req.params.id, quality, note: "User-rated result: " + quality + "/5" }
    );
    if (!result.rows.length) return res.status(404).json({ error: "The saved interaction could not be found." });
    db.checkpoint();
    res.json({ saved: true, summary: getSummary() });
  } catch (error) { res.status(500).json({ error: error.message }); }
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