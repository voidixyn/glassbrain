# Offline Notes Editor: Sync Plan for Alice, Bob, and the Lost Acknowledgement

This document is an implementation plan for a local-first, offline-capable notes editor. It traces one concrete scenario end to end: Alice and Bob edit the same note while offline, Alice's first save reaches the server but its acknowledgement is lost, and both reconnect. It specifies the data model, protocol, merge rules, exact state at every step, and what each person sees.

---

## 1. Goals and non-goals

### Goals

- Edits are durable locally before any network call.
- Concurrent offline edits merge without silent data loss.
- A lost acknowledgement never duplicates an edit and never blocks sync forever.
- Both clients converge to byte-identical text after reconnect.
- The UI is honest about three distinct states: saved locally, confirmed by server, and merged with remote changes.

### Non-goals (for this iteration)

- Real-time multi-cursor collaboration while both users are online.
- Rich-text formatting conflicts beyond plain text (images, comments, embeds).
- End-to-end encryption and key rotation (separate workstream).
- Cross-note transactions and folder-level moves.

---

## 2. Cast of components

| Component | Responsibility |
|---|---|
| Local store | Durable per-device database (IndexedDB, SQLite, or equivalent) holding the note snapshot, operation log, and outbox. |
| Text CRDT | Deterministic sequence structure for characters/items; handles concurrent inserts and deletes. |
| Outbox | Ordered queue of locally committed operations not yet confirmed by the server. |
| Sync engine | Pushes outbox entries, pulls server operations, applies them, and advances the local revision. |
| Server log | Durable, append-only, per-document operation log with a monotonically increasing `seq`. |
| Idempotency index | Server-side unique index from `opId` to assigned `seq`. |
| Ancillary state | Presence, cursors, auth, telemetry, and the conflict/merge notice UI. |

---

## 3. Design at a glance

1. **Local-first commitment.** A "save" writes the operation to the local database and the outbox in one transaction, then renders optimistically. The network is never on the critical path.
2. **Fine-grained operations.** Text edits are `insert` and `delete` operations against stable item IDs, not whole-document snapshots.
3. **Server as commit log.** The server assigns each accepted operation the next `seq` for that document. The log, not the acknowledgement, is the source of truth.
4. **At-least-once push, exactly-once effect.** Every operation has a globally unique `opId`. The server deduplicates on `opId`, so retries are free.
5. **Two acknowledgement channels.** A push response carries acknowledgements, and a pull implicitly acknowledges any outbox operation whose `opId` appears in the returned log. This is what makes a lost push acknowledgement harmless.
6. **Contiguous revision advancement.** `baseRev` is the highest `seq` such that every `seq` up to and including it is known locally. Clients never jump over gaps.
7. **Deterministic merge.** Concurrent inserts at the same anchor are ordered by `(lamport DESC, clientId DESC, opId DESC)`, so order of arrival cannot change the result.

---

## 4. Data model

### 4.1 Document and initial revision

The shared note (`doc-42`) starts at server revision `7`. Its canonical text is:

```text
Meeting notes
Agenda
Risks
```

Two immutable anchor item IDs are referenced below:

| Symbol | Meaning |
|---|---|
| `a7` | Item ID of the final `a` in `Agenda`, created in revision 7. |
| `r7` | Item ID of the final `s` in `Risks`, created in revision 7. |

Operations always reference item IDs, never mutable character offsets. This is what keeps anchors valid after concurrent inserts and deletes.

### 4.2 Operation envelope

```json
{
  "opId": "alice:1",
  "docId": "note-42",
  "clientId": "alice",
  "lamport": 1,
  "baseRev": 7,
  "deps": [],
  "kind": "text.insert",
  "payload": {
    "after": "a7",
    "text": " - budget"
  }
}
```

