# How writes to an organization work

Every write operation takes an optional `{ repo }`. This guide shows where a write goes and what happens when it fails. Setup, scopes and API keys are in the [package README](../packages/sdk/README.md#write-to-an-organization).

## Overview

Who talks to whom, for a signed-in user and for a server with an API key:

```mermaid
flowchart LR
  subgraph App["Your app / server"]
    U["Signed-in user<br/>(OAuth session)"]
    D["Server / daemon<br/>(no user)"]
  end
  subgraph SDK["Hypercerts SDK"]
    W["Write functions<br/>createProject, addActivity..."]
    T{"Which target?"}
  end
  subgraph Own["User's own PDS"]
    P[(User repo)]
    SA["getServiceAuth<br/>(issues 1-call pass)"]
  end
  subgraph CGS["Certified Group Service"]
    C["checks pass or API key<br/>+ member role + key scopes"]
  end
  subgraph Org["Org's PDS"]
    O[(Org repo)]
  end
  U --> W
  D --> W
  W --> T
  T -->|"session, no { repo } or your own DID"| P
  T -->|"{ repo: org } + session"| SA
  SA -->|"Bearer token"| C
  T -->|"{ repo: org } + API key<br/>X-API-Key"| C
  C --> O
  W -.->|"reads: key taken?, read-back, referenced records<br/>(no login)"| O
```

## Which target

The SDK picks the target before it validates the input, so a setup error fails first: an API-key context without `{ repo }`, or an organization `repo` without `cgs`. With a signed-in session, no `{ repo }` simply writes to your own PDS. Not shown: a client with no session throws `Error`, and a `repo` that is not a DID throws `InvalidInputError`.

```mermaid
flowchart TB
  A["createProject(ctx, input, { repo? })"] --> Q1{"Using an API key?"}
  Q1 -->|yes, no repo| X1["TypeError: pass { repo: orgDid }"]
  Q1 -->|yes, repo given| CGS["cgsTarget<br/>signs with API key"]
  Q1 -->|no| Q2{"repo missing or your own DID?"}
  Q2 -->|yes| PDS["pdsTarget<br/>user's own PDS"]
  Q2 -->|"no, ctx.cgs missing"| X2["TypeError: CGS not configured"]
  Q2 -->|no| CGS2["cgsTarget<br/>signs with service auth"]
  PDS & CGS & CGS2 --> V["validate input · prepareRecord<br/>pick rkey · compute CID"]
  V -->|invalid| VX["InvalidInputError, cause LexValidationError<br/>(nothing sent)"]
```

## How each target sends the plan

Both targets commit a plan all at once, and pick the request by the kind of plan:

```mermaid
flowchart TB
  P["WritePlan<br/>creates · updates · createOnly · swapCommit"] --> T{"target"}
  T -->|pdsTarget| PS{"what kind of plan?"}
  PS -->|create-only| P1["putRecord, only if absent"]
  PS -->|one checked update| P2["putRecord + swapRecord"]
  PS -->|anything else| P3["applyWrites - all or nothing"]
  T -->|cgsTarget| CS{"what kind of plan?"}
  CS -->|create-only| K["first check the key is free"]
  CS -->|one checked update| C2["putRecord + swapRecord"]
  CS -->|anything else| C3["applyWrites - all or nothing"]
  K --> C3
  C2 & C3 --> SIGN{"how to sign?"}
  SIGN -->|service auth| S1["ask own PDS for a one-call token"]
  SIGN -->|API key| S2["X-API-Key header"]
  S1 & S2 --> SEND["one POST to CGS ?repo=<br/>(max 200 writes; swapCommit if the plan has one)"]
```

`applyWrites` has no per-record check, so a single guarded update is sent as `putRecord` with `swapRecord`. Deletes are their own `deleteRecord` request, which keeps its `swapRecord`.

A plan of more than 200 writes throws `InvalidInputError` before anything is sent. The SDK never splits it, because separate requests would not be atomic.

## Guarding a write with `swapCommit`

`WriteOptions.swapCommit` is a CID the repository's latest commit must still be. It goes on the call's one write request and takes the place of the SDK's own commit guard:

| Request             | PDS target                                                | CGS target                                           |
| ------------------- | --------------------------------------------------------- | ---------------------------------------------------- |
| creates and updates | `applyWrites` + `swapCommit`                              | `applyWrites` + `swapCommit`                         |
| one checked update  | `putRecord` + `swapRecord` + `swapCommit`                 | `putRecord` + `swapRecord` + `swapCommit`            |
| create-only         | `putRecord` with `swapRecord: null` + `swapCommit`        | key checked first, then `applyWrites` + `swapCommit` |
| delete              | `deleteRecord` + `swapRecord` (with `cid`) + `swapCommit` | the same, through CGS                                |

The rule: the caller's commit wins. Where the SDK would read the head itself (your own repository, an update that also creates records: `readCommitGuard`), it reads none and sends the caller's. Through CGS the SDK sends none by default, so the option is the only way to guard a call that writes several records. It is validated as a CID before anything is sent (`InvalidInputError`) and is not checked for being the head: the PDS decides. `uploadBlob` does not take it (an upload is not a commit), and a call that finds nothing to write sends no request, so nothing is checked.

A commit that is no longer the head is `WriteRejectedError` with `code` `"InvalidSwap"` and nothing is written. CGS passes the PDS's HTTP 400 through, so it is a rejection, not an unknown outcome. The commit is repository-wide: on a group's repository any member's write makes it stale. Two `InvalidSwap` causes can share the code, and the SDK tells them apart: a single update sent with `swapRecord` and your `swapCommit` names both in its message; on the PDS target a create-only write reads the key after `InvalidSwap` and throws `RecordAlreadyExistsError` if it is taken. The caller gets a current commit from `com.atproto.sync.getLatestCommit` on the PDS that hosts the repository, read before the records the change is based on.

## What differs from your own repository

- **Updates.** A call that updates one record and creates nothing is guarded by `swapRecord`, as on your own repository. A call that writes several records is one `applyWrites`, which has no per-record check, and the SDK sends no `swapCommit` for it (it is repository-wide, so any member's write would fail it). An update in it replaces whatever version exists by then, even when the caller pinned a `cid` (that is checked only against the SDK's own reads). A caller who accepts the repository-wide check can pass `swapCommit`, above.
- **Roles.** Writing `app.certified.actor.profile`, `app.certified.actor.organization` and `app.bsky.actor.profile` needs the `admin` role. A member gets HTTP 403 as `WriteRejectedError`. This holds for `deleteProfile` and `deleteOrganization` too, whoever wrote the record, and even when the record is already gone: CGS checks the role before anything else, so a member cannot use the usual "already deleted counts as success" to repeat the call.
- **Group membership.** `@hypercerts-org/sdk/group` manages members and roles through CGS with the same context: `listGroupMemberships` (signed-in account only, no `repo`), `listGroupMembers`, `addGroupMember`, `removeGroupMember` and `setGroupMemberRole`. CGS checks the role: adding a member and removing another member need `admin` or `owner`, a plain member can remove themselves (leave), changing roles needs the `owner`, and the owner cannot be removed or modified. The SDK validates DIDs and assignable roles before sending; `repo` and `memberDid` are plain DIDs sent as given and never looked up by the SDK. Sessions need one `rpc:` scope per method; API keys need the matching `rpc:<method>` scope only for the key-accessible methods (`listGroupMembers`, `addGroupMember`, `removeGroupMember`, `setGroupMemberRole`), while `listGroupMemberships` has no API-key scope. See the [package README](../packages/sdk/README.md#manage-group-members-and-roles) and the group reference in the consumer skill.
- **A member's update of a record CGS has no author row for** (written before the group was registered or imported, or outside CGS) is `putRecord`, which CGS treats as a create, so the PDS answers `InvalidSwap`, as for a record that changed. The SDK cannot tell the two apart: the message names both and does not promise that calling again works. Ask an admin to make the change.
- **OAuth scopes.** The session needs `rpc:app.certified.group.repo.<method>?aud=<cgs did>%23certified_group_service` for `applyWrites`, `putRecord`, `deleteRecord` and `uploadBlob`, for the methods it uses. [The README](../packages/sdk/README.md#write-to-an-organization) has the exact scope strings.
- **CGS version.** `group-service` 0.8.0 or later: older versions have no `applyWrites` and are not supported. A CGS without the fix for deleting a record that is already gone answers 403 for it, so a repeated delete throws `WriteRejectedError` there.

## When a CGS write fails

A failed service-auth token request throws `ServiceAuthError` before that request is sent (blobs uploaded earlier stay uploaded). The scope it names is the one to add to the session. Otherwise the request was sent and CGS answered, or did not:

```mermaid
flowchart TB
  F["CGS answers with an error"] --> K{"which error?"}
  K -->|"no usable answer<br/>(5xx, 408, network) on a plan with creates"| RB["read every written record back<br/>all there with the computed CIDs: treat as ok<br/>another record at a created key: RecordAlreadyExistsError<br/>(probably a taken key; the message does not<br/>rule out a call that landed and was changed)<br/>otherwise: WriteOutcomeUnknownError"]
  K -->|"no usable answer, only updates"| E0["WriteOutcomeUnknownError"]
  K -->|"400 InvalidSwap<br/>(a stale swapRecord on a single update,<br/>a member updating a record with no author row,<br/>or a swapCommit you passed)"| E1["WriteRejectedError<br/>(the record changed or the caller may not<br/>replace it, or the repository<br/>is no longer at that commit)"]
  K -->|"401 / 403<br/>(one refused write refuses all;<br/>a member writing a profile or<br/>organization record gets 403)"| E2["WriteRejectedError, nothing written<br/>(API key: names it as cgsk_ref, never the secret,<br/>and lists the scopes the call needs)"]
```

Because the request is atomic, none of these leaves a partial result. A create at a taken key is answered like a server fault (HTTP 502), which is why the SDK reads the records back to tell "taken" from "unknown".

## Using service auth and an API key together

The credential belongs to the context, not to the call, and there is no per-call option to change it. To use both, create two contexts and pass the one that fits each call:

```ts
import { Client } from "@atproto/lex";
import { createSDKContext } from "@hypercerts-org/sdk";
import { createProject } from "@hypercerts-org/sdk/project";

// `did` defaults to did:web:<CGS host>; pass it only if the CGS has a custom SERVICE_DID.
const cgs = { url: "https://cgs.example.com" };

// Acts as the signed-in user. `session` comes from your own auth code.
const userContext = createSDKContext({ client: new Client(session), cgs });

// Acts as the member who minted the key. No user.
const keyContext = createSDKContext({
  cgs: { ...cgs, auth: { kind: "apiKey", key: process.env.CGS_API_KEY! } },
});

await createProject(userContext, input, { repo: groupDid }); // service auth
await createProject(keyContext, input, { repo: groupDid }); // API key
```

Two catches:

- A key context has no user, so a personal write (no `{ repo }`) throws `TypeError`. It never falls back to a PDS.
- A write through the key is recorded in CGS's audit log as the member who created the key, with the key's `cgsk_<ref>`, not as whoever's code made the call. The SDK does not control this; it is CGS's behaviour.
