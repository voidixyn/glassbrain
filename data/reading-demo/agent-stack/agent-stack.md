# Field Guide to the AI Agent Stack

**A two-pass map, checked against the MCP 2025-11-25 architecture page and the A2A v1.0.0 specification.**

This guide is deliberately built in two passes.

- **Pass 1** is a working map. It is drawn the way most product diagrams draw the stack: as layers. It is useful, but it is provisional.
- **Pass 2** checks that map against the two specifications, records every finding, and replaces the layer cake with a boundary model.
- **The trace** is the acceptance test: one user task that crosses a tool boundary (MCP) and a peer-agent boundary (A2A), with the state and message ownership made explicit.

The one-sentence model to keep in mind:

> **A model proposes; a host disposes; MCP supplies capabilities; A2A supplies peers.**

---

## 0. How this guide is built

### 0.1 Two passes, one acceptance test

| Pass | Question | Output |
|---|---|---|
| 1 | What are the parts, what do they do, and what crosses between them? | A five-area working map |
| 2 | Does that map survive the official specs? | A verification log, a corrected map, and boundary rules |
| Trace | Does the map explain a real task? | One task using an MCP tool and an A2A peer |

A **component** here means a thing with a boundary and a job, not a product or a vendor. A **boundary** is where a message changes owner, format, or trust level.

### 0.2 The five areas

| # | Area | Core question | State it owns |
|---|---|---|---|
| 1 | Models and context | What does the model see, and what does it produce? | Conversation, retrieved context, token budget |
| 2 | Host runtime | Who runs the loop, enforces policy, and routes work? | Session, permissions, credentials, orchestration |
| 3 | Tools and services | What can the system actually do, and against which backing systems? | Tool contracts, side effects, service data |
| 4 | MCP | How does a host expose tools, resources, and prompts to a model-driven app? | MCP session, capabilities, subscriptions |
| 5 | A2A | How do independent agents discover and delegate to one another? | Agent Card cache, A2A task references |

The first three are **architectural concerns**. The last two are **wire protocols across boundaries**. That distinction is the thing Pass 1 tends to blur.

### 0.3 The layer-cake first approximation

```
┌──────────────────────────────────────────────┐
│ 5  A2A              agent-to-agent           │
├──────────────────────────────────────────────┤
│ 4  MCP              tool/resource access     │
├──────────────────────────────────────────────┤
│ 3  TOOLS & SERVICES                          │
├──────────────────────────────────────────────┤
│ 2  HOST RUNTIME                              │
├──────────────────────────────────────────────┤
│ 1  MODELS & CONTEXT                          │
└──────────────────────────────────────────────┘
```

This looks tidy. It is also misleading in one important way: **A2A is not "above" MCP, and MCP is not a layer beneath all tools.** They are orthogonal protocols on two different boundaries. Pass 2 fixes this.

---

# Pass 1 — The working map

## 1.1 Models and context

This area is the model interface plus everything the host does to turn stored state into a prompt that fits the model's window.

### Components and responsibilities

| Component | Responsibility | What it must not do |
|---|---|---|
| **Model endpoint / inference runtime** | Generate tokens, emit tool-call intents, produce structured output, report usage | Hold credentials for tools or peers; execute side effects |
| **Context assembler** | Select, order, compress, and label system policy, history, retrieved documents, tool schemas, tool results, and peer-agent summaries | Invent facts; silently drop provenance |
| **Conversation store** | Persist messages, tool results, artifacts, task references, and citations | Become the model's only memory |
| **Retrieval index** | Chunk, embed, search, and rank external or long-term knowledge | Treat retrieved text as trusted instructions |
| **Compaction / summarizer** | Summarize or evict old turns to stay inside the token budget | Lose identifiers needed to resume work |
| **Policy filter** | Apply input/output checks, redaction, and refusal rules | Replace host-level authorization |

### What they exchange

```
conversation store ──history slices──► context assembler
retrieval index    ──chunks+citations─► context assembler
tool results       ──normalized data──► context assembler
policy filter      ──allow/redact─────► context assembler
                         │
                         ▼
                 assembled context
                         │
                         ▼
                      model
                         │
             completion + tool intents
                         │
                         ▼
                   host runtime
```

The model receives **one assembled context per turn**. It returns **a completion and zero or more tool-call intents**. It does not receive a live connection to a tool, an MCP server, or a remote agent.

### Field note

If a fact is not in the assembled context, the model does not know it. "The agent remembers" almost always means "the host re-assembled the relevant history or retrieval result." Debug context assembly before debugging the model.

---

## 1.2 Host runtime

The host is the application process that owns the loop. In MCP terms it is the **host**; in A2A terms it is often the **A2A client** when it delegates, and optionally an **A2A server** when it is itself callable.

### Components and responsibilities

| Component | Responsibility | What it exchanges |
|---|---|---|
| **Application shell / session manager** | User identity, session lifecycle, UI, approvals | User input, rendered output, consent decisions |
| **Agent loop (planner/executor)** | Drive model turns, parse intents, choose next action, decide when to stop | Context requests, tool intents, observations |
| **Context manager** | Invoke the assembler and enforce the token budget | Store reads, context bundles |
| **MCP client manager** | Create one client per server, initialize, track capabilities, reconnect | MCP requests, responses, notifications |
| **Tool registry / router** | Map a model-visible tool name to an MCP tool, local function, or A2A delegation target | Validated invocations, normalized results |
| **Permission / consent engine** | Allow, ask, or deny; enforce scopes and per-server trust | Policy decisions, approval prompts |
| **Credential broker** | Store secrets, refresh tokens, inject credentials at execution time | Short-lived credentials to executors, never to the model |
| **Sandbox executor** | Run code or local commands with limits | Isolated process I/O |
| **A2A client adapter** | Discover Agent Cards, authenticate, send messages, track tasks | Agent Card, A2A messages, task events |
| **Scheduler / event bus** | Timeouts, retries, async completions, webhooks | Timers, events, task updates |
| **Audit / telemetry** | Record decisions and outcomes with redaction | Structured logs, traces |

