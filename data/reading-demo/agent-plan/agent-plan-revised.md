# Offline Sync Plan for a Shared Notes Editor

## 1. Summary

This plan uses an **operation-based sequence CRDT** for note text, with the server acting as a durable relay and merge point. Alice and Bob can edit while offline. When they reconnect, each uploads changes made against the last state they saw; the server merges those changes without needing a central lock or a real-time connection between the two people.

The key property is:

> Applying the same set of changes in any order, with duplicates, produces the same final note on every replica.

Reconnect order changes what each person sees **during** the sync, but not the final converged text.

### Guarantees

- Offline edits are applied locally immediately and queued durably.
- Every acknowledged change is stored on the server and is not lost.
- Concurrent insertions are preserved; deletions leave tombstones.
- Conflicts merge deterministically, not by whole-document last-write-wins.
- Every device eventually reaches the same text and version vector.
- A human-readable conflict indicator can be shown without inserting marker text into the note.
- A lost acknowledgement does not create duplicate text: retries are idempotent and replay the original acknowledgement.

### Non-goals

- The CRDT does not guarantee that a merged sentence is semantically what either author intended. It preserves edits and positions; the UI flags concurrent changes for review.
- This is not real-time multi-cursor editing while offline. Presence and live cursors require connectivity.
- Attachments and binary files are out of scope here; they would use a separate content-addressed blob store.

---

## 2. Architecture

```text
Alice device ─────┐
                  ├── HTTPS /sync ── Sync service ── Postgres
Bob device ───────┘          │             │
                             │             ├── note snapshots
                             │             └── append-only change log
                             │
                             └── WebSocket "note.updated" (sequence number only)

Alice device ────── local SQLite/IndexedDB: snapshot + change log + outbox
Bob device ──────── local SQLite/IndexedDB: snapshot + change log + outbox
```

The server:

- authenticates the device and checks note membership;
- validates and deduplicates changes;
- appends accepted changes to a per-note log;
- merges them into the canonical CRDT snapshot;
- returns any changes the device has not seen;
- broadcasts a lightweight notification so other online devices pull.

The server does **not** rewrite text with a three-way diff. It replays CRDT primitives. That is what makes offline reconnection order irrelevant to the final result.

---

## 3. Data Model

### 3.1 Document state

A note is an ordered sequence CRDT:

- Each character or text element has a unique ID such as `A:2.3` (author, change counter, primitive index).
- Each element has an `after` anchor: the ID of the element it was inserted after.
- Deleted elements remain as **tombstones** so that concurrent inserts can still refer to them.
- A visible string is produced by traversing the tree depth-first and skipping deleted elements, while still traversing their children.

Each replica stores:

- **Snapshot**: the element tree, including tombstones.
- **Version vector (VV)**: how many changes from each author have been seen.
- **Change log**: accepted changes used for deduplication and rebuilds.
- **Outbox**: locally authored changes not yet acknowledged by the server.
- **Server cursor**: the last server commit sequence number seen.

Version vector notation:

```text
VV = {S:12, A:3, B:2}
```

This means the replica has seen all 12 base changes from the server replica `S`, all 3 changes from Alice, and all 2 changes from Bob.

### 3.2 Change format

A change is one user action containing one or more primitives. Each primitive has its own ID. For example, Alice adding `" 6pm"` after the last `y` of `Friday`:

```json
{
  "change_id": "A:2",
  "note_id": "n_123",
  "author": "A",
  "lamport": 14,
  "deps": {"S": 12, "A": 1, "B": 0},
  "ops": [
    {"op_id": "A:2.1", "kind": "insert", "after": "bf6", "value": " "},
    {"op_id": "A:2.2", "kind": "insert", "after": "A:2.1", "value": "6"},
    {"op_id": "A:2.3", "kind": "insert", "after": "A:2.2", "value": "p"},
    {"op_id": "A:2.4", "kind": "insert", "after": "A:2.3", "value": "m"}
  ]
}
```

A deletion:

```json
{"op_id": "B:1.1", "kind": "delete", "target": "bf1"}
```

`deps` is the author's version vector immediately before the change. It establishes causality: Alice's second change depends on her first change, but not on Bob's changes.

Change IDs and primitive IDs are also idempotency keys. A retry must reuse the same IDs rather than mint new ones.

