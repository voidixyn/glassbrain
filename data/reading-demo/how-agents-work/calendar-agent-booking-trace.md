# From Prompt to Invite: A Calendar Agent’s Booking Trace

> A detailed walkthrough of a production-style calendar agent booking a meeting. It follows one concrete request from natural-language prompt to delivered invite, then shows the decisions, timeouts, retries, and recovery paths that determine whether the result is a clean booking or a duplicate, a missing invite, or a silent failure.

This document uses a provider-neutral design. Tool names such as `calendar.freebusy` and `calendar.create_event` stand in for real APIs. Where a provider-specific feature matters, it is called out.

---

## 1. Design principles

A calendar agent is not a chat interface wrapped around a single “create event” call. It is a small distributed system with a human approval boundary.

The implementation in this walkthrough follows six rules:

1. **Parsing is not acting.** The language model extracts intent into a schema. It does not call write APIs.
2. **Deterministic code resolves time.** Dates, time zones, working hours, and conflicts are resolved by policy and code, not by the model’s arithmetic.
3. **No external invite without confirmation.** The agent may read calendars and place a short hold, but it does not notify attendees until the user confirms.
4. **Every write is idempotent.** Event creation and invite delivery carry stable idempotency keys.
5. **A timeout is not a failure.** After a write times out, the agent reconciles before retrying. It never blindly retries a write whose outcome is unknown.
6. **Verify what was committed.** A successful API response is not the end. The agent reads the event back and checks the attendee delivery ledger.

---

## 2. Cast and running example

| Role | Concrete value |
|---|---|
| Organizer | Alex Rivera, `alex@acme.example`, `America/Los_Angeles` |
| Attendee 1 | Priya Natarajan, `priya@acme.example`, `America/New_York` |
| Attendee 2 | Sam Okafor, `sam@acme.example`, `America/Chicago` |
| Agent run | `run_01J8Z6Q2K4M9` |
| Calendar provider | `CalendarAPI` |
| Notification provider | `NotifyAPI` |
| Contact directory | `ContactsAPI` |
| Document store | `DriveAPI` |
| Current time | Monday, 30 November 2026, 09:00:00 PT (17:00 UTC) |

The user’s prompt:

> “Book 45 minutes with Priya and Sam next Tuesday afternoon for a product review. Attach the PRD and avoid lunch. Add a video link.”

The agent’s policy for this tenant:

| Rule | Resolution |
|---|---|
| “Next Tuesday” | Tuesday in the following calendar week: **8 December 2026**. “This Tuesday” would be 1 December. |
| “Afternoon” | 12:00–17:00 in the organizer’s time zone. |
| “Avoid lunch” | Block 12:00–13:00 organizer local time. |
| Working hours | 09:00–18:00 organizer local time. |
| Slot granularity | 15-minute increments. |
| Duration | 45 minutes. |
| Attendees | Priya and Sam are required, not optional. |
| Video | Create a conferencing link. |
| Approval | Required before any attendee is invited. |

The policy resolves the usable planning window to **13:00–17:00 PT** on 8 December 2026.

---

## 3. State machine

```mermaid
stateDiagram-v2
    [*] --> RECEIVED
    RECEIVED --> PARSED: valid structured intent
    RECEIVED --> NEEDS_INPUT: unsafe or unusable input

    PARSED --> RESOLVED: dates, identities, policy resolved
    RESOLVED --> PLANNING: fetch availability
    PLANNING --> CANDIDATES_READY: enough free/busy data
    PLANNING --> NEEDS_INPUT: availability unavailable
    CANDIDATES_READY --> HELD: acquire short hold

    HELD --> AWAITING_CONFIRMATION
    AWAITING_CONFIRMATION --> AWAITING_CONFIRMATION: edit title/description
    AWAITING_CONFIRMATION --> PLANNING: edit time/attendees
    AWAITING_CONFIRMATION --> COMMITTING: user confirms
    HELD --> EXPIRED: hold TTL elapsed
    EXPIRED --> PLANNING: re-plan

    COMMITTING --> EVENT_CREATED: 2xx response
    COMMITTING --> CREATE_UNKNOWN: timeout or 5xx
    CREATE_UNKNOWN --> EVENT_CREATED: reconciliation finds event
    CREATE_UNKNOWN --> COMMITTING: not found; retry same key

    EVENT_CREATED --> INVITING
    INVITING --> VERIFIED: all invites delivered
    INVITING --> INVITE_PARTIAL: some recipients failed
    INVITE_PARTIAL --> INVITING: retry failed recipients only

    VERIFIED --> [*]
    COMMITTING --> FAILED_SAFE: unrecoverable error
    NEEDS_INPUT --> [*]: user abandons
```

Two states deserve emphasis:

- **`CREATE_UNKNOWN`** is not a failure. It means the agent does not know whether the write committed. The only safe actions are read-only reconciliation or a retry with the same idempotency key.
- **`INVITE_PARTIAL`** is a normal recoverable state. The event exists; only one recipient’s notification is missing. The correct response is to retry that recipient, not to recreate the event or resend to everyone.

---

## 4. End-to-end trace at a glance

All times are on 30 November 2026 unless noted; the target meeting is 8 December 2026.