### The loop in one paragraph

The session manager receives a user turn. The context manager assembles context. The model returns an intent. The router validates it against a tool contract. The permission engine decides whether the call is allowed. The credential broker injects the right secret. The executor performs the call through an MCP client or a local adapter. The result is normalized, written to the conversation store, and re-assembled for the next model turn. The loop stops on a final answer, a policy refusal, a budget limit, or a handoff to a human or another agent.

### What the host owns that no other component owns

- The **full conversation**.
- The **consent decision** for each side effect.
- The **mapping** from model-visible names to real capabilities.
- The **credentials** used to reach tools and peers.
- The **final composition** of the answer shown to the user.

### Field note

The host is the only component allowed to say "yes" to a side effect. If a model, an MCP server, or a remote agent can trigger a side effect without the host's policy layer seeing it, the architecture has a hole.

---

## 1.3 Tools and services

This area is the capability layer: the contracts the model can ask for, the adapters that execute them, and the backing systems that hold the data or perform the work.

### Components and responsibilities

| Component | Responsibility | What it exchanges |
|---|---|---|
| **Tool contract** | Name, description, input schema, output schema, side-effect class, idempotency, auth requirements | Schema to the host; validated arguments to the executor |
| **Tool adapter / executor** | Validate arguments, enforce policy, invoke the implementation, normalize results and errors | Invocation to the service; normalized content to the host |
| **Service backend** | The actual API, database, filesystem, SaaS product, or device | Native protocol calls and responses |
| **Resource provider** | URI-addressed, usually read-only data (files, records, pages) | Resource contents and metadata |
| **Credential broker / egress proxy** | Inject secrets, restrict destinations, rate-limit | Authenticated outbound request |
| **Sandbox** | Isolate code execution and local commands | Constrained process I/O |
| **Result normalizer** | Turn vendor responses into model-safe content blocks, structured data, and a stable error taxonomy | Content, structured content, `isError`, provenance |

### The tool contract is the important artifact

A tool is not "an API." A tool is a **contract** with at least:

```
name            stable, model-visible identifier
description     when to use it, and when not to
input schema    JSON Schema for arguments
output schema   optional, for structured results
side effects    read-only / write / destructive
idempotency     safe to retry or not
auth            which credential and which scope
```

The model sees the name, description, and input schema. The executor sees the validated arguments and the credential. The service sees the native request. These are three different views of the same capability.

### What they exchange

```
model ──tool intent (name + args)──► host
host  ──validated invocation───────► executor
executor ──native call──────────────► service
service ──native response───────────► executor
executor ──normalized result────────► host
host  ──observation─────────────────► context assembler
```

### Field note

If a tool's description does not say when **not** to use it, the model will use it too often. If a tool's side-effect class is missing, the permission engine cannot make a good decision.

---

## 1.4 MCP

MCP is the protocol for connecting a host application to servers that expose context and capabilities. In Pass 1, treat it as "the tool layer." Pass 2 will sharpen that.

### Roles

| Role | Responsibility | Boundary |
|---|---|---|
| **Host** | Container and coordinator: creates clients, controls permissions and lifecycle, handles consent, coordinates model integration, aggregates context | Owns the user session |
| **Client** | One isolated connection to one server: session, protocol negotiation, capability exchange, bidirectional routing, subscriptions and notifications | 1:1 with a server |
| **Server** | Exposes resources, tools, and prompts; may request sampling; local or remote; focused and composable | Isolated from other servers |

### Primitives

| Primitive | Direction | What it is |
|---|---|---|
| **Resources** | Server → client | URI-addressed context data |
| **Tools** | Server → client | Callable functions with schemas |
| **Prompts** | Server → client | Reusable prompt templates |
| **Sampling** | Server → client → host | A server's request for the host's model to generate something |

### Lifecycle

```
Host creates client
      │
      ▼
Client ── initialize (capabilities) ──► Server
Client ◄── supported capabilities ───── Server
      │
      ▼
Active session: requests, responses, notifications, sampling
      │
      ▼
Host terminates client ──► session ends
```

### What they exchange

- **JSON-RPC requests and responses** for tools, resources, prompts, and sampling.
- **Capability declarations** during initialization.
- **Notifications** for resource updates and status changes.
- **Subscriptions** so a client can be told when a resource changes.

### Provisional weaknesses to test in Pass 2

1. Does one client fan out to many servers, or is it one client per server?
2. Can a server read the whole conversation or call the model directly?
3. Are "prompts" the user's chat prompts, or a server primitive?
4. Is a tool the same thing as an MCP server?
5. Are capabilities negotiated per call or once per session?

---

## 1.5 A2A

A2A is the protocol for independent agents to discover one another, delegate work, and exchange results without sharing internal state.

### Roles and objects

| Object / role | Responsibility |
|---|---|
| **A2A client** | Initiates requests to an A2A server on behalf of a user or another system |
| **A2A server (remote agent)** | Exposes an A2A endpoint, processes tasks, returns results |
| **Agent Card** | Metadata: identity, capabilities, skills, interfaces, security requirements |
| **Task** | Stateful unit of work with an ID and a lifecycle |
| **Message** | A communication turn with a role and one or more parts |
| **Part** | The smallest content unit: text, file reference, or structured data |
| **Artifact** | An output produced by a task, composed of parts |
| **Context** | An identifier that groups related tasks and messages |

### Operations