### 3.3 Local storage

```text
notes(id, snapshot_blob, vv_json, server_seq, updated_at)
changes(note_id, author, counter, lamport, deps_json, payload_json, ack_state)
outbox(note_id, author, counter, payload_json, created_at)
conflict_ui(note_id, block_id, dismissed_at)
```

- `changes` is the local applied log.
- `outbox` is the durable upload queue. A change stays here until an acknowledgement is received.
- `conflict_ui` is local-only and never synced.

### 3.4 Server storage

```text
notes(id, snapshot_blob, vv_json, last_seq, updated_at)
commits(note_id, seq, change_id, author, counter, lamport,
        deps_json, payload_json, created_at,
        UNIQUE(note_id, author, counter))
commit_ops(note_id, op_id PRIMARY KEY, change_id, payload_json)
note_members(note_id, user_id, role)
device_cursors(note_id, device_id, last_seen_seq, last_push_seq)
```

- `commits` is append-only.
- `seq` is the server commit sequence, incremented once per accepted change batch.
- A commit and the corresponding snapshot update are written in one database transaction.
- The unique constraints are the server-side duplicate-write guard. A retry of an already committed change finds the existing row and returns its original acknowledgement instead of creating another commit.
- `device_cursors` helps with diagnostics and delta delivery; correctness comes from op IDs and version vectors.

---

## 4. Merge Rules

### 4.1 Idempotency

Every primitive is deduplicated by `op_id`, and every change is deduplicated by `(note_id, author, counter)`. Receiving the same change twice is a no-op.

The server enforces this with unique constraints inside the same transaction that updates the snapshot. If a client retries a change that is already committed, the server:

1. finds the existing commit;
2. does **not** append another commit;
3. does **not** reapply the primitives;
4. returns the stored acknowledgement with the original `server_seq`.

This specifically handles the case where the server saved a change but the HTTP response was lost before the device received it. The client cannot know whether the server committed, so it retries the same outbox entry; the server resolves the ambiguity without duplicating text.

### 4.2 Causality

A change is applied only when its `deps` vector is satisfied. If dependencies are missing, the receiver buffers it or asks for a snapshot. Because Alice and Bob both start from the same base, Bob's changes can be merged at the server even though Bob has not seen Alice's changes: Bob's dependencies refer to the base, not to Alice.

### 4.3 Insert

An insert creates a new element after its anchor. It is visible immediately, even if the anchor is already tombstoned. This is how concurrent text can survive a deletion.

Siblings at the same anchor are ordered by:

```text
(lamport, author, primitive_index) descending
```

Descending order makes a newer insertion appear immediately after its anchor, before older siblings. The tie-break is deterministic even if device clocks are wrong or authors reconnect in a different order.

### 4.4 Delete

A delete marks the target element as deleted but keeps it in the tree. Children of a deleted element are still traversed. This preserves the positions of concurrent inserts.

### 4.5 Visible text

```text
emit(node):
  if node is not deleted:
    append node.value
  for child in children(node) sorted by (lamport, author, index) descending:
    emit(child)
```

Start from the root. Tombstones produce no character, but traversal continues into their children.

### 4.6 Metadata

If the product also has a title, pinned flag, or folder, each such field is a separate last-write-wins register using the same `(lamport, author)` tie-break. The body text uses the CRDT above. A losing metadata value may be kept in history, but it does not affect convergence.

### 4.7 Conflict detection

Conflict detection is a **UI concern**, separate from merging. The client marks a block as concurrent when both a local change and a remote change have touched overlapping element ranges since their common base. The marker is not inserted into the note and is not synced, because it is not document content. Dismissing it is local. Editing the merged text is a new CRDT change.

---

## 5. Worked Scenario

### Base state, `S0`

Both people are online and fully synced. The note is at server commit `seq = 12`, Lamport clock `12`, and version vector:

```text
VV = {S:12, A:0, B:0}
```

Visible note:

```text
# Launch

Owner: none
Launch: Friday
```

Base anchors used below:

| Symbol | Element |
|---|---|
| `bp` | space after `Owner:` |
| `bn1..bn4` | characters `n`, `o`, `n`, `e` |
| `bs` | space after `Launch:` |
| `bf1..bf6` | characters `F`, `r`, `i`, `d`, `a`, `y` |
| `be` | end-of-line anchor after `y` |

