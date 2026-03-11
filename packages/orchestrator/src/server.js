#!/usr/bin/env node
/**
 * Code Intelligence Orchestrator
 * Routes requests, manages exploration, coordinates sub-agents
 */

import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3001;
const CONFIG_PATH = process.env.CONFIG_PATH || path.join(__dirname, '../../..', 'config/models.json');
const REPO_PATH = process.env.REPO_PATH || process.cwd();

// Load model config
let modelConfig = { models: {}, defaultModel: 'local' };
try {
  if (fs.existsSync(CONFIG_PATH)) {
    modelConfig = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
  }
} catch (e) {
  console.warn('Could not load model config:', e.message);
}

const models = modelConfig.models || {};

// Task storage
const tasks = new Map();

// Memory graph client (communicates with MCP server)
class MemoryGraphClient {
  constructor() {
    this.cache = new Map();
  }
  
  async call(tool, args) {
    // For now, use HTTP - in production would use MCP protocol
    // This is a simplified in-process implementation
    const graphPath = path.join(REPO_PATH, '.code-memory', 'graph.json');
    const summariesPath = path.join(REPO_PATH, '.code-memory', 'summaries.json');
    
    let graph = { nodes: {}, edges: [] };
    let summaries = {};
    
    try {
      if (fs.existsSync(graphPath)) graph = JSON.parse(fs.readFileSync(graphPath, 'utf-8'));
      if (fs.existsSync(summariesPath)) summaries = JSON.parse(fs.readFileSync(summariesPath, 'utf-8'));
    } catch (e) {}
    
    switch (tool) {
      case 'check_explored':
        const explored = [];
        const unexplored = [];
        for (const p of args.paths) {
          if (summaries[p] || Object.keys(summaries).some(k => k.startsWith(p))) {
            explored.push(p);
          } else {
            unexplored.push(p);
          }
        }
        return { explored, unexplored };
        
      case 'get_summary':
        return summaries[args.path] || null;
        
      case 'get_stats':
        return {
          nodes: Object.keys(graph.nodes).length,
          edges: graph.edges?.length || 0,
          summaries: Object.keys(summaries).length
        };
        
      case 'add_knowledge':
        // Save to disk
        for (const s of (args.summaries || [])) {
          summaries[s.path] = { summary: s.summary, updatedAt: new Date().toISOString() };
        }
        for (const n of (args.nodes || [])) {
          const id = `${n.type}:${n.data.path || n.data.name}`;
          graph.nodes[id] = { ...n.data, type: n.type };
        }
        for (const e of (args.edges || [])) {
          graph.edges.push(e);
        }
        fs.mkdirSync(path.dirname(graphPath), { recursive: true });
        fs.writeFileSync(graphPath, JSON.stringify(graph, null, 2));
        fs.writeFileSync(summariesPath, JSON.stringify(summaries, null, 2));
        return { success: true };
        
      case 'search_text':
        const query = args.query.toLowerCase();
        const results = [];
        for (const [p, s] of Object.entries(summaries)) {
          if (p.toLowerCase().includes(query) || s.summary?.toLowerCase().includes(query)) {
            results.push({ path: p, ...s });
          }
        }
        return results;
        
      default:
        return null;
    }
  }
}

const memoryGraph = new MemoryGraphClient();

// ============ REQUEST CLASSIFIER ============

function classifyRequest(request, repoContext = {}) {
  const text = request.toLowerCase();
  
  // Determine scope
  let scope = 'medium';
  let complexity = 5;
  
  // Tiny/Small indicators
  const smallIndicators = ['what is', 'where is', 'find', 'show me', 'list', 'get'];
  const largeIndicators = ['refactor', 'redesign', 'architect', 'migrate', 'implement feature', 'add support for'];
  const architecturalIndicators = ['architecture', 'design pattern', 'structure', 'organize', 'best practice'];
  
  if (smallIndicators.some(i => text.includes(i))) {
    scope = 'small';
    complexity = 2;
  }
  if (largeIndicators.some(i => text.includes(i))) {
    scope = 'large';
    complexity = 8;
  }
  if (architecturalIndicators.some(i => text.includes(i))) {
    scope = 'architectural';
    complexity = 9;
  }
  
  // Extract likely areas to explore
  const pathPatterns = text.match(/[\w\-\.\/]+\.(js|ts|py|go|rs|java|cpp|c|rb|php)/gi) || [];
  const dirPatterns = text.match(/(src|lib|app|components|services|utils|api|models|controllers)[\w\/]*/gi) || [];
  const likelyAreas = [...new Set([...pathPatterns, ...dirPatterns])];
  
  // Determine request type
  let type = 'question';
  if (text.includes('add') || text.includes('implement') || text.includes('create')) type = 'feature';
  if (text.includes('fix') || text.includes('bug') || text.includes('error')) type = 'debug';
  if (text.includes('refactor') || text.includes('improve') || text.includes('optimize')) type = 'refactor';
  if (text.includes('explain') || text.includes('how does') || text.includes('understand')) type = 'explore';
  
  return {
    scope,
    type,
    complexity,
    likelyAreas,
    requiresExploration: scope !== 'small' || likelyAreas.length > 0,
    requiresArchitecturalKnowledge: scope === 'architectural' || complexity > 7
  };
}