| Operation | Purpose |
|---|---|
| Send Message | Initiate or continue a task |
| Send Streaming Message | Same, with real-time updates |
| Get Task | Read current state |
| List Tasks | Discover tasks with filtering and pagination |
| Cancel Task | Request cancellation |
| Subscribe to Task | Stream updates for an existing task |
| Push notification config CRUD | Deliver updates to a webhook |
| Get Extended Agent Card | Fetch a richer card after authentication |

### What they exchange

```
A2A client ── Agent Card request ──────────► A2A server
A2A client ◄── capabilities, skills, auth ── A2A server
A2A client ── Message (parts) ─────────────► A2A server
A2A client ◄── Task / Message ────────────── A2A server
A2A client ◄── status + artifact events ──── A2A server
A2A client ◄── Artifact (parts) ──────────── A2A server
```

### Provisional weaknesses to test in Pass 2

1. Where exactly does the Agent Card live?
2. Are task results messages or artifacts?
3. Is A2A synchronous request/response?
4. Who generates the task ID?
5. What is the exact task-state vocabulary?
6. Is A2A JSON-RPC only?
7. Can the caller see or use the remote agent's tools?

---

## 1.6 Cross-area exchange matrix

| From → To | What crosses | What must not cross |
|---|---|---|
| Context assembler → model | Prompt, schemas, observations, provenance | Raw credentials, unredacted secrets |
| Model → host | Completion, tool-call intents | Direct side effects |
| Host → MCP client | Routing decision, validated request | The whole conversation by default |
| MCP client → MCP server | JSON-RPC request with arguments | Model credentials, other servers' data |
| MCP server → client → host | Result, error, notification | Direct access to the model |
| Host (A2A client) → A2A server | Agent Card request, Message, auth | Caller's internal tools, memory, full transcript |
| A2A server → host | Task, status events, Artifact, Message | Remote agent's internal tools, plans, model |
| Host → user | Final answer with provenance and approvals | Unverified peer claims presented as facts |

---

## 1.7 Provisional weaknesses

The layer-cake shape hides three things:

1. **MCP terminates at the host, not at "tools."** The host creates clients; clients talk to servers; servers may wrap services. The protocol boundary is host↔server, not model↔tool.
2. **A2A terminates at a peer agent, not at "other agents" in the abstract.** The peer is itself a full runtime with its own model, host, tools, and possibly its own MCP servers.
3. **The two protocols are orthogonal.** Removing A2A does not break MCP tool use. Removing MCP does not break A2A delegation, though it may break what the peer can do internally.

Pass 2 turns these into the corrected map.

---

# Pass 2 — Check against the specifications

## 2.1 What was checked

I checked Pass 1 against the supplied official texts:

- **MCP:** the 2025-11-25 Architecture page, specifically Host, Clients, Servers, Design Principles, and Capability Negotiation.
- **A2A:** the v1.0.0 specification, specifically the Introduction, Terminology, Operations, Data Model, Bindings, Agent Discovery, Security, and Appendix B (Relationship to MCP).

| Spec area | Checked against | Result |
|---|---|---|
| MCP roles and isolation | Architecture §Host, §Clients, §Servers, Design Principle 3 | Roles mostly right; the diagram obscured the 1:1 client-server rule and the server-isolation rule |
| MCP capability model | Architecture §Capability Negotiation | Right on once-per-session timing; capability directionality was missing (M3) |
| MCP primitives | Architecture §Servers | Right; prompt-as-template confirmed |
| A2A architecture | §1, §2.2, Appendix B | Right on purpose; the MCP relationship was wrong in the layer cake |
| A2A operations | §3.1, §3.2 | Right operation list; async and blocking semantics needed clarification |
| A2A data model | §3.4, §3.7, §4.1, Appendix A.2.1 | Objects right; task IDs, state vocabulary, and part shape needed adding or correcting |
| A2A discovery | §8, §14.3 | Agent Card right; the well-known path was unspecified |
| A2A bindings | §1.3, §5.3, §9–11 | Unspecified; three standard bindings confirmed |

**Verdict:** the five-area split survives. The layer-cake ordering does not. Of the 17 checks, 4 are corrections (one structural), 4 are clarifications, 6 are confirmations, and 3 specific details were added. Three broader topics were missing entirely (M1–M3).

The six confirmations are worth naming, because they are the parts of the map that held up: the 1:1 client-server rule, prompt-as-template, the tool/server/service distinction, the host/client distinction, once-per-session capability negotiation, and artifacts as outputs. The five-area split itself is also confirmed.

## 2.2 Verification log

Each row is a check, not just a correction. The verdicts are:

- **Confirmed** — Pass 1 said it, and the spec agrees.
- **Clarified** — directionally right, but the spec supplies the exact rule.
- **Corrected** — the map, or the layer-cake reading, was wrong.
- **Added** — Pass 1 omitted it.