All base elements were authored by replica `S`.

### Step 0: Initial synced state

| Store | Server | Alice | Bob |
|---|---|---|---|
| Visible text | `S0` | `S0` | `S0` |
| Version vector | `{S:12, A:0, B:0}` | `{S:12, A:0, B:0}` | `{S:12, A:0, B:0}` |
| Server cursor | `12` | `12` | `12` |
| Outbox | none | `[]` | `[]` |
| Tombstones | none | none | none |
| Connection | online | online | online |

What each sees: both see the base note. There is no conflict.

---

### Step 1: Both go offline and edit independently

Both devices keep working against `S0`. Changes apply locally at once and enter the durable outbox.

#### Alice's changes

| Change | Lamport | Deps | Intent |
|---|---:|---|---|
| `A:1` | 13 | `{S:12, A:0, B:0}` | Replace `none` with `Alice` |
| `A:2` | 14 | `{S:12, A:1, B:0}` | Insert `" 6pm"` after `y` |
| `A:3` | 15 | `{S:12, A:2, B:0}` | Append line `Taxi: booked` after `be` |

Alice's visible text:

```text
# Launch

Owner: Alice
Launch: Friday 6pm
Taxi: booked
```

#### Bob's changes

| Change | Lamport | Deps | Intent |
|---|---:|---|---|
| `B:1` | 13 | `{S:12, A:0, B:0}` | Replace `Friday` with `Saturday` |
| `B:2` | 14 | `{S:12, A:0, B:1}` | Append line `Hotel: booked` after `be` |

Bob's visible text:

```text
# Launch

Owner: none
Launch: Saturday
Hotel: booked
```

#### Stores after Step 1

| Store | Server | Alice | Bob |
|---|---|---|---|
| Visible text | `S0` | Alice's local edition | Bob's local edition |
| Version vector | `{S:12, A:0, B:0}` | `{S:12, A:3, B:0}` | `{S:12, A:0, B:2}` |
| Server cursor | `12` | `12` | `12` |
| Outbox | none | `[A:1, A:2, A:3]` | `[B:1, B:2]` |
| Tombstones | none | `bn1..bn4` | `bf1..bf6` |
| Conflict flags | none | none | none |

What each sees:

- Alice sees her own changed note, with a local "3 changes pending" state. She does not see Bob's Saturday or Hotel line.
- Bob sees his own changed note, with "2 changes pending." He does not see Alice's owner change, `6pm`, or Taxi line.
- The server is still at `S0`; it knows nothing about either offline edit.

---

### Step 2: Alice reconnects first

Alice's device detects connectivity and runs a combined push/pull.

#### 2.1 Alice pushes

```http
POST /v1/notes/n_123/sync
Authorization: Bearer <alice-token>
Idempotency-Key: alice-laptop:A:1-3

{
  "device_id": "alice-laptop",
  "since_seq": 12,
  "vv": {"S": 12, "A": 3, "B": 0},
  "changes": [A:1, A:2, A:3]
}
```

The server checks:

- Alice is a member of note `n_123`.
- The change IDs are new for this note.
- `A:1` depends only on base `S:12`; `A:2` depends on `A:1`; `A:3` depends on `A:2`.
- Payloads are within size limits.

All three are accepted as server commit `seq = 13`.

#### 2.2 Server durably stores `S1`

The server applies Alice's changes to `S0`:

```text
# Launch

Owner: Alice
Launch: Friday 6pm
Taxi: booked
```

Server state:

| Field | Value |
|---|---|
| Commit sequence | `13` |
| Version vector | `{S:12, A:3, B:0}` |
| Change log | base commits `1..12`, plus commit `13 = [A:1, A:2, A:3]` |
| Tombstones | `bn1..bn4` (`none`) |
| Device cursors | Alice `12 -> 13`; Bob `12` |
| Snapshot | `S1` |

The commit and snapshot are durable before the server writes the HTTP response.

#### 2.3 The acknowledgement is lost

The server sends:

```json
{
  "acked": ["A:1", "A:2", "A:3"],
  "server_seq": 13,
  "vv": {"S": 12, "A": 3, "B": 0},
  "changes": []
}
```

