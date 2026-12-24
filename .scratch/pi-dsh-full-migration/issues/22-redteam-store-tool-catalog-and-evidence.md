# Redteam home-local store, tool catalog and evidence ledger

Type: task
Status: needs-info
Blocked by: 18

## Outcome

The pi-jailbreak redteam data layer provides a home-local SQLite store and the reference data/query/report portions of the 64-tool `redteam_*` catalog.

## Scope

- Port reference redteam schema/asset/vulnerability/credential/WebShell/tunnel/PoC/evidence/attack-chain/scoring/report semantics into `<agentDir>/redteam/`; initialization/migration is local, no DSH global path.
- Produce authoritative 64-tool name/schema/semantics coverage manifest. Implement store/query/evidence/report tools in this ticket; mark process/orchestration tools pending ticket 23 without dropping names.
- Preserve MIT LICENSE and dual-use DISCLOSURE; synthetic fixture data only. All store mutations inside owning home; OS trash for deletions.

## Verification

Temp SQLite fixtures assert schema, ownership/foreign-key/integrity behavior, report queries and manifest count/names vs reference. No live target network activity.