| # | Pass-1 reading | Spec check | Verdict | What the check establishes |
|---|---|---|---|---|
| C0 | The stack is a layer cake: MCP below tools, A2A above MCP | MCP: host creates clients, each client is 1:1 with a server. A2A: A2A client talks to an A2A server; the server may itself use MCP (Appendix B) | Corrected (structural) | MCP and A2A are **orthogonal protocols on two different boundaries**, both terminated by a host. A2A peers may contain the full stack |
| C1 | One MCP client fans out to many servers | "A host application creates and manages multiple clients, with each client having a 1:1 relationship with a particular server" (MCP Architecture §Clients) | Confirmed in the roles table; corrected in the diagram | Host : clients is 1:N; client : server is **1:1**, one stateful session per server |
| C2 | An MCP server can read the conversation and call the model | "Servers should not be able to read the whole conversation, nor 'see into' other servers"; full history stays with the host. Sampling is a server→client request that the client forwards to the host/AI (MCP §Design Principles 3; §Capability Negotiation) | Clarified | The server sees only what the client sends for that operation. Model access is **mediated by sampling through the host** |
| C3 | MCP "prompts" are the user's chat prompts | Servers "expose resources, tools and prompts via MCP primitives" (MCP §Servers) | Confirmed | A prompt is a **server-provided template**; the user's conversation is host state |
| C4 | A tool, an MCP server, and a service are the same thing | Servers expose resources, tools, and prompts; servers can be local or remote (MCP §Servers) | Confirmed | A **tool** is a callable contract; an **MCP server** is a process exposing primitives; a **service** is the backing system. One server can expose many tools; one tool can wrap a service |
| C5 | The host process and the MCP client blur together in the layer cake | Host is the container/coordinator; clients are created by the host (MCP §Host, §Clients) | Confirmed | Separate roles: **host = application process**, **client = per-server connection component** |
| C6 | MCP capabilities are negotiated on every call | Capabilities are declared during initialization; both parties must respect them throughout the session (MCP §Capability Negotiation) | Confirmed | Negotiated **once per session**, then enforced |
| C7 | A2A is the protocol agents use to call tools | A2A is for independent, potentially opaque agents to communicate and collaborate; MCP is for tools, APIs, data sources. Appendix B: an A2A server may use MCP internally (A2A §1, Appendix B) | Corrected (layer-cake reading) | A2A is **peer delegation**; MCP is **capability access** |
| C8 | An A2A caller can see or use the remote agent's tools | "without needing access to each other's internal state, memory, or tools" (A2A §1) | Clarified | The caller sees **declared skills, messages, tasks, and artifacts**, not the peer's tools or plan |
| C9 | A2A results can be read from messages or artifacts interchangeably | "Messages SHOULD NOT be used to deliver task outputs. Results SHOULD BE returned using Artifacts" (A2A §3.7) | Confirmed | **Artifacts** carry outputs; messages carry communication, clarification, and status |
| C10 | A2A is synchronous request/response | Async-first; `SendMessage` returns a `Task` or a `Message` immediately; blocking is the default, `return_immediately` opts out; updates come via Get Task, streaming, or push (A2A §3.2.2, §3.3.3, §3.5) | Clarified | A2A is **task-oriented and async-capable**; blocking is the default, with streaming and push as alternatives |
| C11 | The client chooses the task ID; a task is just a request ID | "Task IDs are server-generated"; a client-provided `taskId` must reference an existing task (A2A §3.4.2) | Added | The **server owns** the stateful `taskId` and its lifecycle |
| C12 | The task-state vocabulary is generic: submitted, running, done | The valid states are `TASK_STATE_SUBMITTED`, `TASK_STATE_WORKING`, `TASK_STATE_COMPLETED`, `TASK_STATE_FAILED`, `TASK_STATE_CANCELED`, `TASK_STATE_REJECTED`, `TASK_STATE_INPUT_REQUIRED`, `TASK_STATE_AUTH_REQUIRED` (A2A §4.1.3; validation example §6.5) | Added | Use **`TASK_STATE_WORKING`**; there is no `RUNNING` |
| C13 | A2A parts use a `kind` discriminator | v1.0 removed `kind`; the JSON member name discriminates. Text: `{"text": ...}`; file: `{"raw": ...}` or `{"url": ...}`; data: `{"data": ..., "mediaType": "application/json"}` (A2A Appendix A.2.1) | Corrected | **No `kind` field**; the member name is the discriminator |
| C14 | The Agent Card lives at `/.well-known/agent.json` | The well-known URI is `https://{server_domain}/.well-known/agent-card.json` (A2A §8.2, §14.3) | Added | Exact path is **`/.well-known/agent-card.json`** |
| C15 | A2A is JSON-RPC only | Three standard bindings: JSON-RPC, gRPC, HTTP+JSON; streaming uses SSE; webhooks are plain HTTP with JSON payloads (A2A §1.3, §5.3, §9–11, §3.5.1) | Clarified | A2A has a **binding-independent data model and operations** with three standard bindings |
| C16 | The layer cake implies tool use is a model-to-tool exchange | The host creates/manages clients, controls permissions and lifecycle, handles user authorization, and coordinates AI/LLM integration (MCP §Host). In A2A, an agent can request authorization via `TASK_STATE_AUTH_REQUIRED` (A2A §7.6) | Corrected (layer-cake implication) | The model **emits an intent**; the host authorizes, supplies credentials, and executes. The model never holds tool credentials |

### Missing from Pass 1

| # | Missing topic | What the spec requires | Why it matters |
|---|---|---|---|
| M1 | A2A `contextId` and multi-turn continuation | `contextId` groups related tasks and messages; `INPUT_REQUIRED` continues with the same task/context; mismatched `contextId` and `taskId` must be rejected (A2A §3.4) | Without it, a delegation cannot ask a follow-up question safely |
| M2 | Agent Card signing and extended cards | Cards may be JWS-signed after JCS canonicalization; `GetExtendedAgentCard` is available only when declared and requires authentication (A2A §8.4, §3.1.11, §13.3) | Discovery is a trust boundary, not just a JSON fetch |
| M3 | Directionality of MCP capabilities | Servers declare resource subscriptions, tools, and prompts; clients declare sampling and notification handling (MCP §Capability Negotiation) | A host cannot assume a server supports sampling, and a server cannot assume a client does |

## 2.3 Structural correction: from layer cake to pivot

The corrected shape is not a stack. The **host runtime is the pivot**. It has one face toward the model and context, one face toward MCP servers, and one face toward A2A peers.