But the response is lost in transit: a dropped connection, a dead Wi-Fi link, or an app suspension after the server commit. Alice's device sees a timeout, not a rejection.

The following states are now true at the same time:

| Store | Server | Alice | Bob |
|---|---|---|---|
| Visible text | `S1` | Alice's local edition | Bob's local edition |
| Version vector | `{S:12, A:3, B:0}` | `{S:12, A:3, B:0}` | `{S:12, A:0, B:2}` |
| Server cursor | `13` | still `12` | `12` |
| Outbox | none | still `[A:1, A:2, A:3]` | `[B:1, B:2]` |
| Tombstones | `bn1..bn4` | `bn1..bn4` | `bf1..bf6` |
| Connection | online | reconnecting | offline |

The important distinction is:

- Alice's **version vector** includes `A:3` because the changes were applied locally.
- Alice's **server cursor** is still `12` because she never received the acknowledgement.
- Her **outbox** still contains `A:1..A:3` because unacknowledged does not mean unapplied.
- The server has **one** commit, `13`, not two.

What Alice sees during this interval:

- Her note text is still exactly her edited text. Nothing is rolled back, so typing does not appear to vanish.
- The sync indicator changes from "Syncing" to "Retrying" with the still-pending count, for example "3 changes pending; retrying in 2s."
- There is no duplicate text. The app has not added `Alice` twice, `6pm` twice, or a second Taxi line.
- She is not told the edit failed, because the client cannot know whether the server committed. The correct UI message is "Saved locally; waiting for server confirmation."

#### 2.4 Alice retries the same push

Alice's client uses exponential backoff with jitter. On the next attempt it sends the **same** request, with the **same** change IDs and the same idempotency key:

```http
POST /v1/notes/n_123/sync
Authorization: Bearer <alice-token>
Idempotency-Key: alice-laptop:A:1-3

{
  "device_id": "alice-laptop",
  "since_seq": 12,
  "vv": {"S": 12, "A": 3, "B": 0},
  "changes": [A:1, A:2, A:3]
}
```

The server is still at `seq = 13`. On the retry it:

1. looks up `(note_id, author, counter)` for `A:1`, `A:2`, and `A:3`;
2. finds commit `13` already contains all three;
3. skips insertion, skipping a new `seq`, and skipping primitive application;
4. returns the original acknowledgement, as if the first response had arrived.

Deduplication at each layer:

| Layer | Duplicate-write guard |
|---|---|
| Client | Retry reuses outbox changes and IDs; it does not mint `A:4` for the same edit. |
| Request | Stable `Idempotency-Key` for the change batch. |
| Server | `UNIQUE(note_id, author, counter)` on `commits`; `op_id` primary key on `commit_ops`. |
| Merge | Even if a duplicate primitive reaches a replica, `op_id` dedupe makes it a no-op. |
| UI | Only acknowledged changes clear the outbox; the note is never rendered twice from a retry. |

The retry does **not** create commit `14`. The server's change log remains:

```text
commits 1..12   base
commit 13       A:1, A:2, A:3
```

Server state after the retry is unchanged:

| Field | Value |
|---|---|
| Commit sequence | `13` |
| Version vector | `{S:12, A:3, B:0}` |
| Change log | base `1..12`, commit `13` |
| Tombstones | `bn1..bn4` |
| Device cursors | Alice `13` after the successful retry; Bob `12` |
| Snapshot | `S1` |

#### 2.5 Stores after Alice's retry succeeds

The retry response is identical to the lost response:

```json
{
  "acked": ["A:1", "A:2", "A:3"],
  "server_seq": 13,
  "vv": {"S": 12, "A": 3, "B": 0},
  "changes": []
}
```

Alice:

- clears `A:1..A:3` from the outbox;
- sets her cursor to `13`;
- keeps the same snapshot and version vector;
- changes the UI from "Retrying" to "Synced."

| Store | Server | Alice | Bob |
|---|---|---|---|
| Visible text | `S1` | `S1` | Bob's local edition |
| Version vector | `{S:12, A:3, B:0}` | `{S:12, A:3, B:0}` | `{S:12, A:0, B:2}` |
| Server cursor | `13` | `13` | `12` |
| Outbox | none | `[]` | `[B:1, B:2]` |
| Tombstones | `bn1..bn4` | `bn1..bn4` | `bf1..bf6` |
| Conflict flags | none | none | none |