// ============ MODEL SELECTION ============

function selectModel(taskType, complexity, strategy = 'auto') {
  const available = Object.values(models).filter(m => m.enabled !== false);
  if (available.length === 0) return null;
  
  // Sort by preference
  const sorted = available.sort((a, b) => {
    const tierScore = { free: 0, cheap: 1, medium: 2, expensive: 3 };
    const capScore = { basic: 0, moderate: 1, advanced: 2 };
    
    if (strategy === 'cheapest') return tierScore[a.tier] - tierScore[b.tier];
    if (strategy === 'quality') return capScore[b.capability] - capScore[a.capability];
    if (strategy === 'local-first') {
      if (a.type === 'local' && b.type !== 'local') return -1;
      if (b.type === 'local' && a.type !== 'local') return 1;
    }
    return 0;
  });
  
  // Auto: select based on complexity
  if (strategy === 'auto') {
    if (complexity <= 3) return sorted.find(m => m.capability === 'basic') || sorted[0];
    if (complexity <= 6) return sorted.find(m => m.capability === 'moderate') || sorted[0];
    return sorted.find(m => m.capability === 'advanced') || sorted[0];
  }
  
  return sorted[0];
}

// ============ LLM CALLS ============

import https from 'https';

async function callLLM(model, messages, maxTokens = 500) {
  return new Promise((resolve, reject) => {
    const url = new URL(model.endpoint.replace(/\/$/, '') + '/chat/completions');
    const httpModule = url.protocol === 'https:' ? https : http;
    
    const headers = { 'Content-Type': 'application/json' };
    if (model.apiKey) headers['Authorization'] = `Bearer ${model.apiKey}`;
    
    const req = http.request(url, { method: 'POST', headers, timeout: 120000 }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const response = JSON.parse(data);
          resolve(response.choices?.[0]?.message?.content || '');
        } catch (e) {
          reject(e);
        }
      });
    });
    
    req.on('error', reject);
    req.write(JSON.stringify({ model: model.model, messages, max_tokens: maxTokens }));
    req.end();
  });
}

// ============ EXPLORATION ============

async function scanDirectory(dirPath, depth = 2) {
  const results = [];
  
  function scan(p, d) {
    if (d > depth) return;
    try {
      const entries = fs.readdirSync(p, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        
        const fullPath = path.join(p, entry.name);
        const relativePath = path.relative(REPO_PATH, fullPath);
        
        if (entry.isDirectory()) {
          results.push({ type: 'directory', path: relativePath });
          scan(fullPath, d + 1);
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name);
          if (['.js', '.ts', '.py', '.go', '.rs', '.java', '.rb', '.php', '.c', '.cpp', '.h'].includes(ext)) {
            const stat = fs.statSync(fullPath);
            results.push({ 
              type: 'file', 
              path: relativePath, 
              size: stat.size,
              language: ext.slice(1)
            });
          }
        }
      }
    } catch (e) {}
  }
  
  scan(dirPath, 0);
  return results;
}

async function readFileContent(filePath, maxLines = 200) {
  try {
    const fullPath = path.join(REPO_PATH, filePath);
    const content = fs.readFileSync(fullPath, 'utf-8');
    const lines = content.split('\n');
    if (lines.length > maxLines) {
      return lines.slice(0, maxLines).join('\n') + `\n... (${lines.length - maxLines} more lines)`;
    }
    return content;
  } catch (e) {
    return null;
  }
}

async function exploreArea(area, model, context = '') {
  const files = await scanDirectory(path.join(REPO_PATH, area), 1);
  const codeFiles = files.filter(f => f.type === 'file').slice(0, 5);
  
  const summaries = [];
  
  for (const file of codeFiles) {
    const content = await readFileContent(file.path);
    if (!content) continue;
    
    try {
      const summary = await callLLM(model, [{
        role: 'user',
        content: `Summarize this ${file.language} file concisely (2-3 sentences). What is its purpose?

File: ${file.path}

\`\`\`${file.language}
${content.slice(0, 3000)}
\`\`\`

Summary:`
      }], 150);
      
      summaries.push({
        path: file.path,
        summary: summary.trim(),
        language: file.language,
        size: file.size
      });
    } catch (e) {
      console.error(`Error summarizing ${file.path}:`, e.message);
    }
  }
  
  return {
    area,
    files: files.length,
    summaries
  };
}

// ============ ORCHESTRATION ============