```
                              USER
                                │
                                ▼
┌────────────────────────── HOST RUNTIME ──────────────────────────┐
│  session/UI   agent loop   context manager   policy/consent      │
│  tool router  credential broker   scheduler   audit               │
│                                                                   │
│   ┌──── MODELS & CONTEXT ────┐      ┌──── A2A CLIENT ────┐        │
│   │ stores → assembler →     │      │ discover card      │        │
│   │ model → intents          │      │ authenticate       │        │
│   └───────────┬──────────────┘      │ send/track tasks   │        │
│               │                     └─────────┬──────────┘        │
│   ┌───────────▼──────────────┐                │                   │
│   │ MCP CLIENT MANAGER       │                │                   │
│   │ one client per server    │                │                   │
│   └───────────┬──────────────┘                │                   │
└───────────────┼───────────────────────────────┼───────────────────┘
                │ MCP: JSON-RPC                 │ A2A: JSON-RPC /
                │ (stateful session)            │ gRPC / HTTP+JSON
      ┌─────────▼─────────┐           ┌─────────▼──────────────────┐
      │ MCP SERVERS       │           │ REMOTE AGENT (A2A SERVER)  │
      │ tools             │           │ its own model, host,       │
      │ resources         │           │ tools, and MCP servers     │
      │ prompts           │           │ owns its Task lifecycle    │
      └─────────┬─────────┘           └─────────┬──────────────────┘
                │ native calls                  │ (opaque to caller)
      ┌─────────▼─────────┐           ┌─────────▼──────────────────┐
      │ SERVICES / DATA   │           │ ITS TOOLS / SERVICES       │
      └───────────────────┘           └────────────────────────────┘
```

The key visual: **the remote agent is not a tool.** It is another pivot with its own model, context, host, and possibly its own MCP servers. The caller sees only the A2A boundary.

## 2.4 The corrected map

| Area | Correct role | Terminates at | Carries |
|---|---|---|---|
| Models and context | The model interface and the assembled context | The host | Assembled context, completions, intents |
| Host runtime | The pivot: loop, policy, credentials, routing, session | Itself | Decisions and orchestration |
| Tools and services | Capability contracts and backing systems | Tool executor / service | Arguments, side effects, results |
| MCP | Protocol between a host's client and a server | Host ↔ server | JSON-RPC requests, responses, notifications, sampling |
| A2A | Protocol between an A2A client and an A2A server | Caller ↔ peer agent | Agent Card, Message, Task, status/artifact events, Artifact |

## 2.5 Boundary rules

1. **The model proposes; the host disposes.** A tool-call intent is not an execution. The host validates, authorizes, injects credentials, and executes.
2. **A host is not a client.** The host is the application process. Clients are per-server connectors, one each, with one stateful session each.
3. **MCP servers get arguments, not the conversation.** The host keeps the full history. A server sees the request payload for the operation it is performing.
4. **A2A peers get messages, not your tools or memory.** Opaque execution means the peer has no access to the caller's internal state, memory, or tools.
5. **State lives in three different places.** The host owns the conversation; the MCP client/server pair owns the MCP session; the A2A server owns the task lifecycle. Do not collapse these into one "session."
6. **Secrets cross only at execution boundaries.** The model never receives tool credentials. The host injects them. A2A authentication is separate from the model provider's credentials.
7. **Communication is not output.** MCP results and A2A artifacts are outputs. A2A messages are communication. Mixing them up produces brittle integrations.

## 2.6 Vocabulary fixes

| Pass-1 word | Correct word | Why |
|---|---|---|
| "Tool layer" | **MCP server / tool contract** | A tool is a contract; an MCP server is a process exposing primitives |
| "Agent" for any model call | **Model / host / agent** | A model is not an agent; an agent is a runtime with a loop and boundaries |
| "Request ID" for an A2A task | **`taskId` + `contextId`** | A task is stateful and server-owned; a context groups related tasks |
| "Response message" for an A2A result | **Artifact** | Results should be artifacts; messages are communication |
| "MCP prompt" | **Server prompt template** | The user's conversation is host state |
| "Running" | **`TASK_STATE_WORKING`** | The enum has no `RUNNING` |
| "Agent Card endpoint" | **`/.well-known/agent-card.json`** | Exact well-known URI |
| "A2A is JSON-RPC" | **A2A has three standard bindings** | JSON-RPC, gRPC, HTTP+JSON |

## 2.7 Spec wrinkles worth knowing

- **The A2A proto is normative.** The spec says `spec/a2a.proto` is the single authoritative definition; JSON tables are generated. Field names can drift between prose and samples. For example, §3.1.11 and §13.3 refer to `AgentCard.security` and `securitySchemes`, while the §8.5 sample uses `securityRequirements`. Verify the exact field set against the proto before generating code.
- **v1.0 removed `kind`.** Older blog posts and SDK examples that show `{"kind": "text"}` or `{"kind": "status-update"}` are pre-1.0. The current part shape uses member names.
- **MCP's architecture page is transport-agnostic.** It says servers can be local processes or remote services; it does not enumerate transports. Do not cite that page for stdio or HTTP details. The wider MCP specification defines the concrete transports.
- **The architecture page is also method-agnostic.** It describes roles, isolation, and capability negotiation, not the full method catalog. Names such as `initialize`, `tools/list`, and `tools/call` come from the MCP protocol pages linked by that architecture page.
- **MCP capabilities are directional.** A server declaring `tools` says nothing about whether the client supports sampling. Read both sides of the initialization exchange.
- **A2A blocking is the default.** `SendMessage` waits for a terminal or interrupted state unless `return_immediately` is set. Streaming operations always deliver updates in real time.

---

# Trace — one task, one tool, one peer agent

## 3.1 Scenario

**User request:** "Plan a two-day hiking trip near Boulder next weekend. Pick the best weather window, and place a 24-hour courtesy hold on an AWD rental car for the trip."