What each sees after Alice's retry:

- Alice sees her own note marked "Synced." The text is byte-for-byte the same as before the retry; only the sync state changed.
- Bob, still offline, sees only his local note and "2 changes pending."
- The server's canonical state is `S1`, with exactly one copy of Alice's changes.

If Alice closes the app while the acknowledgement is lost, the outbox is durable. On restart she retries and reaches the same result. If she keeps typing during the retry, the new edit becomes `A:4` with dependency `A:3`; the first retry acknowledges `A:1..A:3`, and `A:4` remains queued for the next sync.

---

### Step 3: Bob reconnects second

Bob's device is still at base plus his own changes. Its server cursor is `12`, and its version vector is `{S:12, A:0, B:2}`. It does not know about commit `13`.

#### 3.1 Bob pushes against the old base

```http
POST /v1/notes/n_123/sync
Authorization: Bearer <bob-token>

{
  "device_id": "bob-phone",
  "since_seq": 12,
  "vv": {"S": 12, "A": 0, "B": 2},
  "changes": [B:1, B:2]
}
```

The server is at `S1` but validates Bob's dependencies against the **base**, not against Alice's changes. `B:1` depends on `{S:12, A:0, B:0}`, which is satisfied because the base is present. Alice's changes are concurrent with Bob's, not prerequisites.

The server appends commit `seq = 14` and merges Bob's changes into `S1`.

Even though Alice's earlier acknowledgement was lost and retried, the server sends Bob only **one** commit `13` containing Alice's changes. Duplicate suppression happened before Bob ever reconnected.

#### 3.2 How the conflict merges

Before Bob's merge, around the `Launch` line, the server has:

```text
bs → [F][r][i][d][a][y] → be
```

Alice's `A:2` is already anchored after `bf6` (`y`):

```text
bs → [F][r][i][d][a][y] → ␠ 6 p m → be
```

Bob's `B:1` deletes `bf1..bf6` and inserts `Saturday` after `bs`.

The merged tree at that anchor is:

```text
bs
├─ S → a → t → u → r → d → a → y      B:1, visible, Lamport 13
└─ F → r → i → d → a → y              base, tombstones
                         └─ ␠ → 6 → p → m   A:2, visible, Lamport 14
→ be
```

Traversal skips the tombstones but descends into their children, producing:

```text
Launch: Saturday 6pm
```

Why `Saturday` comes before `6pm`: Bob's insert is a newer sibling at `bs` than the base `F` (Lamport `13` versus base `<= 12`), so descending sibling order visits it first. Alice's `6pm` is anchored to the tombstoned `y`, so it is visited after the tombstoned `Friday` subtree.

At the end of the document, both people appended a line after `be`:

```text
be
├─ Taxi: booked       A:3, Lamport 15
└─ Hotel: booked      B:2, Lamport 14
```

Both additions survive. Descending order puts Alice's Lamport-15 line first, then Bob's Lamport-14 line. Final server state `S2`:

```text
# Launch

Owner: Alice
Launch: Saturday 6pm
Taxi: booked
Hotel: booked
```

#### 3.3 Server commits and responds to Bob

Server state after commit `14`:

| Field | Value |
|---|---|
| Commit sequence | `14` |
| Version vector | `{S:12, A:3, B:2}` |
| Change log | base `1..12`, commit `13 = [A:1..A:3]`, commit `14 = [B:1, B:2]` |
| Tombstones | `bn1..bn4`, `bf1..bf6` |
| Device cursors | Alice `13`; Bob `12 -> 14` |
| Snapshot | `S2` |

Response to Bob:

```json
{
  "acked": ["B:1", "B:2"],
  "server_seq": 14,
  "vv": {"S": 12, "A": 3, "B": 2},
  "changes": ["A:1", "A:2", "A:3"]
}
```

The server sends commit `13` because Bob's cursor was `12`. Bob applies Alice's changes in causal order:

- `A:1` changes the owner to Alice;
- `A:2` adds ` 6pm` after the now-tombstoned `y`;
- `A:3` adds the Taxi line at `be`.

Bob's own `B:1` and `B:2` are already present, so if the server also returns them Bob deduplicates them by `op_id`.

#### 3.4 Stores immediately after Bob's push, before Alice pulls