async function handleRequest(request, strategy = 'auto') {
  const taskId = `task-${Date.now()}`;
  const startTime = Date.now();
  
  // 1. Classify request
  const classification = classifyRequest(request);
  console.log('Classification:', classification);
  
  const task = {
    id: taskId,
    request,
    classification,
    strategy,
    steps: [],
    status: 'running',
    startTime
  };
  tasks.set(taskId, task);
  
  try {
    // 2. Check memory graph for cached knowledge
    let cachedContext = [];
    if (classification.likelyAreas.length > 0) {
      const memoryStatus = await memoryGraph.call('check_explored', {
        paths: classification.likelyAreas
      });
      
      task.steps.push({
        type: 'cache_check',
        explored: memoryStatus.explored,
        unexplored: memoryStatus.unexplored
      });
      
      // Load cached summaries
      for (const p of memoryStatus.explored) {
        const summary = await memoryGraph.call('get_summary', { path: p });
        if (summary) cachedContext.push({ path: p, ...summary });
      }
      
      classification.likelyAreas = memoryStatus.unexplored;
    }
    
    // 3. If simple request with cached context, answer directly
    if (!classification.requiresExploration && cachedContext.length > 0) {
      const answerModel = selectModel('answer', classification.complexity, strategy);
      
      const answer = await callLLM(answerModel, [{
        role: 'user',
        content: `Context from codebase:
${cachedContext.map(c => `${c.path}: ${c.summary}`).join('\n')}

Question: ${request}

Answer concisely:`
      }], 500);
      
      task.steps.push({ type: 'direct_answer', model: answerModel.id });
      task.result = answer;
      task.status = 'complete';
      task.elapsed = Date.now() - startTime;
      
      return task;
    }
    
    // 4. For complex requests, plan exploration
    if (classification.requiresExploration) {
      // Scan repo if no specific areas
      if (classification.likelyAreas.length === 0) {
        const repoStructure = await scanDirectory(REPO_PATH, 1);
        const dirs = repoStructure.filter(f => f.type === 'directory').map(d => d.path);
        classification.likelyAreas = dirs.slice(0, 5);
      }
      
      task.steps.push({
        type: 'exploration_plan',
        areas: classification.likelyAreas
      });
      
      // 5. Select model for exploration
      const explorerModel = selectModel('explore', 3, 'cheapest'); // Use cheap model for exploration
      
      // 6. Explore each area (can be parallelized)
      const explorationResults = [];
      
      for (const area of classification.likelyAreas) {
        task.steps.push({ type: 'exploring', area, model: explorerModel?.id });
        
        const result = await exploreArea(area, explorerModel);
        explorationResults.push(result);
        
        // Save to memory graph
        await memoryGraph.call('add_knowledge', {
          summaries: result.summaries,
          nodes: result.summaries.map(s => ({
            type: 'File',
            data: { path: s.path, summary: s.summary, language: s.language }
          }))
        });
      }
      
      task.steps.push({
        type: 'exploration_complete',
        results: explorationResults.map(r => ({ area: r.area, files: r.files }))
      });
      
      // 7. Synthesize answer with full context
      const allSummaries = [...cachedContext, ...explorationResults.flatMap(r => r.summaries)];
      const synthModel = selectModel('synthesize', classification.complexity, strategy);
      
      const answer = await callLLM(synthModel, [{
        role: 'user',
        content: `Based on exploration of the codebase:

${allSummaries.map(s => `**${s.path}**: ${s.summary}`).join('\n\n')}

User request: ${request}

Provide a comprehensive response:`
      }], 1000);
      
      task.steps.push({ type: 'synthesis', model: synthModel?.id });
      task.result = answer;
    }
    
    task.status = 'complete';
    task.elapsed = Date.now() - startTime;
    
  } catch (error) {
    task.status = 'error';
    task.error = error.message;
    task.elapsed = Date.now() - startTime;
  }
  
  return task;
}

// ============ HTTP SERVER ============

const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json' };

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  
  const url = req.url.split('?')[0];
  
  // API: Health
  if (url === '/api/health') {
    const stats = await memoryGraph.call('get_stats', {});
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', models: Object.keys(models).length, memory: stats }));
    return;
  }
  
  // API: Process request
  if (url === '/api/ask' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      try {
        const { request, strategy } = JSON.parse(body);
        const result = await handleRequest(request, strategy || 'auto');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }
  
  // API: Get task
  if (url.startsWith('/api/task/')) {
    const taskId = url.split('/').pop();
    const task = tasks.get(taskId);
    res.writeHead(task ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(task || { error: 'Not found' }));
    return;
  }
  
  // API: Memory stats
  if (url === '/api/memory/stats') {
    const stats = await memoryGraph.call('get_stats', {});
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(stats));
    return;
  }
  
  // API: Search memory
  if (url === '/api/memory/search' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      const { query } = JSON.parse(body);
      const results = await memoryGraph.call('search_text', { query });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(results));
    });
    return;
  }
  
  // Static files
  let filePath = url === '/' ? '/index.html' : url;
  const fullPath = path.join(__dirname, '../public', filePath);
  
  fs.readFile(fullPath, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fullPath)] || 'text/plain' });
    res.end(data);
  });
});

server.listen(PORT, () => {
  console.log(`
╔════════════════════════════════════════════════════╗
║       🧠 Code Intelligence Orchestrator            ║
╠════════════════════════════════════════════════════╣
║  Server: http://localhost:${PORT}                     ║
║  Repo:   ${REPO_PATH.slice(0, 35).padEnd(35)}     ║
║  Models: ${Object.keys(models).length.toString().padEnd(35)}     ║
╚════════════════════════════════════════════════════╝
  `);
});