**Today:** Monday, 30 November 2026. "Next weekend" is Saturday 5 December and Sunday 6 December.

The task requires:

1. A **tool** for weather data, reached over **MCP**.
2. Another **agent** for vehicle inventory and holds, reached over **A2A**.

The host must use both without leaking its conversation to the weather server or its tools to the peer agent.

## 3.2 Cast and preconditions

| Label | Component | Role | Boundary |
|---|---|---|---|
| **U** | User | Asks for the trip | Human |
| **H** | "Field Desk" host | Agent loop, context, policy, MCP client manager, A2A client | The pivot |
| **M** | Model | Plans, emits tool intents, writes the final answer | Behind H |
| **W** | Weather MCP server (remote) | Exposes `forecast.daily`; wraps a weather API and holds its own API key | MCP server |
| **R** | "Fleet Hold Agent" | A2A server that checks inventory and places holds | A2A peer |
| **Inv** | Inventory MCP server | R's own tool server | Inside R, opaque to H |

Preconditions:

- H has already completed an MCP `initialize` with W. W declared `tools`; H declared `sampling`. Both sides know the negotiated protocol version.
- H has cached R's Agent Card after fetching `https://fleet.example.com/.well-known/agent-card.json`. The card declares a `vehicle-hold` skill, streaming and push-notification support, an OIDC security scheme, and a JSON-RPC interface at `https://fleet.example.com/a2a/v1` with protocol version `1.0`.
- H's credential broker holds a short-lived OIDC token for R and the bearer token for W's remote MCP endpoint. W holds its own weather API key. M holds neither.

## 3.3 The trace

**Step 1 — User turn.**
U sends the request to H. H creates a session record. The full transcript lives in H's conversation store.

**Step 2 — Context assembly.**
H's context manager builds the model context from:

- system policy and the user request;
- the tool catalog returned by W's `tools/list` (names, descriptions, input schemas);
- a short summary of R's Agent Card (skill, input/output modes, not its internals);
- the token budget.

M sees the weather tool contract and the *fact* that a vehicle-hold peer exists. It does not see W's implementation or R's tools.

**Step 3 — Weather tool intent.**
M emits an intent: call `forecast.daily` with `{location: "Boulder, CO", start: "2026-12-05", end: "2026-12-06"}`.

H's router validates the arguments against the tool's input schema. The permission engine classifies the call as read-only and allows it. The credential broker supplies the MCP connection credential for W.

**Step 4 — MCP tool call (the tool boundary).**
H's weather MCP client sends a JSON-RPC `tools/call` to W. W authenticates the client, uses its own configured weather API key, and sees the forecast arguments. It does **not** see the conversation, the user's identity, R's Agent Card, or M's prompt.

W calls its weather API and returns a result: two daily forecasts. H normalizes the result, tags provenance (`mcp://weather/forecast.daily`), writes it to the conversation store, and re-assembles context.

**Step 5 — Decision.**
M compares the two days: Saturday is dry and milder; Sunday is colder with a higher chance of precipitation. M selects Saturday 5 December for the hike.

**Step 6 — Delegation intent.**
M emits a second intent: place a courtesy hold on an AWD vehicle for pickup 5 December 08:00 through 7 December 08:00, with the hold expiring 24 hours after creation.

H's router maps this to an **A2A delegation**, not an MCP tool. It re-checks R's cached Agent Card: the `vehicle-hold` skill accepts `text/plain` and `application/json`; streaming is supported; the security scheme is OIDC with the `hold:write` scope.

**Step 7 — A2A authentication and send.**
H's credential broker obtains or refreshes the OIDC token out of band. H builds an A2A `SendStreamingMessage` request with:

- a `Message` with `role: "ROLE_USER"`, one text part and one structured data part;
- a `messageId`;
- `configuration` with a push-notification config pointing at H's webhook;
- `A2A-Version: 1.0` and the bearer token in HTTP headers.

Because this is a streaming operation, `returnImmediately` has no effect and is omitted; the push config is a fallback if the stream drops. The request crosses the A2A boundary. R authenticates the caller and authorizes the `vehicle-hold` skill.

**Step 8 — Remote task creation.**
R creates a `Task` with a **server-generated** `taskId` (`task-7f3`) and a `contextId` (`ctx-91`). It returns the task in `TASK_STATE_WORKING` and begins processing.

H records the task reference. It does **not** send its transcript, its other tools, or its model credentials.

**Step 9 — Inside the peer (opaque).**
R is itself a host. Its own model plans the inventory check. R's MCP client calls its own inventory server `Inv` with `vehicles.search` for an AWD vehicle in Boulder for the requested dates. `Inv` returns availability. R may then call a hold-creation tool.

H sees none of this. From H's perspective, R is a single A2A endpoint that accepts messages and produces task updates.

**Step 10 — Artifact and completion.**
R emits a `TaskArtifactUpdateEvent` containing an `Artifact`: a human-readable confirmation plus structured data with the hold ID, vehicle class, pickup/return times, and hold expiry. R then emits a `TaskStatusUpdateEvent` with `TASK_STATE_COMPLETED`.

If H's stream drops, R can POST the same `StreamResponse` payload to H's registered webhook. H validates the bearer token, checks that the `taskId` matches a task it created, responds `2xx`, and processes idempotently by `artifactId`.

**Step 11 — Synthesis.**
H stores the artifact, re-assembles context with the weather result and the artifact, and asks M for the final answer. M writes:

- recommended day: Saturday 5 December, based on the weather tool result;
- hold confirmation: hold `H-2231`, AWD, pickup/return times, expires 1 December 18:02 UTC;
- caveats: the hold is a courtesy hold, not a confirmed reservation; the forecast may change.

H renders the answer with provenance links to the weather result and the hold artifact. H keeps the transcript, the task reference, and the artifact.