| Store | Server | Alice | Bob |
|---|---|---|---|
| Visible text | `S2` | `S1` until notification | `S2` after applying Alice's changes |
| Version vector | `{S:12, A:3, B:2}` | `{S:12, A:3, B:0}` | `{S:12, A:3, B:2}` |
| Server cursor | `14` | `13` | `14` |
| Outbox | none | `[]` | `[]` |
| Tombstones | owner + Friday | owner only | owner + Friday |
| Conflict flags | server does not store UI flags | none yet | Launch line flagged |

The server broadcasts:

```json
{"type": "note.updated", "note_id": "n_123", "seq": 14}
```

Alice is online. She pulls commits since `13`, receives `B:1` and `B:2`, applies them, and sets her cursor to `14`.

#### 3.5 Final stores

| Store | Server | Alice | Bob |
|---|---|---|---|
| Visible text | `S2` | `S2` | `S2` |
| Version vector | `{S:12, A:3, B:2}` | `{S:12, A:3, B:2}` | `{S:12, A:3, B:2}` |
| Server cursor | `14` | `14` | `14` |
| Outbox | none | `[]` | `[]` |
| Tombstones | `bn1..bn4`, `bf1..bf6` | same | same |
| Conflict flags | none | Launch line flagged | Launch line flagged |

What each sees:

- Bob sees the merged note after his sync completes:

  ```text
  # Launch

  Owner: Alice
  Launch: Saturday 6pm
  Taxi: booked
  Hotel: booked
  ```

  He also sees a local banner or inline highlight on the `Launch` line: "Alice also edited this line while you were offline. Merged as `Launch: Saturday 6pm`."

- Alice sees the same text after the notification-triggered pull. She sees: "Bob also edited this line while you were offline." Her cursor and selection are anchored by element IDs, so they remain stable around the merge.

- The server stores only `S2` and the log. It does not store either person's conflict banner.

- Neither person loses text. The merged line reflects both edits, even though the semantic result is "Saturday 6pm," which may not have been exactly either person's intent. That is why the conflict flag is important.

---

### Step 4: Converged state

All replicas now have:

```text
VV = {S:12, A:3, B:2}
server_seq = 14
```

```text
# Launch

Owner: Alice
Launch: Saturday 6pm
Taxi: booked
Hotel: booked
```

Both people see identical text. The only difference is local UI: each may still have a dismissible conflict banner for the `Launch` line. Dismissing it changes only local `conflict_ui`; it does not create a CRDT change. If either person edits the line, that becomes a new change, for example `A:4`, and syncs normally.

---

## 6. Timeline of What Each Store Holds

| Moment | Server | Alice | Bob |
|---|---|---|---|
| 0. Both online | `S0`, VV `{S:12}`, seq `12` | `S0`, VV `{S:12}`, outbox `[]` | `S0`, VV `{S:12}`, outbox `[]` |
| 1. Both offline | `S0`, VV `{S:12}`, seq `12` | `S_A`, VV `{S:12,A:3}`, outbox A1-A3 | `S_B`, VV `{S:12,B:2}`, outbox B1-B2 |
| 2. Alice push commits, ack lost | `S1`, VV `{S:12,A:3}`, seq `13` | `S_A`, VV `{S:12,A:3}`, cursor `12`, outbox A1-A3 | `S_B`, VV `{S:12,B:2}`, outbox B1-B2 |
| 3. Alice retry succeeds | `S1`, VV `{S:12,A:3}`, seq `13` | `S1`, VV `{S:12,A:3}`, cursor `13`, outbox `[]` | `S_B`, VV `{S:12,B:2}`, outbox B1-B2 |
| 4. Bob pushes | `S2`, VV `{S:12,A:3,B:2}`, seq `14` | `S1` until notification | `S_B` until response |
| 5. Bob receives ack | `S2` | `S1` until pull | `S2`, outbox `[]` |
| 6. Alice pulls | `S2` | `S2` | `S2` |

If the reconnection order were reversed, the intermediate states would be different, but the final text would still be the same. Bob's `Saturday` and Alice's `6pm` would merge identically because their anchors and Lamport keys do not depend on who uploaded first.

---

## 7. What Happens on the Wire

### 7.1 Sync endpoint

