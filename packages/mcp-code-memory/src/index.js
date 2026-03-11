#!/usr/bin/env node
/**
 * MCP Code Memory Server
 * Persistent knowledge graph for codebase understanding
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

// Graph storage
class CodeMemoryGraph {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.graphPath = path.join(dataDir, 'graph.json');
    this.summariesPath = path.join(dataDir, 'summaries.json');
    this.embeddingsPath = path.join(dataDir, 'embeddings.json');
    
    this.graph = { nodes: {}, edges: [] };
    this.summaries = {};
    this.embeddings = {};
    
    this.load();
  }
  
  load() {
    try {
      if (fs.existsSync(this.graphPath)) {
        this.graph = JSON.parse(fs.readFileSync(this.graphPath, 'utf-8'));
      }
      if (fs.existsSync(this.summariesPath)) {
        this.summaries = JSON.parse(fs.readFileSync(this.summariesPath, 'utf-8'));
      }
      if (fs.existsSync(this.embeddingsPath)) {
        this.embeddings = JSON.parse(fs.readFileSync(this.embeddingsPath, 'utf-8'));
      }
    } catch (e) {
      console.error('Error loading graph:', e.message);
    }
  }
  
  save() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(this.graphPath, JSON.stringify(this.graph, null, 2));
    fs.writeFileSync(this.summariesPath, JSON.stringify(this.summaries, null, 2));
    fs.writeFileSync(this.embeddingsPath, JSON.stringify(this.embeddings, null, 2));
  }
  
  // Generate node ID
  nodeId(type, identifier) {
    return `${type}:${crypto.createHash('md5').update(identifier).digest('hex').slice(0, 12)}`;
  }
  
  // Add or update a node
  addNode(type, data) {
    const id = data.id || this.nodeId(type, data.path || data.name);
    this.graph.nodes[id] = {
      id,
      type,
      ...data,
      updatedAt: new Date().toISOString()
    };
    this.save();
    return id;
  }
  
  // Get a node by ID
  getNode(id) {
    return this.graph.nodes[id] || null;
  }
  
  // Query nodes by type and filters
  queryNodes(type, filters = {}) {
    return Object.values(this.graph.nodes).filter(node => {
      if (type && node.type !== type) return false;
      
      for (const [key, value] of Object.entries(filters)) {
        if (key === 'path_contains' && node.path) {
          if (!node.path.includes(value)) return false;
        } else if (key === 'name_contains' && node.name) {
          if (!node.name.toLowerCase().includes(value.toLowerCase())) return false;
        } else if (key === 'has_summary') {
          if (value && !node.summary) return false;
        } else if (node[key] !== value) {
          return false;
        }
      }
      return true;
    });
  }
  
  // Add an edge
  addEdge(fromId, toId, type, metadata = {}) {
    // Remove existing edge if present
    this.graph.edges = this.graph.edges.filter(
      e => !(e.from === fromId && e.to === toId && e.type === type)
    );
    
    this.graph.edges.push({
      from: fromId,
      to: toId,
      type,
      ...metadata,
      createdAt: new Date().toISOString()
    });
    this.save();
  }
  
  // Get related nodes
  getRelated(nodeId, edgeType = null, direction = 'both') {
    const related = [];
    
    for (const edge of this.graph.edges) {
      if (edgeType && edge.type !== edgeType) continue;
      
      if ((direction === 'out' || direction === 'both') && edge.from === nodeId) {
        const node = this.graph.nodes[edge.to];
        if (node) related.push({ node, edge, direction: 'out' });
      }
      
      if ((direction === 'in' || direction === 'both') && edge.to === nodeId) {
        const node = this.graph.nodes[edge.from];
        if (node) related.push({ node, edge, direction: 'in' });
      }
    }
    
    return related;
  }
  
  // Check which paths are explored
  checkExplored(paths) {
    const explored = [];
    const unexplored = [];
    
    for (const p of paths) {
      const nodes = this.queryNodes('File', { path_contains: p });
      if (nodes.length > 0 && nodes.some(n => n.summary)) {
        explored.push(p);
      } else {
        unexplored.push(p);
      }
    }
    
    return { explored, unexplored };
  }
  
  // Add/update summary
  addSummary(path, summary, metadata = {}) {
    this.summaries[path] = {
      summary,
      ...metadata,
      updatedAt: new Date().toISOString()
    };
    this.save();
  }
  
  // Get summary
  getSummary(path) {
    // Exact match
    if (this.summaries[path]) return this.summaries[path];
    
    // Partial match (for directories)
    const matches = Object.entries(this.summaries)
      .filter(([p]) => p.startsWith(path) || path.startsWith(p))
      .map(([p, s]) => ({ path: p, ...s }));
    
    return matches.length > 0 ? matches : null;
  }
  
  // Store embedding
  addEmbedding(nodeId, embedding, text) {
    this.embeddings[nodeId] = { embedding, text, updatedAt: new Date().toISOString() };
    this.save();
  }
  
  // Simple cosine similarity search (for semantic search)
  searchSemantic(queryEmbedding, topK = 5, filterType = null) {
    const results = [];
    
    for (const [nodeId, data] of Object.entries(this.embeddings)) {
      if (filterType) {
        const node = this.graph.nodes[nodeId];
        if (!node || node.type !== filterType) continue;
      }
      
      const similarity = this.cosineSimilarity(queryEmbedding, data.embedding);
      results.push({ nodeId, similarity, text: data.text });
    }
    
    return results
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, topK);
  }
  
  cosineSimilarity(a, b) {
    if (!a || !b || a.length !== b.length) return 0;
    let dotProduct = 0, normA = 0, normB = 0;
    for (let i = 0; i < a.length; i++) {
      dotProduct += a[i] * b[i];
      normA += a[i] * a[i];
      normB += b[i] * b[i];
    }
    return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
  }
  
  // Bulk add knowledge
  addKnowledge({ nodes = [], edges = [], summaries = [] }) {
    const addedNodes = [];
    
    for (const node of nodes) {
      const id = this.addNode(node.type, node.data);
      addedNodes.push(id);
    }
    
    for (const edge of edges) {
      this.addEdge(edge.from, edge.to, edge.type, edge.metadata);
    }
    
    for (const s of summaries) {
      this.addSummary(s.path, s.summary, s.metadata);
    }
    
    return { addedNodes: addedNodes.length, addedEdges: edges.length, addedSummaries: summaries.length };
  }
  
  // Get stats
  getStats() {
    const nodesByType = {};
    for (const node of Object.values(this.graph.nodes)) {
      nodesByType[node.type] = (nodesByType[node.type] || 0) + 1;
    }
    
    const edgesByType = {};
    for (const edge of this.graph.edges) {
      edgesByType[edge.type] = (edgesByType[edge.type] || 0) + 1;
    }
    
    return {
      totalNodes: Object.keys(this.graph.nodes).length,
      totalEdges: this.graph.edges.length,
      totalSummaries: Object.keys(this.summaries).length,
      totalEmbeddings: Object.keys(this.embeddings).length,
      nodesByType,
      edgesByType
    };
  }
}

// MCP Server
const DATA_DIR = process.env.CODE_MEMORY_DIR || './.code-memory';
const graph = new CodeMemoryGraph(DATA_DIR);

const server = new Server(
  { name: 'mcp-code-memory', version: '1.0.0' },
  { capabilities: { tools: {} } }
);

// Define tools
const TOOLS = [
  {
    name: 'query_nodes',
    description: 'Query nodes in the code memory graph by type and filters',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['File', 'Function', 'Class', 'Module', 'Package'], description: 'Node type to query' },
        filters: { 
          type: 'object',
          properties: {
            path_contains: { type: 'string' },
            name_contains: { type: 'string' },
            language: { type: 'string' },
            has_summary: { type: 'boolean' }
          }
        }
      }
    }
  },
  {
    name: 'get_node',
    description: 'Get a specific node by ID',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Node ID' }
      },
      required: ['id']
    }
  },
  {
    name: 'get_related',
    description: 'Get nodes related to a given node (imports, calls, contains, etc)',
    inputSchema: {
      type: 'object',
      properties: {
        node_id: { type: 'string', description: 'Source node ID' },
        edge_type: { type: 'string', enum: ['IMPORTS', 'CALLS', 'CONTAINS', 'DEPENDS_ON', 'EXPORTS', 'EXTENDS'] },
        direction: { type: 'string', enum: ['in', 'out', 'both'], default: 'both' }
      },
      required: ['node_id']
    }
  },
  {
    name: 'check_explored',
    description: 'Check which file paths have already been explored and cached',
    inputSchema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, description: 'File or directory paths to check' }
      },
      required: ['paths']
    }
  },
  {
    name: 'get_summary',
    description: 'Get cached summary for a file or directory path',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File or directory path' }
      },
      required: ['path']
    }
  },
  {
    name: 'add_node',
    description: 'Add a new node to the graph',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['File', 'Function', 'Class', 'Module', 'Package'] },
        data: { 
          type: 'object',
          properties: {
            path: { type: 'string' },
            name: { type: 'string' },
            language: { type: 'string' },
            summary: { type: 'string' },
            signature: { type: 'string' },
            hash: { type: 'string' }
          }
        }
      },
      required: ['type', 'data']
    }
  },
  {
    name: 'add_edge',
    description: 'Add a relationship edge between two nodes',
    inputSchema: {
      type: 'object',
      properties: {
        from_id: { type: 'string' },
        to_id: { type: 'string' },
        type: { type: 'string', enum: ['IMPORTS', 'CALLS', 'CONTAINS', 'DEPENDS_ON', 'EXPORTS', 'EXTENDS'] }
      },
      required: ['from_id', 'to_id', 'type']
    }
  },
  {
    name: 'add_summary',
    description: 'Add or update a summary for a path',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        summary: { type: 'string' },
        metadata: { type: 'object' }
      },
      required: ['path', 'summary']
    }
  },
  {
    name: 'add_knowledge',
    description: 'Bulk add nodes, edges, and summaries from exploration',
    inputSchema: {
      type: 'object',
      properties: {
        nodes: { type: 'array', items: { type: 'object' } },
        edges: { type: 'array', items: { type: 'object' } },
        summaries: { type: 'array', items: { type: 'object' } }
      }
    }
  },
  {
    name: 'get_stats',
    description: 'Get statistics about the code memory graph',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'search_text',
    description: 'Search nodes by text in name, path, or summary',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query' },
        type: { type: 'string', description: 'Optional node type filter' }
      },
      required: ['query']
    }
  }
];

// List tools handler
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS
}));

// Call tool handler
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  
  try {
    let result;
    
    switch (name) {
      case 'query_nodes':
        result = graph.queryNodes(args.type, args.filters || {});
        break;
        
      case 'get_node':
        result = graph.getNode(args.id);
        break;
        
      case 'get_related':
        result = graph.getRelated(args.node_id, args.edge_type, args.direction);
        break;
        
      case 'check_explored':
        result = graph.checkExplored(args.paths);
        break;
        
      case 'get_summary':
        result = graph.getSummary(args.path);
        break;
        
      case 'add_node':
        result = { id: graph.addNode(args.type, args.data) };
        break;
        
      case 'add_edge':
        graph.addEdge(args.from_id, args.to_id, args.type);
        result = { success: true };
        break;
        
      case 'add_summary':
        graph.addSummary(args.path, args.summary, args.metadata || {});
        result = { success: true };
        break;
        
      case 'add_knowledge':
        result = graph.addKnowledge(args);
        break;
        
      case 'get_stats':
        result = graph.getStats();
        break;
        
      case 'search_text':
        const query = args.query.toLowerCase();
        result = Object.values(graph.graph.nodes).filter(node => {
          if (args.type && node.type !== args.type) return false;
          return (
            (node.name && node.name.toLowerCase().includes(query)) ||
            (node.path && node.path.toLowerCase().includes(query)) ||
            (node.summary && node.summary.toLowerCase().includes(query))
          );
        });
        break;
        
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
    
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]
    };
    
  } catch (error) {
    return {
      content: [{ type: 'text', text: `Error: ${error.message}` }],
      isError: true
    };
  }
});

// Start server
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`MCP Code Memory server running (data: ${DATA_DIR})`);
}

main().catch(console.error);