| Field | Purpose |
|---|---|
| `opId` | Stable unique ID, `clientId:counter`. Primary idempotency key. |
| `docId` | Document scope. |
| `clientId` | Per-device identity (not per-user), bound to the auth principal at the server. |
| `lamport` | Logical clock for deterministic ordering; never wall-clock time. |
| `baseRev` | Server `seq` the client had fully applied when the op was created. Diagnostic and pull hint, not a rejection gate for CRDT ops. |
| `deps` | `opId`s that must be present before this op is valid (intra-client causal order). |
| `kind` | `text.insert`, `text.delete`, `meta.set`, etc. |
| `payload` | Kind-specific body. Inserts carry an anchor item ID and text. Deletes carry target item IDs. |

Bob's two operations in this scenario:

```json
{
  "opId": "bob:1",
  "docId": "note-42",
  "clientId": "bob",
  "lamport": 1,
  "baseRev": 7,
  "deps": [],
  "kind": "text.insert",
  "payload": { "after": "a7", "text": " (draft)" }
}
```

```json
{
  "opId": "bob:2",
  "docId": "note-42",
  "clientId": "bob",
  "lamport": 2,
  "baseRev": 7,
  "deps": ["bob:1"],
  "kind": "text.insert",
  "payload": { "after": "r7", "text": "\n- hiring" }
}
```

Note that Bob's local Lamport clock advances after `bob:1`, so `bob:2` has `lamport: 2`. Alice's `alice:1` and Bob's `bob:1` are concurrent and both have `lamport: 1`.

### 4.3 Client state

```json
{
  "clientId": "alice",
  "docId": "note-42",
  "baseRev": 7,
  "lamport": 1,
  "doc": "<text CRDT root>",
  "outbox": [
    { "op": "<operation>", "state": "pending", "attempts": 0, "nextRetryAt": 0 }
  ],
  "knownSeqs": [1, 2, 3, 4, 5, 6, 7],
  "appliedOpIds": ["alice:0"],
  "pendingConfirmation": ["alice:1"]
}
```

Outbox entry states:

```text
pending -> in-flight -> confirmed
   ^          |
   +----------+  (timeout, network error, or app restart)
```

`confirmed` entries are removed from the outbox only after either a push acknowledgement or a pull result proves the operation is in the server log.

### 4.4 Server state

```json
{
  "docId": "note-42",
  "headSeq": 7,
  "log": [ { "seq": 1, "op": "..." }, "...", { "seq": 7, "op": "..." } ],
  "opIndex": { "alice:0": 1, "...": "..." },
  "snapshot": "<materialized text at headSeq>"
}
```

The server must persist three things in a single transaction per push: the appended log entries, the `headSeq` bump, and the `opIndex` inserts. If any of those is not atomic, a crash between commit and response can create a hole that breaks deduplication.

---

## 5. Protocol

### 5.1 Push

```http
POST /v1/docs/note-42/ops
Content-Type: application/json

{
  "clientId": "alice",
  "baseRev": 7,
  "ops": [ { "opId": "alice:1", "...": "..." } ]
}
```

Successful response:

```json
{
  "docId": "note-42",
  "acks": [ { "opId": "alice:1", "seq": 8 } ],
  "headSeq": 8
}
```

Rules:

- Operations are validated for authentication, document ACL, schema, size, and presence of `deps`.
- `baseRev` being older than `headSeq` does **not** reject fine-grained CRDT operations. It tells the client it must pull the gap.
- `opId` is looked up in `opIndex` before assignment. A duplicate returns the original `seq` and creates no new log entry.
- Batches are all-or-nothing. A partially accepted batch is re-sent as a whole; deduplication makes that safe.

### 5.2 Pull

```http
GET /v1/docs/note-42/ops?after=7&limit=500
```

```json
{
  "docId": "note-42",
  "ops": [
    { "seq": 8, "op": { "opId": "alice:1", "...": "..." } },
    { "seq": 9, "op": { "opId": "bob:1", "...": "..." } },
    { "seq": 10, "op": { "opId": "bob:2", "...": "..." } }
  ],
  "headSeq": 10,
  "hasMore": false
}
```