| Wall clock (PT) | Phase | What happens | Decision or result |
|---|---|---|---|
| 09:00:00.000 | Receive | Prompt accepted; auth and policy loaded | `run_01J8Z6Q2K4M9`; planning deadline 09:00:20 |
| 09:00:00.120 | Parse | Structured-output LLM call | Intent extracted; no side effects |
| 09:00:02.900 | Parse | Valid schema returned | Title, 45 min, “next Tuesday afternoon,” two attendees |
| 09:00:03.100 | Normalize | Deterministic date and policy resolution | 8 Dec 2026; 13:00–17:00 PT; lunch blocked |
| 09:00:03.200 | Contacts | Resolve Priya and Sam | Priya unique; Sam top match |
| 09:00:03.550 | Contacts | Sam lookup returns 503 | Retry queued |
| 09:00:03.750 | Contacts | Retry Sam after backoff | Success at 09:00:03.950 |
| 09:00:04.100 | Availability | Free/busy for three calendars | Reads only |
| 09:00:06.800 | Availability | Results returned | Common free block 14:30–15:30 PT |
| 09:00:07.100 | Ranking | Score candidate slots | 14:30–15:15 PT wins |
| 09:00:07.300 | Attachment | Search Drive for “PRD” | “Q4 Product Review PRD v3” selected |
| 09:00:08.300 | Hold | Place soft hold on 14:30–15:15 | Hold expires 09:10:08 |
| 09:00:08.800 | Confirm | Confirmation card shown | Exact date, local times, attendees, PRD |
| 09:01:42.000 | Confirm | User clicks Confirm | 1m33s after card; hold still valid |
| 09:01:42.200 | Revalidate | Check hold and availability again | No conflict |
| 09:01:42.900 | Create | `POST /events` with idempotency key | Request starts |
| 09:01:48.900 | Create | Response deadline expires; 504 | Outcome unknown |
| 09:01:49.100 | Reconcile | Read events by `agent_run_id` | Event already committed |
| 09:01:50.000 | Invite | Send to Priya | Delivered |
| 09:01:50.200 | Invite | Send to Sam | 429 with `Retry-After: 1` |
| 09:01:51.400 | Invite | Retry Sam only | Delivered |
| 09:01:51.900 | Verify | Read event and delivery ledger | Event and invites verified |
| 09:01:52.300 | Done | Final response to user | Booked |

The rest of the document explains why each of those steps exists and what happens when it goes wrong.

---

## 5. Phase-by-phase walkthrough

### 5.1 Receive and establish authority

The agent first validates that the request is allowed at all:

- The user is authenticated.
- The tenant has calendar and contacts scopes.
- The agent can read the organizer’s calendar and create events.
- The agent can invite external attendees if policy allows it.
- The user has not exceeded a booking rate limit.
- The request is not a duplicate of an active run.

The agent creates a trace and two deadlines:

```text
run_id: run_01J8Z6Q2K4M9
planning_deadline: 2026-11-30T09:00:20-08:00
commit_deadline:   2026-11-30T09:02:00-08:00
```

The planning deadline covers parsing, identity, availability, and confirmation-card generation. The commit deadline covers event creation, invite delivery, and verification after the user confirms. Every downstream call receives the remaining budget, not an independent unlimited timeout.

**Decision:** do not touch a calendar write API yet. A parse failure or an ambiguous attendee should not leave a tentative event or a partial invite behind.

**Failure path:** if authentication fails, the agent refreshes the token once. If refresh fails, the run moves to `NEEDS_AUTH` and preserves the parsed request so the user can resume after re-authentication. It does not retry the booking blindly.

---

### 5.2 Parse the prompt

The parser is a structured-output call with a schema. It receives the prompt, the current time, and the user’s time zone. It does not receive write tools.

Example output:

```json
{
  "intent": "book_meeting",
  "title": "Product review",
  "duration_minutes": 45,
  "date_phrase": "next Tuesday",
  "time_window_phrase": "afternoon",
  "attendees": [
    { "name": "Priya" },
    { "name": "Sam" }
  ],
  "constraints": {
    "avoid": ["lunch"],
    "attach": "PRD",
    "video": true
  },
  "confidence": 0.91,
  "ambiguities": [
    "next Tuesday could mean 2026-12-01 or 2026-12-08"
  ]
}
```

The schema enforces:

- `intent` is an allowed enum.
- `duration_minutes` is an integer between 1 and 480.
- `date_phrase` and `time_window_phrase` are strings, not model-computed timestamps.
- Attendee names are strings; the model does not invent email addresses.
- Unknown fields are rejected.

**Decision:** the model preserves “next Tuesday” as a phrase. Deterministic code resolves it in the next step. This prevents the model from silently hallucinating `2026-12-01` or `2026-12-09`.

**Timeout and retry:** the parser has an 8-second deadline and at most two attempts. The first attempt is the normal call. The second is a repair call with the schema and any validation errors. Retries are allowed for timeouts, 429s, 5xx responses, and schema failures. They are not allowed for a safety refusal or a policy block.

A malformed duration such as `"45 min"` is not hand-waved through. The agent either repairs it with a second call or rejects the parse. It does not silently coerce an ambiguous value.

---

### 5.3 Resolve policy, date, and time

This is deterministic code:

```text
now = 2026-11-30T09:00:00-08:00
weekday = Tuesday
policy: "next <weekday>" = the occurrence in the following calendar week
result = 2026-12-08
```

The resolved date is checked before candidate generation:

- 8 December 2026 is a Tuesday.
- The planning window is 12:00–17:00 PT.
- Lunch is blocked from 12:00 to 13:00.
- The usable window is therefore 13:00–17:00 PT.
- Candidate starts are generated on 15-minute boundaries.

The normalized request looks like this:

```json
{
  "title": "Product review",
  "date": "2026-12-08",
  "window": {
    "start": "2026-12-08T13:00:00-08:00",
    "end": "2026-12-08T17:00:00-08:00",
    "timezone": "America/Los_Angeles"
  },
  "duration_minutes": 45,
  "blocked": [
    { "start": "12:00", "end": "13:00", "reason": "lunch" }
  ],
  "attendees": ["Priya", "Sam"],
  "video": true,
  "attachment_query": "PRD"
}
```

**Decision:** because “next Tuesday” is ambiguous to some speakers, the confirmation card will display the exact date, not just “Tuesday.” The agent does not spend a separate conversational turn on it when the policy plus confirmation card are enough to prevent a wrong invite.

**Alternative behavior:** if tenant policy requires explicit disambiguation for dates within 10 days, the agent would ask “Did you mean 1 December or 8 December?” before planning. The important point is that the ambiguity is handled by policy, not by an optimistic model guess.

---

### 5.4 Resolve attendees

The agent calls `contacts.search` for Priya and Sam in parallel. It needs a unique email address for each attendee before it can read availability.

Concrete results:

| Query | Result | Confidence | Decision |
|---|---|---|---|
| Priya | Priya Natarajan, `priya@acme.example` | 0.99 | Use |
| Sam | Sam Okafor, `sam@acme.example` | 0.97 | Use |
| Sam | Samir Patel, `samir@acme.example` | 0.31 | Reject |

**Decision:** a name match is not an email guess. The agent uses the directory result and shows the full name plus email on the confirmation card. If two results were both above 0.80, the agent would ask the user to choose rather than pick one.

**Timeout and retry:** each contact lookup has a 2-second deadline and at most three attempts with 150 ms and 450 ms base backoff. In the running example, Sam’s first lookup returns 503 at 09:00:03.550. The agent retries at 09:00:03.750 and succeeds at 09:00:03.950.

If all attempts fail:

1. Try a cached contact only if it is recent and the email is marked verified.
2. Flag the cached email on the confirmation card.
3. If there is no cache, move to `NEEDS_INPUT` and ask for the email address.

The agent never sends an invite to a best-guess address.

---

### 5.5 Fetch availability

The agent calls `calendar.freebusy` for Alex, Priya, and Sam over 13:00–17:00 PT. These are read-only calls, so they are safe to retry.

Concrete busy intervals:

| Person | Busy intervals in PT | Local equivalent |
|---|---|---|
| Alex | 14:00–14:30; 15:45–16:30 | 2:00–2:30 PM; 3:45–4:30 PM PT |
| Priya | 14:00–14:30; 15:45–16:15 | 5:00–5:30 PM; 6:45–7:15 PM ET |
| Sam | 13:30–14:00; 15:30–16:00 | 3:30–4:00 PM; 4:30–5:00 PM CT |

The common free intersection is:

```text
13:00–13:30  (30 min — too short)
14:30–15:30  (60 min — usable)
16:30–17:00  (30 min — too short)
```

**Decision:** all required attendees must be free. The agent does not assume an attendee is free when their calendar cannot be read. It also does not treat “free/busy unavailable” as “available.”

**Timeout handling:** each free/busy call has a 4-second deadline. If Priya and Alex return but Sam times out, the agent retries Sam only. If Sam still cannot be read, the agent moves to a partial state and tells the user:

> “I can verify Alex and Priya, but I can’t read Sam’s calendar. I can ask Sam for availability, or I can book a tentative slot without inviting anyone yet. Which would you prefer?”

That is a deliberate safe default. Sending an invite based on missing availability data is not an acceptable “best effort.”

---

### 5.6 Rank candidate slots

The agent generates every 15-minute-aligned 45-minute slot inside the free intersection:

| Candidate | Local times | Score | Why |
|---|---|---|---|
| A: 14:30–15:15 PT | 5:30–6:15 PM ET; 4:30–5:15 PM CT | 0.91 | Centered in the afternoon; 15-minute buffer before Sam’s busy block; 30-minute buffer before Priya’s |
| B: 14:45–15:30 PT | 5:45–6:30 PM ET; 4:45–5:30 PM CT | 0.79 | Also free, but ends exactly when Sam becomes busy; one attendee is later in their day |

An example scoring function:

```text
score = 0.40 * time_fit
      + 0.25 * buffer_fit
      + 0.20 * attendee_local_fit
      + 0.10 * organizer_preference
      + 0.05 * room_or_video_fit
```

**Decision:** choose A, keep B as a fallback. The agent does not automatically select the earliest slot if it is a worse fit for the attendees. It also does not hide the alternatives; if the user edits the time, B is immediately available.

---

### 5.7 Resolve the attachment

The prompt says “Attach the PRD.” Calendar providers differ on real file attachments, so the agent resolves the document to a link that can be placed in the event description.

`DriveAPI.search("PRD")` returns:

| Document | Modified | Owner | Decision |
|---|---|---|---|
| Q4 Product Review PRD v3 | 2026-11-24 | Product team | Selected |
| PRD archive 2025 | 2025-12-02 | Product team | Rejected: old |

The selection is based on title match, recency, and sharing access. The confirmation card shows the chosen document. If the search had returned two equally plausible current documents, the agent would ask before booking rather than attaching the wrong file.

**Decision:** a missing attachment does not silently block the booking, but it does change the confirmation card:

> “I couldn’t find the PRD. I can book without it, or you can pick the file first.”

No invite is sent until that choice is explicit.

---

### 5.8 Place a short hold

The agent asks the calendar layer for a soft hold on 14:30–15:15 PT. The hold is not an attendee invite. Depending on the provider, it can be implemented as:

- A short-lived tentative block on the organizer’s calendar.
- A provider-native reservation primitive.
- An internal reservation record plus a revalidation immediately before commit.

The hold exists because the user may take a minute to confirm, and another person or agent could take the slot in the meantime.

```json
{
  "hold_id": "hold_7f3c2a",
  "slot": "2026-12-08T14:30:00-08:00/2026-12-08T15:15:00-08:00",
  "expires_at": "2026-11-30T09:10:08-08:00",
  "idempotency_key": "idem_hold_9c1e4b"
}
```

**Decision:** use a 10-minute TTL. Long enough for a normal confirmation, short enough that an abandoned booking does not block the slot for long.

**Failure path:** if the hold API times out, the agent can still show the card but must say the slot is not held. It revalidates before commit. If the hold API returns a conflict, the slot is already gone; the agent re-plans instead of forcing the booking.

---

### 5.9 Confirmation card

The card is the human approval boundary. It contains the exact facts the agent will commit:

```text
Product review
Tuesday, 8 December 2026
2:30–3:15 PM PT
5:30–6:15 PM ET (Priya)
4:30–5:15 PM CT (Sam)

45 minutes · Google Meet
Priya Natarajan <priya@acme.example>
Sam Okafor <sam@acme.example>

PRD: Q4 Product Review PRD v3 (link)
Assumption: “next Tuesday” = 8 December, not 1 December.

[Confirm]  [Edit]  [Choose another time]
```

**Decision:** external invites require explicit confirmation. The user’s original “Book…” is not treated as approval of a specific time and attendee list that the agent discovered later.

The user confirms at 09:01:42.000. The hold is still valid until 09:10:08.

**Recovery paths:**

- If the user edits the time, the old hold is released and the agent re-plans.
- If the user rejects the meeting, the hold is released and the run ends cleanly.
- If the user does nothing, the hold expires and the run moves to `AWAITING_CONFIRMATION` expiry. If the user returns later, the agent revalidates and re-plans instead of committing an expired hold.

---

### 5.10 Revalidate and create the event

Before writing, the agent checks two things:

1. The hold is still valid.
2. The slot is still free for all required attendees.

The second check matters because a hold is not a guarantee against other calendars. In the running example, the slot is still free.

The event payload:

```json
{
  "summary": "Product review",
  "start": {
    "dateTime": "2026-12-08T14:30:00-08:00",
    "timeZone": "America/Los_Angeles"
  },
  "end": {
    "dateTime": "2026-12-08T15:15:00-08:00",
    "timeZone": "America/Los_Angeles"
  },
  "attendees": [
    { "email": "priya@acme.example" },
    { "email": "sam@acme.example" }
  ],
  "conferenceData": {
    "createRequest": {
      "requestId": "meet_run_01J8Z6Q2K4M9"
    }
  },
  "description": "Product review.\nPRD: https://docs.example/q4-product-review-prd-v3",
  "extendedProperties": {
    "private": {
      "agent_run_id": "run_01J8Z6Q2K4M9",
      "idempotency_key": "idem_evt_7c2e9a"
    }
  }
}
```

The request is sent as `POST /events?sendUpdates=none` on providers that support that option, or with the provider’s equivalent notification-suppression flag.

Two details are deliberate:

- **Notification suppression** (for example, the `?sendUpdates=none` request option on Google Calendar, or the provider’s equivalent) decouples creating the event from notifying attendees. That makes event creation safer to retry. If the provider does not support suppressing notifications, the agent must treat event creation as the invite and reconcile carefully instead.
- **`agent_run_id` and the idempotency key** are stored on the event. If the response is lost, the agent can find the event it may have created.

The create call has a 6-second deadline. At 09:01:48.900 the client receives a 504. The provider may or may not have committed the write. The agent does **not** retry immediately.

Instead, it performs a read-only reconciliation:

```text
GET /events?privateExtendedProperty=agent_run_id=run_01J8Z6Q2K4M9
    &timeMin=2026-12-08T14:00:00-08:00
    &timeMax=2026-12-08T15:30:00-08:00
```

The event is there, with provider ID `evt_8a1f3d`. The agent attaches that ID to the run and proceeds.

**If the event had not been found:**

1. Wait briefly (for example, 500 ms) and query again to account for eventual consistency.
2. If still absent, retry the create with the **same** idempotency key.
3. If the provider lacks idempotency support and the result remains ambiguous, do not send invites. Mark the run `CREATE_UNKNOWN`, alert an operator, and ask the user to verify. Duplicate meetings are worse than a delayed confirmation.

---

### 5.11 Deliver invites

Event creation and invite delivery are separate operations. The agent uses an outbox pattern:

1. Record the event and one delivery row per recipient.
2. A worker sends each recipient’s invite.
3. Each delivery has its own idempotency key.

```text
idem_inv_7c2e9a_priya_v1
idem_inv_7c2e9a_sam_v1
```

Concrete delivery ledger:

| Recipient | Attempt | Time (PT) | Result | Action |
|---|---:|---|---|---|
| Priya | 1 | 09:01:50.000 | 200 | Mark delivered |
| Sam | 1 | 09:01:50.200 | 429, `Retry-After: 1` | Retry only Sam after 1.2 s |
| Sam | 2 | 09:01:51.400 | 200 | Mark delivered |

**Decision:** never resend to Priya just because Sam failed. The delivery ledger is per recipient, and the idempotency key is per event per recipient.

If Sam’s second attempt had returned `409 Already invited`, the agent would treat it as success. If it had timed out, the agent would query the delivery status before sending again. It would not assume failure from a timeout.