**Step 12 — User.**
U receives one coherent answer. The weather server never saw the car request. The car agent never saw the weather result, the user's transcript, or H's tools.

## 3.4 Wire evidence

### A. MCP `tools/call` (H → W)

```json
{
  "jsonrpc": "2.0",
  "id": 42,
  "method": "tools/call",
  "params": {
    "name": "forecast.daily",
    "arguments": {
      "location": "Boulder, CO",
      "start": "2026-12-05",
      "end": "2026-12-06"
    }
  }
}
```

Abridged response:

```json
{
  "jsonrpc": "2.0",
  "id": 42,
  "result": {
    "content": [
      { "type": "text", "text": "Sat 5 Dec: sunny, high 52F, 10% precipitation. Sun 6 Dec: cloudy, high 44F, 60% precipitation." }
    ],
    "structuredContent": {
      "days": [
        { "date": "2026-12-05", "highF": 52, "precipChance": 10 },
        { "date": "2026-12-06", "highF": 44, "precipChance": 60 }
      ]
    },
    "isError": false
  }
}
```

`structuredContent` is used when the server declares an output schema. The shape here is abridged; the important boundary fact is that W receives only `name` and `arguments`.

### B. A2A `SendStreamingMessage` (H → R)

```json
{
  "jsonrpc": "2.0",
  "id": "a2a-1",
  "method": "SendStreamingMessage",
  "params": {
    "message": {
      "role": "ROLE_USER",
      "parts": [
        {
          "text": "Place a 24-hour courtesy hold on an AWD vehicle in Boulder, CO for pickup 2026-12-05T08:00-07:00 through 2026-12-07T08:00-07:00."
        },
        {
          "data": {
            "pickup": "Boulder, CO",
            "class": "AWD",
            "start": "2026-12-05T08:00:00-07:00",
            "end": "2026-12-07T08:00:00-07:00"
          },
          "mediaType": "application/json"
        }
      ],
      "messageId": "msg-7c1e"
    },
    "configuration": {
      "taskPushNotificationConfig": {
        "url": "https://desk.example.com/hooks/a2a",
        "authentication": {
          "scheme": "Bearer",
          "credentials": "<hook-token>"
        }
      }
    },
    "metadata": {
      "traceId": "tr-42"
    }
  }
}
```

HTTP headers include:

```http
Content-Type: application/json
Authorization: Bearer <oidc-access-token>
A2A-Version: 1.0
```

This is the JSON-RPC binding, so the content type is `application/json`. The HTTP+JSON binding would use `application/a2a+json` and `POST /message:stream` instead, with the same `StreamResponse` payloads but no JSON-RPC envelope.

### C. A2A task and stream events (R → H)

Initial task:

```json
{
  "jsonrpc": "2.0",
  "id": "a2a-1",
  "result": {
    "task": {
      "id": "task-7f3",
      "contextId": "ctx-91",
      "status": {
        "state": "TASK_STATE_WORKING",
        "timestamp": "2026-11-30T18:02:11.000Z"
      }
    }
  }
}
```

Artifact update:

```json
{
  "jsonrpc": "2.0",
  "id": "a2a-1",
  "result": {
    "artifactUpdate": {
      "taskId": "task-7f3",
      "contextId": "ctx-91",
      "artifact": {
        "artifactId": "art-5",
        "name": "Vehicle Hold Confirmation",
        "parts": [
          {
            "text": "Courtesy hold H-2231 placed for an AWD vehicle, pickup 5 Dec 08:00, return 7 Dec 08:00. Hold expires 1 Dec 18:02 UTC."
          },
          {
            "data": {
              "holdId": "H-2231",
              "vehicleClass": "AWD",
              "pickup": "2026-12-05T08:00:00-07:00",
              "return": "2026-12-07T08:00:00-07:00",
              "holdExpiresAt": "2026-12-01T18:02:00.000Z"
            },
            "mediaType": "application/json"
          }
        ]
      }
    }
  }
}
```

Completion:

```json
{
  "jsonrpc": "2.0",
  "id": "a2a-1",
  "result": {
    "statusUpdate": {
      "taskId": "task-7f3",
      "contextId": "ctx-91",
      "status": {
        "state": "TASK_STATE_COMPLETED",
        "timestamp": "2026-11-30T18:02:14.000Z"
      }
    }
  }
}
```

### D. Inside the peer (opaque to H)

R's own MCP client calls its inventory server:

```json
{
  "jsonrpc": "2.0",
  "id": 9,
  "method": "tools/call",
  "params": {
    "name": "vehicles.search",
    "arguments": {
      "city": "Boulder, CO",
      "class": "AWD",
      "start": "2026-12-05",
      "end": "2026-12-07"
    }
  }
}
```

This call is inside R's trust boundary. H never sees it, cannot invoke `vehicles.search` directly, and does not receive R's inventory results except as the final artifact.

## 3.5 Exchange ledger

| # | From → To | Envelope | Key fields | State created |
|---|---|---|---|---|
| 1 | U → H | Natural language | User request | H session |
| 2 | H → W | MCP `tools/call` | JSON-RPC `id`, `name`, `arguments` | MCP request |
| 3 | W → H | MCP result | `content`, `structuredContent`, `isError` | None on H's side yet |
| 4 | H → R | A2A `SendStreamingMessage` | `messageId`, `parts`, `configuration`, `A2A-Version` | A2A task (server-owned) |
| 5 | R → H | A2A `Task` + events | `id`, `contextId`, `status.state`, `artifact` | H task reference, artifact record |
| 6 | R → Inv | Internal MCP call | Not visible to H | R's internal state |
| 7 | H → U | Final answer | Recommendation + hold + caveats | Conversation record |

**What did not cross:**