Rules:

- `after` is exclusive; the client asks for everything strictly newer than its contiguous `baseRev`.
- The client applies ops in `seq` order, skips any `opId` already in `appliedOpIds`, and records every returned `seq` in `knownSeqs`.
- Any outbox entry whose `opId` appears in the pull result is marked confirmed and removed.
- After each page, advance `baseRev` while `knownSeqs` contains `baseRev + 1`.

### 5.3 Acknowledgement semantics

An acknowledgement is a hint that speeds up outbox cleanup; it is not the truth. The truth is the server log. This distinction is the core defense against a lost acknowledgement:

- Push acknowledgement arrives: mark the op confirmed, remove from outbox, record its `seq`, advance `baseRev` if contiguous.
- Push acknowledgement is lost: leave the op in the outbox, retry with backoff.
- Pull shows the op: mark it confirmed even if no push acknowledgement ever arrived.

### 5.4 Idempotency and retry

- Retry on timeout, connection reset, 5xx, and app restart with a pending outbox.
- Backoff: 1 s, 2 s, 4 s, 8 s, capped at 30 s, with jitter.
- Never generate a new `opId` for a retry.
- A user action that creates a genuinely new edit always gets a new `opId`; only re-sends reuse one.
- A pull is also scheduled on reconnect and after every successful push, so a lost acknowledgement is resolved within one round trip even if push responses keep failing.

---

## 6. Merge rules

### 6.1 Text CRDT

- Every inserted character or run carries an immutable item ID.
- Every insert names the item it was placed after (`after`).
- Deletes create tombstones; they do not remove the anchor.
- The visible string is produced by a depth-first traversal of the anchor tree.
- Concurrent inserts sharing the same anchor are ordered by `(lamport DESC, clientId DESC, opId DESC)`.
- Applying an operation twice is a no-op because its `opId` is in `appliedOpIds`.

### 6.2 Determinism invariant

For a fixed set of operations, the resulting text is identical regardless of the order in which a client applies them. Server `seq` order is used for bookkeeping and catch-up, but it is not allowed to influence the merge result. This is what lets Alice and Bob converge even though they learn about each other's edits at different times and in different orders.

For the scenario, `alice:1` and `bob:1` share anchor `a7` and both have `lamport: 1`. Since `"bob" > "alice"`, Bob's insert is placed first:

```text
Agenda (draft) - budget
```

`bob:2` is anchored to a different item (`r7`), so it is unaffected and appends:

```text
Risks
- hiring
```

Canonical final text:

```text
Meeting notes
Agenda (draft) - budget
Risks
- hiring
```

### 6.3 Non-text fields

Titles, tags, and other scalar metadata use last-writer-wins with the same logical ordering: higher `lamport` wins, then higher `clientId`, then higher `opId`. Tags are modeled as an add/remove set (OR-Set), not an array, so concurrent additions both survive. The UI shows a non-blocking "Merged changes" notice for these fields; it does not show a modal conflict dialog, because no edit is discarded.

---

## 7. The scenario, step by step

### Timeline

| Step | Network | Alice | Bob | Server |
|---|---|---|---|---|
| 0 | Online before the scenario | `baseRev` 7, no pending ops | `baseRev` 7, no pending ops | `headSeq` 7 |
| 1 | Both offline | First local save (`alice:1`) | Unchanged | Unchanged |
| 2 | Both offline | Waiting | First local saves (`bob:1`, `bob:2`) | Unchanged |
| 3 | Alice reconnects | Push `alice:1`; receives nothing | Offline | Appends `seq` 8; sends ack |
| 4 | Ack lost | Times out; op stays pending | Offline | Unchanged |
| 5 | Alice still online | Retries; dedupe returns `seq` 8 | Offline | No new entry |
| 6 | Bob reconnects | Idle, `baseRev` 8 | Pushes `bob:1`, `bob:2` | Appends `seq` 9, 10 |
| 7 | Both online | Pulls after 8; applies Bob's ops | Pulls after 7; applies Alice's op | Serves log |
| 8 | Steady state | Final text, `baseRev` 10 | Final text, `baseRev` 10 | Canonical final text |