If the process crashes after Priya’s delivery but before Sam’s, the outbox worker resumes and sends only Sam. The event is the source of truth; the delivery rows prevent duplicates.

The invite body:

```text
Subject: Product review

When: Tuesday, 8 December 2026, 2:30–3:15 PM (PST)
Where: Google Meet — https://meet.example/abc-defg-hij

Attendees:
  Priya Natarajan
  Sam Okafor

Description:
Product review.
PRD: https://docs.example/q4-product-review-prd-v3

Booked by calendar-agent (run_01J8Z6Q2K4M9).
```

If the conferencing link is created asynchronously, the agent polls the event’s conference status for up to 3 seconds. If the link is still pending, the booking is still successful; the agent tells the user the link will appear shortly rather than blocking the entire run.

---

### 5.12 Verify and close

After delivery, the agent performs a read-after-write check:

- Event exists at the right UTC instant.
- Title and description are correct.
- Both attendees are on the event.
- The video link is present or explicitly pending.
- Both delivery rows are marked delivered.

The final user-facing response:

> “Booked: Product review — Tue, 8 December, 2:30–3:15 PM PT. Invites sent to Priya and Sam. Video link: https://meet.example/abc-defg-hij. PRD linked in the description.”

The run is now `VERIFIED`.

---

## 6. Decision log

| # | Decision | Alternatives considered | Why this choice | If it is wrong |
|---|---|---|---|---|
| 1 | Parse into a schema; no writes | Let the model call tools directly | Side effects from an unvalidated parse are hard to undo | Reject invalid schema; ask user |
| 2 | Resolve dates in code | Ask the model for an ISO timestamp | Models make date and time-zone arithmetic mistakes | Re-run deterministic resolver |
| 3 | “Next Tuesday” = 8 Dec | 1 Dec | Tenant policy; “next” means following week | Confirmation card shows exact date; user can edit |
| 4 | Afternoon = 13:00–17:00 after lunch | 12:00–17:00 | “Avoid lunch” is a hard constraint | User edits the card |
| 5 | Match attendees by directory result | Guess emails from names | Sending to the wrong person is a privacy and trust failure | Show full names and emails; ask if ambiguous |
| 6 | All required attendees must be free | Book with one attendee tentative | A missing required person defeats the meeting | Offer tentative/manual option explicitly |
| 7 | Rank by fit and buffers | Always pick earliest | Back-to-back meetings and late local times are poor fits | Offer fallback candidate |
| 8 | Hold for 10 minutes | No hold | Reduces race with other bookings | Revalidate; re-plan if lost |
| 9 | Require confirmation before invites | Treat “Book…” as blanket approval | The user has not seen the discovered time/attendees | Release hold; no external effect |
| 10 | Create with notifications suppressed; send separately | Let create send invites automatically | Makes create retries safer and delivery retryable per person | Fall back to provider-supported reconciliation |
| 11 | Reconcile unknown writes | Retry create immediately | A timeout is not proof of failure | Find by run ID or retry same key |
| 12 | Retry failed recipients only | Resend to everyone | Duplicate invites annoy attendees and can look like spam | Delivery ledger and per-recipient keys |

---

## 7. Timeout, retry, and recovery playbook

### 7.1 Timeout and attempt budgets

| Operation | Deadline per attempt | Max attempts | Backoff | Retry on | Do not retry on | Idempotent? |
|---|---:|---:|---|---|---|---|
| LLM parse | 8 s | 2 | 250 ms | Timeout, 429, 5xx, schema error | Safety refusal, policy block | N/A |
| Contact search | 2 s | 3 | 150 ms, 450 ms | Timeout, 429, 5xx | 400, 403, 404 | Read |
| Free/busy | 4 s | 3 | 250 ms, 750 ms | Timeout, 429, 5xx | 400, 403 | Read |
| Hold slot | 2 s | 2 | 300 ms | Timeout, 5xx | 409 conflict | Yes, with hold key |
| Create event | 6 s | 2, only after reconciliation | 500 ms | Timeout, 5xx | 400, 403 | Yes, with event key |
| Send invite | 5 s | 3 | 1 s, 3 s | Timeout, 429, 5xx | 400, 403 | Yes, per recipient |
| Conference link | 3 s total polling | 3 polls | 1 s | Pending status | Hard error | Read |
| Drive search | 2 s | 2 | 200 ms | Timeout, 5xx | 404 | Read |

`409` needs special handling: on a create, a duplicate response should be reconciled, while a genuine slot conflict should trigger re-planning, not a retry.

Two rules sit above the table:

- **Deadlines propagate.** If parsing consumes 7.8 of its 8 seconds, the next operation does not get a fresh 8 seconds. It gets the remaining planning budget.
- **No attempt starts if it cannot finish before the deadline.** A retry that would cross the phase deadline is not a retry; it is a delayed failure. The agent degrades or asks the user instead.

### 7.2 Backoff example

A typical retry calculation:

```text
delay = min(cap, base * 2^attempt) + random(0, base)

If Retry-After is present:
    delay = max(delay, retry_after)

If now + delay + estimated_latency > deadline:
    do not retry
```

Concrete behavior for a 503:

- Attempt 1 fails at t = 0.
- Attempt 2 starts at t = 0.18 s.
- Attempt 3 starts at t = 0.62 s.

Concrete behavior for a 429 with `Retry-After: 1`:

- The backoff formula might say 0.2 s.
- The agent waits at least 1.0 s, plus jitter, before the next attempt.

