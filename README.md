# 🧠 Code Intelligence

Intelligent code analysis system with multi-model routing, DAG-based exploration, and persistent memory graph.

## Features

- **Smart Request Classification** - Automatically determines scope and complexity
- **Multi-Model Routing** - Routes tasks to optimal models (local or cloud)
- **Memory Graph** - Persistent knowledge cache to avoid re-exploration
- **DAG Exploration** - Breaks complex requests into parallel subtasks
- **MCP Integration** - Memory graph exposed as MCP tools for agentic workflows

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                        USER REQUEST                             │
│         "How does authentication work in this codebase?"        │
└─────────────────────────────┬───────────────────────────────────┘
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                    REQUEST CLASSIFIER                           │
│  Determines: scope, complexity, areas to explore                │
│  Routes to: small model (simple) or orchestrator (complex)      │
└─────────────────────────────┬───────────────────────────────────┘
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                     MEMORY GRAPH CHECK                          │
│  ✓ Already explored? → Return cached knowledge                  │
│  ✗ Not explored? → Plan exploration                             │
└─────────────────────────────┬───────────────────────────────────┘
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                    EXPLORATION (Parallel)                       │
│  ┌─────────┐  ┌─────────┐  ┌─────────┐                         │
│  │ Area 1  │  │ Area 2  │  │ Area 3  │  ← Small/local models   │
│  │ (Haiku) │  │ (Haiku) │  │ (Local) │                         │
│  └────┬────┘  └────┬────┘  └────┬────┘                         │
│       └───────────┬───────────┘                                │
│                   ▼                                             │
│           Save to Memory Graph                                  │
└─────────────────────────────┬───────────────────────────────────┘
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                      SYNTHESIZER                                │
│  Combines: cached knowledge + new exploration                   │
│  Model: Medium/Large (based on complexity)                      │
│  Output: Comprehensive response                                 │
└─────────────────────────────────────────────────────────────────┘
```

## Quick Start

### 1. Clone and Install

```bash
git clone <repo>
cd code-intelligence
npm install
```

### 2. Configure Models

Edit `config/models.json` to enable your preferred models:

```json
{
  "models": {
    "ollama-llama3": {
      "enabled": true,
      "endpoint": "http://localhost:11434/v1"
    }
  }
}
```

### 3. Run

```bash
# Point to your codebase
export REPO_PATH=/path/to/your/codebase

# Start the orchestrator
npm start

# Open http://localhost:3001
```

## Usage

### Web Interface

Open http://localhost:3001 and ask questions:

- "How does authentication work?"
- "What does the payment service do?"
- "Explain the database schema"
- "How would I add caching to the API?"

### API

```bash
# Ask a question
curl -X POST http://localhost:3001/api/ask \
  -H "Content-Type: application/json" \
  -d '{"request": "Explain the auth system", "strategy": "auto"}'

# Search memory
curl -X POST http://localhost:3001/api/memory/search \
  -H "Content-Type: application/json" \
  -d '{"query": "authentication"}'

# Get memory stats
curl http://localhost:3001/api/memory/stats
```

### MCP Server (for agentic workflows)

```bash
# Start the MCP server
npm run mcp

# Or configure in Claude Desktop / other MCP clients
```

## Model Routing Strategies

| Strategy | Description |
|----------|-------------|
| `auto` | Select based on task complexity |
| `local-first` | Prefer local models, fallback to cloud |
| `cheapest` | Minimize cost |
| `quality` | Maximize quality |

## Memory Graph

The system maintains a persistent knowledge graph in `.code-memory/`:

```
.code-memory/
├── graph.json      # Nodes and edges
├── summaries.json  # Cached file/module summaries
└── embeddings.json # Vector embeddings (optional)
```

### Graph Structure

**Nodes:**
- `File` - Source files with summaries
- `Function` - Functions with signatures and purpose
- `Module` - Logical modules/packages
- `Class` - Classes with methods

**Edges:**
- `IMPORTS` - File imports another
- `CALLS` - Function calls function
- `CONTAINS` - File contains function/class
- `DEPENDS_ON` - Module depends on package

## Configuration

### Environment Variables

```bash
PORT=3001                    # Server port
REPO_PATH=/path/to/code      # Codebase to analyze
CONFIG_PATH=./config/models.json
CODE_MEMORY_DIR=./.code-memory

# API Keys (for cloud models)
OPENAI_API_KEY=sk-...
ANTHROPIC_API_KEY=sk-ant-...
GROQ_API_KEY=gsk_...
```

## License

MIT