```http
POST /v1/notes/{note_id}/sync
```

Request fields:

- `device_id`: stable per device.
- `since_seq`: last server commit the device has.
- `vv`: device's version vector.
- `changes`: outbox contents, in causal order.
- `Idempotency-Key`: stable key for the batch, derived from the change IDs. Optional but recommended as a second guard in front of the database constraints.

Response fields:

- `acked`: accepted change IDs.
- `server_seq`: latest server commit after this request.
- `vv`: server's version vector after the merge.
- `changes`: changes after `since_seq` that the device has not applied.

A combined push/pull endpoint avoids an extra round trip. A separate `GET /v1/notes/{id}/changes?since_seq=` is useful for a device that only needs to pull.

### 7.2 Server transaction

For each accepted batch:

1. Validate auth, membership, payload, and dependencies.
2. Check whether `(note_id, author, counter)` already exists.
3. If it exists, return the stored acknowledgement without inserting or merging.
4. Otherwise, insert commit row with a unique constraint on `(note_id, author, counter)` and `(note_id, op_id)`.
5. Merge primitives into the snapshot.
6. Update the note's version vector and `last_seq`.
7. Commit the database transaction.
8. Return the ack and send the WebSocket notification.

The ack is sent only after the database transaction is durable. If the connection drops before the ack, the device retries the same outbox; the unique constraints make the retry idempotent.

If two retries race, one transaction wins the unique constraint; the other reads the winning commit and returns its acknowledgement. The snapshot is updated once.

### 7.3 Pulling and notifications

The WebSocket message contains only the note ID and sequence number. Clients pull the actual changes over authenticated HTTPS. This avoids trusting unsolicited payloads and keeps authorization on the sync endpoint.

If a client misses notifications while suspended, it catches up with `since_seq` on foreground or reconnect.

### 7.4 Compaction

Old commits and tombstones cannot be discarded immediately because an offline device might still depend on them. The server periodically writes a snapshot at sequence `N` and may retain a bounded window of changes after `N`.

If a device's `since_seq` is older than the retained window, the server returns a snapshot reset instead of a delta:

```json
{
  "reset": true,
  "snapshot": "...",
  "vv": {"S":12, "A":42, "B":19},
  "server_seq": 87
}
```

The client replaces its local snapshot and version vector, keeps any outbox changes that are not yet acknowledged, and replays them against the reset snapshot.

---

## 8. Edge Cases and Failure Handling

| Case | Behavior |
|---|---|
| Duplicate push | Server deduplicates by `op_id` and by `(note_id, author, counter)`, then returns the same ack. No duplicate text. |
| Lost response after commit | Alice retries the same outbox; the server returns the original ack and `server_seq`; no new commit, no reapply. |
| Ack lost, then app killed | Durable outbox is replayed on restart; server deduplicates; Alice ends up with one copy of each change. |
| Retry with additional local edits | The retry acks only the original batch; later edits remain in the outbox with deps on the acknowledged batch and sync next. |
| Client crashes before ack | Outbox is durable on disk; retry on restart. |
| Missing dependency | Client buffers the change or requests a snapshot; server rejects with `409 missing_deps` if a batch is internally inconsistent. |
| Push while another user is pushing | Server serializes commits. CRDT merge is commutative, so the final state is the same. |
| Concurrent delete and insert | The insert survives at its anchor; the deleted parent remains as a tombstone. The UI may flag the region. |
| Two inserts at the same anchor | Both survive, ordered by `(lamport, author, index)` descending. |
| Device offline for a long time | Server sends a full snapshot if the device's cursor falls outside the retained log. |
| Clock skew | Wall clocks are not used for ordering. Lamport counters and author tie-breaks are authoritative. |
| Duplicate reconnect | Same sync is idempotent; cursor and outbox remain consistent. |
| One person edits after syncing | New change depends on the full version vector they have seen; normal incremental sync. |
| Server crash after commit but before broadcast | Data is durable. Clients that missed the notification catch up via `since_seq` on next sync or reconnect. |
| Metadata conflict | Separate LWW register per field, same deterministic tie-break. Body text is unaffected. |

---

## 9. User Experience

### During offline editing

- Show "Offline" and the number of pending changes.
- Apply edits locally immediately; never block typing on the network.
- Preserve undo/redo locally. Undo creates a new change; it does not rewrite history.