This matters because notification providers often use 429s to enforce per-recipient or per-tenant limits. Ignoring `Retry-After` turns a temporary throttle into a longer block.

### 7.3 What is safe to retry?

| Operation type | Retry rule |
|---|---|
| Read (free/busy, contacts, event lookup) | Retry with jitter, within deadline |
| Idempotent write (hold, create with key, send with key) | Retry with the same key, after reconciliation if the prior outcome is unknown |
| Non-idempotent write | Do not retry blindly; reconcile or escalate |
| Authentication failure | Refresh once; then require user action |
| Policy rejection | Do not retry; explain the policy |

The most dangerous pattern in calendar agents is:

```text
create event -> timeout -> create event again
```

If the first create committed, this produces two meetings. The correct pattern is:

```text
create event -> timeout -> lookup by idempotency key/run id
    found      -> continue
    not found  -> retry with the same key
    unknown    -> stop and reconcile manually
```

### 7.4 Circuit breaker and degraded mode

If a provider returns 5xx for more than 50% of calls in a 30-second window, the agent opens a circuit breaker for 30 seconds.

In degraded mode:

- It does not use stale free/busy data to send invites.
- It can still draft the event and show the proposed time.
- It can queue a background retry and tell the user the booking is pending.
- It must not claim the meeting is booked until the event is created and verified.

For a calendar agent, “pending verification” is an honest state. “Booked” is a claim that requires an event ID.

---

## 8. Failure scenarios in detail

### Scenario A: the parser times out

**Observed:** the first parse call starts at 09:00:00.120 and has an 8-second deadline. It has not returned by 09:00:08.120. The client cancels it.

**Decision:** retry once with a smaller prompt and the same schema. The retry uses temperature 0 and an explicit “return only JSON” instruction. It returns at 09:00:09.900 with a valid object.

**Why this is safe:** parsing has no side effects. The retry cannot create a duplicate event.

**If the retry also fails:** fall back to a deterministic parser for simple requests (`duration`, known attendee names, explicit date phrases). If the title or date remains unclear, move to `NEEDS_INPUT` and ask one focused question. The agent does not burn the entire planning deadline on parser retries.

### Scenario B: a contact lookup returns 503

**Observed:** Sam’s first lookup returns 503 at 09:00:03.550.

**Decision:** retry after 200 ms with jitter. The second attempt succeeds.

**If all three attempts fail:** use a cached contact only if it is recent and verified, and disclose that on the confirmation card. If there is no reliable cache, ask the user for Sam’s email. Do not send an invite to `sam@` or to the first directory match without confirmation.

### Scenario C: availability is only partially available

**Observed:** Alex and Priya return free/busy; Sam’s provider times out after 4 seconds. A retry also times out.

**Decision:** do not infer that Sam is free. The agent presents a partial result:

> “I can confirm Alex and Priya are free at 2:30 PM PT, but I can’t read Sam’s calendar. I can ask Sam for availability, or hold the slot without inviting anyone. Which do you want?”

**Recovery:** once Sam’s calendar is readable, the agent retries only Sam’s free/busy call and re-ranks. If the user chooses a tentative hold, the event is created without attendee notifications until availability is verified.

### Scenario D: the event is created but the response is lost

**Observed:** the create request starts at 09:01:42.900. The provider commits the event at 09:01:43.200, but the response never arrives. The client times out at 09:01:48.900.

**Decision:** do not retry create. Run a read-only lookup by `agent_run_id` and the target time window. The event is found with ID `evt_8a1f3d`.

**Recovery:** attach the provider event ID, continue to invite delivery, and record the reconciliation in the trace.

**If the event is not found:** wait 500 ms and query again, up to three times. If it is still absent, retry create with the same idempotency key. If the provider cannot guarantee idempotency and the lookup is inconclusive, stop and escalate. A duplicate meeting is a worse outcome than a five-minute delay.

### Scenario E: one invite is throttled

**Observed:** Priya’s invite succeeds at 09:01:50.000. Sam’s invite returns 429 at 09:01:50.200 with `Retry-After: 1`.

**Decision:** parse `Retry-After`, wait at least 1.0 second plus jitter, and retry only Sam. Priya is not touched.

**If Sam’s retry also fails:** back off to 3 seconds, then leave the delivery in `INVITE_PARTIAL` and let a background worker retry for up to an hour. The user sees:

> “Event booked. Priya has been invited; Sam’s invite is pending and will retry automatically.”

**If the status is ambiguous:** query the delivery ledger or the provider’s message status by idempotency key. Do not send a second invite just because the first response was slow.

### Scenario F: the hold expires and the slot is taken

**Observed:** the hold expires at 09:10:08. The user confirms at 09:12:00. Revalidation shows Priya now has a meeting from 14:30 to 15:00.

**Decision:** do not overwrite Priya’s new meeting and do not reuse the expired hold. Release the hold, mark the candidate unavailable, and re-plan.

**Recovery:** no 45-minute slot remains in the requested afternoon window. The agent says:

> “The 2:30 PM slot was taken while you were deciding. There’s no 45-minute window left on 8 December afternoon that works for everyone. I can look at the morning of 8 December or the same time on 9 December.”

This is a recovery, not a failure. The external state changed; the agent’s plan must change with it.

### Scenario G: daylight-saving ambiguity

**Observed:** a request for “1:30 AM on Sunday, 7 November 2027” in `America/New_York` falls during the fall-back transition. Local time 01:30 occurs twice: once in EDT and once in EST.

**Decision:** do not guess. For a one-off meeting, ask which occurrence the user means, or choose a non-ambiguous time such as 09:00. For a recurring meeting, store the local time plus the IANA time-zone ID (`America/New_York`), not a fixed UTC offset.