### Step 0: Shared starting point

Both clients previously synced through revision 7.

| View | State |
|---|---|
| Alice | Text below, `baseRev` 7, outbox empty, `knownSeqs` 1-7 |
| Bob | Text below, `baseRev` 7, outbox empty, `knownSeqs` 1-7 |
| Server | `headSeq` 7, log entries 1-7 |

```text
Meeting notes
Agenda
Risks
```

### Step 1: Alice's first local save (offline)

Alice places the caret after the final `a` of `Agenda` and types ` - budget`. The editor creates `alice:1` (`after: a7`, `lamport: 1`, `baseRev: 7`, no deps).

The local save transaction writes the CRDT update, appends `alice:1` to the outbox as `pending`, and persists the new snapshot. No network request is attempted because the device is offline.

| View | State |
|---|---|
| Alice text | See below |
| Alice outbox | `alice:1` pending, attempts 0 |
| Alice `baseRev` | 7 |
| Alice UI | "Saved locally" and "1 change pending" |
| Bob | Unchanged |
| Server | Unchanged, `headSeq` 7 |

```text
Meeting notes
Agenda - budget
Risks
```

Important: "saved" means durable locally, not confirmed by the server. The UI must not claim "synced".

### Step 2: Bob's first local save (offline)

Bob concurrently makes two edits: he inserts ` (draft)` after the same `a7`, then adds `- hiring` at the end of the document after `r7`. Because his Lamport clock advances locally, the second operation is `lamport: 2` and depends on `bob:1`.

| View | State |
|---|---|
| Bob text | See below |
| Bob outbox | `bob:1` pending, `bob:2` pending (depends on `bob:1`) |
| Bob `baseRev` | 7 |
| Bob UI | "Saved locally" and "2 changes pending" |
| Alice | Unchanged from step 1 |
| Server | Unchanged, `headSeq` 7 |

```text
Meeting notes
Agenda (draft)
Risks
- hiring
```

Alice and Bob have now made concurrent edits without seeing each other. Neither client has any knowledge of the other's operations.

### Step 3: Alice reconnects and pushes

Alice's network returns. The sync engine moves `alice:1` from `pending` to `in-flight` and sends:

```json
{
  "clientId": "alice",
  "baseRev": 7,
  "ops": [ { "opId": "alice:1", "docId": "note-42", "clientId": "alice",
             "lamport": 1, "baseRev": 7, "deps": [],
             "kind": "text.insert",
             "payload": { "after": "a7", "text": " - budget" } } ]
}
```

The server authenticates Alice, checks the note ACL, validates the schema, confirms `bob`-level deps are irrelevant here, and commits atomically:

| Server field | Value |
|---|---|
| `seq` assigned | 8 |
| `headSeq` | 8 |
| `opIndex["alice:1"]` | 8 |
| Log | 1-8, with `alice:1` at 8 |

The server prepares:

```json
{
  "docId": "note-42",
  "acks": [ { "opId": "alice:1", "seq": 8 } ],
  "headSeq": 8
}
```

The response is then lost: the connection drops or the client times out before reading it. The server has committed the operation; Alice does not know that.

### Step 4: Acknowledgement lost

Alice's sync engine hits the request timeout. It moves `alice:1` back to `pending`, increments `attempts`, and schedules a retry. State is unchanged on the server and on Bob's device.

| View | State |
|---|---|
| Alice text | Unchanged, still `Agenda - budget` |
| Alice outbox | `alice:1` pending, attempts 1 |
| Alice `baseRev` | 7 |
| Alice UI | Brief "Syncing..." then "1 change not yet confirmed", not "Sync failed", and not "Synced" |
| Bob | Offline, unchanged |
| Server | `headSeq` 8, `alice:1` at `seq` 8 |