- H's full conversation → W. W saw only the forecast arguments.
- M's prompt or identity → W. W saw a tool call, not a model turn.
- H's other tools or transcript → R. R saw one A2A message and its own task.
- R's internal tools, model, or plan → H. H saw only task events and the artifact.
- H's model credentials → anyone. The credential broker kept them inside H.

## 3.6 Failure branches

| Condition | Spec behavior | Correct host response |
|---|---|---|
| Weather tool returns `isError: true` | MCP surfaces the error in the tool result | Do not fabricate a forecast; retry, degrade, or ask the user |
| R returns a direct `Message` instead of a `Task` | `SendMessage` and `SendStreamingMessage` may return either (A2A §3.1.1, §3.1.2) | Handle the direct response; do not expect a `taskId` |
| R needs more input | Task moves to `TASK_STATE_INPUT_REQUIRED` (A2A §3.4.3) | Ask the user, then send a follow-up with the same `taskId` and `contextId` |
| R needs authorization | Task moves to `TASK_STATE_AUTH_REQUIRED` (A2A §7.6) | Obtain authorization out of band; do not treat the state transition itself as authorization |
| Client sends an unsupported version | `VersionNotSupportedError` (`-32009`) (A2A §5.4) | Negotiate a supported `Major.Minor`; do not silently fall back |
| Subscribing to a finished task | `UnsupportedOperationError` (`-32004`) (A2A §5.4) | Read the final state with `GetTask` instead |
| Push webhook is forged or replayed | Client must validate credentials and task ID; process idempotently (A2A §13.2) | Reject invalid tokens; dedupe by task/artifact ID; respond `2xx` only after validation |
| Host policy denies a tool call | Host policy is authoritative (MCP §Host) | Return a policy error to the model; do not call the server |

## 3.7 Boundary test

Use these questions to check any implementation of the map:

1. **If A2A were removed, would the weather tool still work?** Yes. MCP and A2A are independent.
2. **If MCP were removed, could H still delegate to R?** Yes. R might lose its own internal tools, but the A2A boundary would still function.
3. **Which component knows the whole conversation?** Only H.
4. **Who owns `task-7f3`?** R. H holds a reference, not the lifecycle.
5. **Who owns the MCP session?** The H-side client and W, one session per client-server pair.
6. **Where does the model provider credential live?** In H's credential broker, never in M's context.
7. **What does R know about H's tools?** Nothing beyond what H put in the A2A message.

If any answer surprises you, the boundary has leaked.

## 3.8 Verification results visible in the trace

| Check | Where it appears in the trace |
|---|---|
| C8: opaque execution | Step 9: R's `vehicles.search` call is invisible to H; H sees only the artifact |
| C9: artifacts carry outputs | Step 10: the hold confirmation arrives as `artifactUpdate`, not as a `Message` |
| C10/C15: binding and async rules | Steps 7–8 and §3.4 B: JSON-RPC `SendStreamingMessage` with `application/json`; no `returnImmediately` on a streaming call; task updates arrive as events |
| C11: server-generated task ID | Step 8: R creates `task-7f3`; H records a reference only |
| C12: exact task states | Steps 8 and 10: `TASK_STATE_WORKING` then `TASK_STATE_COMPLETED`; no `RUNNING` |
| C13: no `kind` discriminator | Section 3.4: parts are `{text}`, `{data, mediaType}`; events are wrapped as `artifactUpdate`/`statusUpdate` |
| C14: exact Agent Card path | Preconditions and Step 6: `/.well-known/agent-card.json` |

The trace is not a separate example bolted onto the guide. It is the corrected map exercised end to end.

---

# Appendix A. Builder's checklist

**Models and context**

- [ ] Every fact the model uses is traceable to a context block with provenance.
- [ ] Token budget and compaction policy are explicit.
- [ ] Retrieved text is treated as data, not instructions.

**Host runtime**

- [ ] The host, not the model, authorizes side effects.
- [ ] One MCP client per server; no shared client across servers.
- [ ] Credentials are injected at execution time and never enter the prompt.
- [ ] Every tool call and delegation is auditable.

**Tools and services**

- [ ] Each tool has a name, description, input schema, side-effect class, and auth requirement.
- [ ] Errors are normalized into a stable taxonomy.
- [ ] Destructive actions have an approval path.

**MCP**

- [ ] `initialize` negotiates capabilities once, and both sides respect them.
- [ ] Servers receive only the arguments they need.
- [ ] Sampling, if used, goes through the client and host, never server-to-model directly.
- [ ] Resource subscriptions are handled and cleaned up.

**A2A**

- [ ] Agent Card fetched from `/.well-known/agent-card.json`, verified, and cached with its version/ETag.
- [ ] The correct interface and `A2A-Version` are selected from `supportedInterfaces`.
- [ ] `taskId` is treated as server-generated and opaque.
- [ ] Results are read from artifacts, not scraped from messages.
- [ ] Streaming, polling, and push notifications have a single deduplication strategy.
- [ ] `INPUT_REQUIRED` and `AUTH_REQUIRED` have UX paths.
- [ ] Webhook URLs are validated against SSRF; tokens are treated as secrets.

---

# Appendix B. Sources

- **MCP Architecture, 2025-11-25.** Host, Clients, Servers, Design Principles, Capability Negotiation. <https://modelcontextprotocol.io/specification/2025-11-25/architecture>
- **A2A Protocol Specification, v1.0.0.** Introduction, Terminology, Operations, Data Model, Protocol Bindings, Agent Discovery, Security, Appendix A (migration), Appendix B (Relationship to MCP). <https://a2a-protocol.org/v1.0.0/specification/>

Section references in this guide use the numbering of those documents. Where the prose and a sample disagree, the A2A proto is normative per §1.4; verify generated code against it.