**Why it matters:** a recurring 09:00 New York meeting should stay at 09:00 local across DST. A one-off event should store the correct UTC instant for that date. Mixing the two produces meetings that are an hour early or late after a transition.

**Verification:** the agent checks the event’s UTC start and the attendee’s local rendering before sending invites. The confirmation card shows the offset for the specific date, for example `9:00 AM EST (UTC−5)`.

### Scenario H: the user double-clicks Confirm

**Observed:** two confirmation requests arrive within 80 ms, both with the same `client_confirmation_id`.

**Decision:** the run uses a database lock and a single event idempotency key. The first request performs the create. The second either waits and returns the existing event or is rejected as a duplicate of an in-flight run.

**Recovery:** if both requests reach the provider, the provider’s idempotency key returns the same event to the second caller. If the provider lacks idempotency, the database lock plus a unique `(run_id, event_key)` constraint prevents two active creates. The second worker reads the event by `agent_run_id` before doing anything else.

### Scenario I: the access token expires mid-run

**Observed:** event creation returns 401 because the token expired between availability lookup and commit.

**Decision:** refresh the token once and retry with the **same** idempotency key. Do not create a new request ID, because that could produce a second event.

**If refresh fails:** move to `NEEDS_AUTH`, keep the event draft and hold metadata, and ask the user to re-authenticate. The hold may expire while the user is away; on resume, the agent revalidates before committing. No invite is sent until authentication is restored.

### Scenario J: the attachment is ambiguous

**Observed:** `DriveAPI.search("PRD")` returns two current documents: “Q4 Product Review PRD v3” and “Q4 Product Review PRD — final final.”

**Decision:** do not choose based on file name cleverness. Ask the user to pick, or book without an attachment if the user explicitly agrees. Include the selected link in the event description and on the confirmation card.

**Recovery:** if the wrong document was already linked, update the event description and send an update to attendees only if the content materially changed. Do not recreate the event.

---

## 9. Idempotency, consistency, and “effectively once”

There is no distributed transaction spanning the calendar provider, the notification provider, and the agent’s database. The practical goal is **effectively once**: at most one event, one invite per recipient, and a recoverable state if a process dies between steps.

### 9.1 Keys

The event key is derived from the normalized booking, not the raw prompt:

```text
event_key = sha256(
  tenant + "|" +
  organizer + "|" +
  start_utc + "|" +
  end_utc + "|" +
  sorted(attendee_emails) + "|" +
  normalized_title
)
```

Why not hash the prompt? Because the user may edit the confirmation card, and retries may use a slightly different prompt representation. The key must identify the intended booking, not the wording that produced it.

Each invite has its own key:

```text
invite_key = event_key + ":" + recipient_email + ":" + invite_version
```

The version changes only for a deliberate re-invite, such as a time change. It does not change on transport retries.

### 9.2 Persistence

The run record stores:

- Normalized request and policy version.
- Candidate slots and the selected slot.
- Hold ID and expiry.
- Event idempotency key and provider event ID.
- Per-recipient delivery rows with attempt count, last status, and provider message ID.
- Reconciliation observations.

Unique constraints protect the critical paths:

```text
UNIQUE (run_id, event_key)
UNIQUE (event_key, recipient_email, invite_version)
```

### 9.3 Outbox

The event and the delivery rows are written together in the agent database. A worker drains the outbox and calls `NotifyAPI`. If the worker crashes after a successful send but before marking the row delivered, the next attempt uses the same invite key. The provider returns the existing message or a duplicate-success response.

If the process dies after the provider committed the event but before the local event record was written, a recovery worker scans runs in `COMMITTING` or `CREATE_UNKNOWN`, looks up the event by `agent_run_id`, writes the local record, and only then drains the outbox.

This is the practical version of exactly-once delivery:

- **Event creation:** provider idempotency key plus deterministic metadata.
- **Invite delivery:** per-recipient idempotency key plus an outbox.
- **Unknown outcomes:** read-only reconciliation before any retry.
- **Human-visible state:** never claim “booked” until the event is verified.

---

## 10. Observability

Each phase emits a span with a small, privacy-conscious set of attributes:

```text
run_id
phase
provider
attempt
timeout_ms
remaining_budget_ms
outcome (success, retryable_error, terminal_error, unknown)
idempotency_key_hash
provider_request_id
```

Do not log:

- Full event descriptions.
- Attendee email addresses in plaintext at info level.
- Other attendees’ free/busy details.
- Raw prompts containing personal information.

Useful metrics:

| Metric | Why it matters |
|---|---|
| `booking_success_rate` | Overall product health |
| `planning_latency_p95` | Time from prompt to confirmation card |
| `commit_latency_p95` | Time from confirm to verified event |
| `retry_rate_by_operation` | Provider instability or bad timeout tuning |
| `unknown_write_outcomes` | The most dangerous failure class |
| `duplicate_event_rate` | Idempotency regressions |
| `invite_delivery_p95` | Notification provider health |
| `hold_expiry_rate` | Whether confirmation windows are too short |
| `partial_invite_rate` | Per-recipient notification failures |

Suggested SLOs:

- 99.5% of confirmed bookings end in a verified event.
- Less than 0.01% duplicate events.
- 99% of invites delivered within 60 seconds of confirmation.
- 100% of `CREATE_UNKNOWN` states alerted and reconciled.

Alerts should fire on any `CREATE_UNKNOWN` older than a few minutes, any duplicate event, and any sustained rise in unknown write outcomes.