The operation is safe in two places: Alice's durable outbox and the server log. The only missing thing is a message.

### Step 5: Alice retries; idempotency absorbs the duplicate

After backoff, Alice sends the identical envelope with the same `opId`.

The server checks `opIndex["alice:1"]` first, finds `8`, and does not append anything. It returns the cached result:

```json
{
  "docId": "note-42",
  "acks": [ { "opId": "alice:1", "seq": 8 } ],
  "headSeq": 8
}
```

Alice marks `alice:1` confirmed, removes it from the outbox, adds 8 to `knownSeqs`, and advances `baseRev` to 8 because 1-8 are contiguous and known.

| View | State |
|---|---|
| Alice text | Still `Agenda - budget` (she has not pulled Bob's edits yet) |
| Alice outbox | Empty |
| Alice `baseRev` | 8 |
| Alice UI | "All changes synced" |
| Bob | Offline, unchanged |
| Server | `headSeq` 8, no duplicate entry |

If this retry response were also lost, Alice's next pull would return `alice:1` at `seq` 8, and the pull itself would confirm the op. The retry and the pull are redundant on purpose.

### Step 6: Bob reconnects and pushes

Bob's device comes online. His outbox contains `bob:1` and `bob:2`. He sends both in one batch with `baseRev: 7`.

The server accepts them because they are fine-grained CRDT operations and their deps are satisfied locally within the batch (`bob:2` depends on `bob:1`, which precedes it in the batch). A stale `baseRev` is a pull hint, not a rejection reason.

| Server field | Value |
|---|---|
| `seq` for `bob:1` | 9 |
| `seq` for `bob:2` | 10 |
| `headSeq` | 10 |
| `opIndex["bob:1"]` | 9 |
| `opIndex["bob:2"]` | 10 |
| Log | 1-10, with Alice at 8 and Bob at 9, 10 |

Bob receives acknowledgements for 9 and 10. He removes both from his outbox. However, he cannot advance `baseRev` past 7, because `seq` 8 (`alice:1`) is still unknown to him and `baseRev` must stay contiguous. He therefore schedules an immediate pull.

| View | State |
|---|---|
| Bob text | Still `Agenda (draft)` and `- hiring`; he has not applied Alice's insert |
| Bob outbox | Empty |
| Bob `baseRev` | 7 (gap at 8 blocks advancement) |
| Bob UI | "Your changes are safe, catching up..." |
| Alice | Online, `baseRev` 8, idle |
| Server | `headSeq` 10 |

This is a deliberate design point: acknowledging your own writes does not mean you are caught up with the document.

### Step 7: Both pull and converge

Alice pulls:

```http
GET /v1/docs/note-42/ops?after=8
```

She receives `seq` 9 and 10. She applies `bob:1` and `bob:2`, records 9 and 10 as known, and advances `baseRev` to 10. Her CRDT now contains all four concurrent operations and renders the canonical text.

Bob pulls:

```http
GET /v1/docs/note-42/ops?after=7
```

He receives `seq` 8, 9, and 10. He applies `alice:1` at 8, deduplicates his own `bob:1` and `bob:2` by `opId`, records 9 and 10 as known, and advances `baseRev` to 10. His CRDT now contains the same set and renders the same canonical text.

### Step 8: Steady state

| View | Text | Outbox | `baseRev` |
|---|---|---|---|
| Alice | Canonical final | Empty | 10 |
| Bob | Canonical final | Empty | 10 |
| Server | Canonical final | n/a | `headSeq` 10 |

```text
Meeting notes
Agenda (draft) - budget
Risks
- hiring
```

---

## 8. What each sees after reconnecting

### Alice

1. **Offline:** "Offline. Changes save to this device." She types ` - budget`; the note shows it immediately and the status reads "Saved locally - 1 change pending".
2. **Reconnect:** "Syncing 1 change..." Her operation goes in flight.
3. **Lost acknowledgement:** after the timeout, the status becomes "Still syncing - your change is safe on this device." It does not say "Failed" and does not offer to discard the edit.
4. **Retry succeeds:** "All changes synced." Her own text is unchanged at this moment.
5. **Pull arrives:** the string ` (draft)` appears between `Agenda` and ` - budget`, and `- hiring` appears under `Risks`. A non-blocking notice says "Merged 2 changes from Bob." Her caret, which was after `budget`, stays after `budget` because the selection is anchored to an item ID rather than a character offset.
6. **Final:** the note below; status "Synced"; one pending-operation count of zero.

```text
Meeting notes
Agenda (draft) - budget
Risks
- hiring
```

### Bob

1. **Offline:** "Saved locally - 2 changes pending." He sees his own `Agenda (draft)` and `- hiring`.
2. **Reconnect:** "Syncing 2 changes..."
3. **Push accepted:** "Your changes are safe - catching up..." This wording matters because his `baseRev` is still behind the server head.
4. **Pull arrives:** ` - budget` is inserted after his `(draft)`, and a notice says "Merged 1 change from Alice."
5. **Final:** the same text as Alice; status "Synced"; outbox empty.

```text
Meeting notes
Agenda (draft) - budget
Risks
- hiring
```

### Server

The server holds the canonical merged text at `headSeq` 10, with the log `[alice:1 @ 8, bob:1 @ 9, bob:2 @ 10]`. It never needed a conflict dialog, never overwrote an operation, and never created a duplicate from Alice's retry.

### Side-by-side

| Moment | Alice sees | Bob sees |
|---|---|---|
| Before any reconnect | `Agenda - budget` | `Agenda (draft)` plus `- hiring` |
| After own push confirmed | `Agenda - budget`, "Synced" | `Agenda (draft)` plus `- hiring`, "Catching up" |
| After pull | Final merged text, "Merged 2 changes from Bob" | Final merged text, "Merged 1 change from Alice" |
| Steady state | Final merged text | Final merged text |

Both users end with the same content. Neither sees a blocking conflict warning, because both edits were preserved. The only conflict is ordering within the same line, resolved deterministically.

---

## 9. Why the lost acknowledgement is harmless

| Failure | Detection | Recovery | User impact |
|---|---|---|---|
| Server committed but response lost | Push timeout | Retry the same `opId`; server dedupes | Brief "not yet confirmed"; no data loss |
| Retry response also lost | Timeout again | Pull returns the op; pull confirms it | Slightly longer "not yet confirmed" |
| Push never reached server | Timeout | Retry commits it once | Same as a normal delayed save |
| Duplicate push after reconnect | `opIndex` hit | Return cached `seq`, append nothing | None |
| Client restarts with pending outbox | Durable outbox reload | Resend with same `opId` | "Resuming sync" |
| Client advances `baseRev` over a gap | Contiguity check | Forced pull of missing `seq` | "Catching up" |
| Pull response duplicated | `appliedOpIds` check | No-op apply | None |
| Server crash between log append and ack | Timeout | Atomic commit plus dedupe | None |
| Stale `baseRev` on push | Server accepts CRDT ops | Client pulls the gap | None |

Key guarantees:

- **No edit is lost** once it is durably in the local outbox.
- **No edit is applied twice** because every application is keyed by `opId`.
- **No acknowledgement loss blocks progress** because pull is an independent confirmation channel.
- **No merge depends on arrival order** because the CRDT ordering key is intrinsic to the operations.

---

## 10. Implementation plan

### Phase 1: Local durability

- [ ] Define the local schema: note snapshot, op log, outbox, `baseRev`, `knownSeqs`, `appliedOpIds`.
- [ ] Implement the single transaction that applies an edit, appends to the outbox, and updates the snapshot.
- [ ] Add crash-recovery test: kill the process immediately after save; pending ops must reappear.
- [ ] Add the status model: `offline`, `saved-local`, `pending`, `in-flight`, `confirmed`, `catching-up`, `synced`.

### Phase 2: Operation and CRDT layer

- [ ] Implement item IDs, anchors, tombstones, and the deterministic sibling ordering.
- [ ] Implement `apply(op)` as idempotent by `opId`.
- [ ] Implement local Lamport clock increments and `deps` generation.
- [ ] Add property tests: random operation sets applied in random orders must render identically.
- [ ] Implement selection anchoring so carets survive remote inserts.

### Phase 3: Server log and idempotency

- [ ] Schema: `ops(doc_id, seq, op_id, payload)`, unique `(doc_id, op_id)`, unique `(doc_id, seq)`.
- [ ] Single transaction for append, `headSeq` bump, and `opIndex` insert.
- [ ] Push endpoint that checks `opIndex` before assigning `seq`.
- [ ] Pull endpoint with `after`, `limit`, `headSeq`, and `hasMore`.
- [ ] ACL and auth checks on both endpoints; bind `clientId` to the authenticated device.

### Phase 4: Sync engine

- [ ] Outbox state machine with backoff and jitter.
- [ ] Push batching, respecting `deps` order inside a batch.
- [ ] Pull on reconnect, after push, on a timer, and on app foreground.
- [ ] Contiguous `baseRev` advancement; never skip a gap.
- [ ] Treat pull results as acknowledgements for matching outbox `opId`s.
- [ ] Surface "catching up" when local `baseRev` is behind `headSeq`.

### Phase 5: Merge UX

- [ ] Non-blocking "Merged N changes from <user>" notice.
- [ ] Activity/history view showing author and server order.
- [ ] Scalar-field conflict policy and tag OR-Set.
- [ ] CRDT-aware undo that removes only the local user's contribution.
- [ ] Remote presence and cursor rendering, gated to the online case.

### Phase 6: Hardening

- [ ] Snapshot/compaction with a retention window or snapshot-based catch-up for clients behind the window.
- [ ] Max op size, max batch size, rate limits, and payload validation.
- [ ] Telemetry: push retries, dedupe hits, pull gaps, merge notices, outbox age.
- [ ] Chaos tests that drop 100% of acknowledgements for a fixed interval.

---

## 11. Test plan

| ID | Test | Expected result |
|---|---|---|
| T1 | Push the same `opId` twice | One log entry; both responses carry the same `seq` |
| T2 | Drop the first push response, then retry | No duplicate entry; client confirms on retry |
| T3 | Drop all push responses, then pull | Pull confirms the op; outbox drains |
| T4 | Alice and Bob insert at the same anchor offline | Both converge to the same sibling order |
| T5 | Server crashes after commit, before response | Retry dedupes; no hole in `seq` |
| T6 | Client pushes while behind server head | Accepts ops, keeps `baseRev` behind, pulls gap, then advances |
| T7 | Pull returns ops already applied locally | No visual change; no duplicate text |
| T8 | Random op sets applied in random orders | Identical rendered text every time |
| T9 | Kill client with pending outbox, restart | Pending ops resend with original `opId`s |
| T10 | Pull pagination across a gap | `baseRev` advances only contiguously |
| T11 | Client offline beyond compaction window | Snapshot catch-up rebases without losing local pending ops |
| T12 | Concurrent tag adds and title edits | Tags unite; title uses LWW ordering; notice shown |
| T13 | Long-running offline edit session | Outbox growth bounded by batching/compaction policy |
| T14 | Unauthorized push pretending to be another `clientId` | Rejected; no log entry |

Acceptance criteria for the scenario in this document:

- Alice and Bob finish with byte-identical text.
- The server log contains exactly one `alice:1` at `seq` 8, one `bob:1` at `seq` 9, and one `bob:2` at `seq` 10.
- Alice's outbox and Bob's outbox are empty.
- Both `baseRev` values are 10.
- No user-visible error or blocking conflict dialog appears.

---

## 12. Operational concerns

- **Compaction:** keep enough history to serve clients behind the oldest supported `baseRev`, or require them to fetch a snapshot and rebase pending operations on top. A client with pending operations must never discard them during snapshot catch-up.
- **Idempotency retention:** keep `opId` to `seq` mappings at least as long as a client could plausibly retry. Tie retention to the same window as the operation log.
- **Auth and identity:** `clientId` is a device identifier issued by the server. Never trust a client-supplied identifier without binding it to the authenticated session.
- **Clock hygiene:** ordering uses Lamport clocks only. Wall-clock timestamps are for display and analytics, never for merge decisions.
- **Deletion semantics:** note deletion is a tombstone operation. If a delete races with an edit, define and test the policy explicitly; do not let a generic LWW rule silently discard text.
- **Observability:** alert on sustained outbox age, dedupe spikes, and pull gaps. A rising dedupe rate can indicate aggressive retries; a rising gap rate can indicate a server transaction or pagination bug.
- **Privacy:** operation logs contain user text. Apply the same encryption-at-rest and retention policy as note snapshots.

---

## 13. Decisions to lock before build

1. **CRDT library vs. in-house:** Yjs, Automerge, or a small purpose-built sequence CRDT. The protocol above works with any of them; the in-house path costs more test effort.
2. **Server acceptance of stale `baseRev`:** confirmed for fine-grained CRDT ops. If any operation kind is coarse-grained, it must use a conditional push (`If-Match: rev`) and return 409 with a rebase path.
3. **Compaction horizon and snapshot endpoint shape.**
4. **Conflict notice tone:** silent merge with an activity log, or a visible "Merged changes" toast. This plan assumes the toast.
5. **Offline retention limit:** maximum outbox size and whether the editor degrades to read-only when exceeded.
6. **Multi-device identity:** one `clientId` per device, with the same user allowed several concurrent clients.

---

## Appendix A: End-to-end sequence

```mermaid
sequenceDiagram
    participant A as Alice (offline)
    participant S as Server
    participant B as Bob (offline)

    Note over A,B: baseRev = 7, headSeq = 7
    A->>A: Save locally: alice:1 (after a7, lamport 1)
    B->>B: Save locally: bob:1 (after a7, lamport 1)
    B->>B: Save locally: bob:2 (after r7, lamport 2)

    A->>S: Push alice:1 (baseRev 7)
    S->>S: Append seq 8; opIndex[alice:1] = 8
    S--xA: Ack (lost)

    A->>A: Timeout; keep alice:1 pending
    A->>S: Retry alice:1
    S->>S: opIndex hit; no new entry
    S->>A: Ack seq 8
    A->>A: baseRev = 8; outbox empty

    B->>S: Push bob:1, bob:2 (baseRev 7)
    S->>S: Append seq 9, 10; headSeq = 10
    S->>B: Acks seq 9, 10
    B->>B: outbox empty; baseRev stays 7 (gap at 8)

    A->>S: Pull after 8
    S->>A: seq 9, 10
    A->>A: Apply B's edits; baseRev = 10

    B->>S: Pull after 7
    S->>B: seq 8, 9, 10
    B->>B: Apply seq 8; dedupe 9, 10; baseRev = 10

    Note over A,B: Both render the canonical merged text
```

## Appendix B: Canonical state after the scenario

```json
{
  "docId": "note-42",
  "headSeq": 10,
  "text": "Meeting notes\nAgenda (draft) - budget\nRisks\n- hiring",
  "log": [
    { "seq": 8,  "opId": "alice:1", "lamport": 1 },
    { "seq": 9,  "opId": "bob:1",   "lamport": 1 },
    { "seq": 10, "opId": "bob:2",   "lamport": 2 }
  ],
  "opIndex": { "alice:1": 8, "bob:1": 9, "bob:2": 10 },
  "clients": {
    "alice": { "baseRev": 10, "outbox": [], "lastKnownHead": 10 },
    "bob":   { "baseRev": 10, "outbox": [], "lastKnownHead": 10 }
  }
}
```