### On reconnect and during a lost acknowledgement

- Show "Syncing" while pushing the outbox.
- If the response is lost, show "Saved locally; retrying" rather than "Failed." The edit is durable in the outbox, but the client has not received confirmation.
- Keep the pending count visible until the retry receives an ack.
- Do not render the local change again when the ack arrives. The ack only changes sync metadata and clears the outbox.
- After a successful retry, show "Synced" and clear pending count.
- If remote changes arrive, apply them without stealing the local cursor. Anchor cursors and selections to element IDs, with fallback to nearest surviving element if the anchor is tombstoned.

For the lost-ack case specifically, Alice sees:

1. "Syncing 3 changes" while the first request is in flight.
2. "Saved locally; retrying" after the timeout. Her note still contains exactly one `Alice`, one `6pm`, and one Taxi line.
3. "Synced" after the retry. Nothing in the note changes, and no duplicate text appears.

### On conflict

- Highlight the merged line or block, not the whole note.
- Explain who else changed it and show the merged result.
- Offer "Keep merged text" (dismiss locally) or "Edit" (new change).
- Do not insert visible conflict markers into the document itself. Markers would become shared content and create more conflicts.

For this scenario:

- Alice's banner: "Bob changed the launch date while you were offline. Your time was kept: `Saturday 6pm`."
- Bob's banner: "Alice added a time to the launch date while you were offline. Merged as `Saturday 6pm`."

Both can accept the result, or one can edit it to `Friday 6pm` or `Saturday` depending on the real plan.

---

## 10. Invariants and Tests

### Invariants

1. **Convergence**: any two replicas that have applied the same set of changes have the same visible text and version vector.
2. **Idempotency**: applying a change twice has no effect.
3. **Causality**: a change is never applied before its dependencies.
4. **Durability**: an acked change is present in the server log and snapshot.
5. **No silent insertion loss**: every non-deleted inserted element remains reachable from the root.
6. **Deterministic tie-break**: sibling order depends only on Lamport value, author, and primitive index, never on wall-clock time or arrival order.
7. **Cursor stability**: local selection anchors survive remote edits where possible.
8. **Ack-loss safety**: a committed change whose response was lost produces exactly one commit and one visible copy after retry.

### Tests

- Property-based test: generate random inserts/deletes from Alice and Bob, deliver in random order with duplicates, assert convergence.
- The exact walkthrough above: assert final text is `Launch: Saturday 6pm`, `Taxi` before `Hotel`, and all VVs equal `{S:12, A:3, B:2}`.
- Ack-loss test: commit Alice's batch, drop the response, retry the same IDs, then assert `seq` is still `13`, the commit count is one, and the visible text has one Owner `Alice`, one `6pm`, and one Taxi line.
- Ack-loss crash test: kill Alice's app after the lost response and restart it; assert the outbox replays and the result is identical.
- Retry-with-new-edit test: while the ack is lost, Alice edits again; assert `A:4` remains queued after the retry acks `A:1..A:3`.
- Reverse reconnect order: Bob first, then Alice; assert the same final text.
- Network failure before ack, after commit, and during pull; assert no duplication and no loss.
- Server compaction below Bob's cursor; assert snapshot reset and successful outbox replay.
- Concurrent delete of a paragraph while another user inserts inside it; assert the insert survives and the UI flags the region.
- Long offline period with many local changes; assert batching, size limits, and progress reporting.

---

## 11. Operational Notes

- **Auth**: every sync request is authenticated; the server verifies note membership and never trusts the client's claimed author without matching it to the device/user.
- **Encryption**: TLS in transit; encrypted storage at rest for note snapshots and change payloads.
- **Limits**: cap change batch size and individual paste size; split very large pastes into multiple changes.
- **Metrics**: sync latency, outbox age, conflict rate, snapshot size, tombstone ratio, `409` rate, cursor resets, and acknowledgment-retry rate.
- **Audit**: retain the append-only change log for debugging and history. A change log entry includes author, device, Lamport, dependencies, and primitives.
- **Privacy**: conflict flags and dismissed banners are local UI state, not shared note content.

The result is an offline-first editor where Alice and Bob can work independently, reconnect in either order, and always converge on the same note without a central lock or a destructive whole-document merge.