---

## 11. Test plan

Calendar agents fail in integration seams, so tests should target those seams directly.

| Test | Expected result |
|---|---|
| Parser returns malformed JSON | One repair attempt; then `NEEDS_INPUT`, no writes |
| Parser times out twice | No event; user asked for missing detail |
| Contact search returns 503 then 200 | One retry; attendee resolved once |
| Free/busy times out for one attendee | No invite; partial availability surfaced |
| Create returns 504 after provider commit | Reconciliation finds one event; no duplicate |
| Create returns 504 with no event | Retry with same key creates exactly one event |
| Double confirm, same client ID | One event; second request returns existing state |
| Invite to Sam returns 429 | Priya not resent; Sam retried only |
| Worker dies after event creation | Outbox sends both invites on restart |
| Hold expires before confirm | No overwrite; re-plan or ask user |
| DST fall-back at 01:30 | User asked or non-ambiguous time chosen |
| Token expires before create | Refresh and retry with same key; no duplicate |
| Two current PRDs match | User chooses; no silent guess |

Property tests worth running:

- **At most one event** per normalized booking, under arbitrary retries.
- **At most one delivered invite** per recipient per invite version.
- **No invite** exists without a confirmed event.
- **No confirmed event** exists without a human confirmation record.
- **All event times** round-trip correctly between UTC and the displayed time zone.

---

## 12. Production checklist

- [ ] Parsing is read-only and schema-validated.
- [ ] Dates and time zones are resolved by deterministic code.
- [ ] Confirmation card shows exact date, local times, attendees, and assumptions.
- [ ] Holds have a short TTL and are revalidated before commit.
- [ ] Event writes use idempotency keys and deterministic metadata.
- [ ] Unknown write outcomes trigger reconciliation, never blind retry.
- [ ] Invite delivery is per recipient, with its own idempotency key and outbox.
- [ ] Every event is read back and verified before “booked” is shown.
- [ ] `CREATE_UNKNOWN` and duplicate events are alerted.
- [ ] Time-zone and DST behavior is tested with real transition dates.
- [ ] Logs and traces redact attendee and calendar details.
- [ ] Users can edit or cancel before and after invites without creating duplicates.

---

## Appendix: trace record excerpt

The following is a compact, synthetic excerpt from the run’s trace. It shows the normalized request, selected candidate, hold, event, reconciliation, and per-recipient delivery attempts. In production, prompt text and attendee identifiers would be tokenized or redacted before logging.

```json
{
  "run_id": "run_01J8Z6Q2K4M9",
  "state": "VERIFIED",
  "request": {
    "prompt_redacted": "Book 45 minutes with [P1] and [P2] next Tuesday afternoon for a product review. Attach the PRD and avoid lunch. Add a video link.",
    "organizer": "alex@acme.example",
    "timezone": "America/Los_Angeles"
  },
  "resolution": {
    "date": "2026-12-08",
    "window_start": "2026-12-08T13:00:00-08:00",
    "window_end": "2026-12-08T17:00:00-08:00",
    "duration_minutes": 45,
    "blocked": [
      { "start": "12:00", "end": "13:00", "reason": "lunch" }
    ],
    "assumptions": [
      "next Tuesday means 2026-12-08"
    ],
    "attendees": [
      { "name": "Priya Natarajan", "email": "priya@acme.example" },
      { "name": "Sam Okafor", "email": "sam@acme.example" }
    ]
  },
  "candidates": [
    {
      "start": "2026-12-08T14:30:00-08:00",
      "end": "2026-12-08T15:15:00-08:00",
      "score": 0.91,
      "selected": true
    },
    {
      "start": "2026-12-08T14:45:00-08:00",
      "end": "2026-12-08T15:30:00-08:00",
      "score": 0.79,
      "selected": false
    }
  ],
  "hold": {
    "hold_id": "hold_7f3c2a",
    "expires_at": "2026-11-30T09:10:08-08:00",
    "valid_at_confirmation": true
  },
  "event": {
    "provider_event_id": "evt_8a1f3d",
    "idempotency_key": "idem_evt_7c2e9a",
    "start_utc": "2026-12-08T22:30:00Z",
    "end_utc": "2026-12-08T23:15:00Z",
    "video_link": "https://meet.example/abc-defg-hij",
    "notification_suppression": "none"
  },
  "reconciliation": {
    "reason": "create_response_timeout",
    "observed_at": "2026-11-30T09:01:49.100-08:00",
    "result": "event_found",
    "action": "reuse_existing_event"
  },
  "deliveries": [
    {
      "recipient": "priya@acme.example",
      "attempts": [
        {
          "at": "2026-11-30T09:01:50.000-08:00",
          "status": 200,
          "provider_message_id": "msg_priya_01"
        }
      ]
    },
    {
      "recipient": "sam@acme.example",
      "attempts": [
        {
          "at": "2026-11-30T09:01:50.200-08:00",
          "status": 429,
          "retry_after_seconds": 1
        },
        {
          "at": "2026-11-30T09:01:51.400-08:00",
          "status": 200,
          "provider_message_id": "msg_sam_02"
        }
      ]
    }
  ],
  "verification": {
    "event_exists": true,
    "attendees_present": true,
    "video_present": true,
    "deliveries_complete": true,
    "verified_at": "2026-11-30T09:01:51.900-08:00"
  }
}
```

The key property of this trace is not that it is pretty. It is that every irreversible step is explainable after the fact: which slot was chosen, why, who was invited, which attempt succeeded, and what the agent did when an acknowledgement was lost.

