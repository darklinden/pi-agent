
import { createHash } from 'node:crypto'


export const EVIDENCE_CONFIDENCE = ['claimed', 'observed', 'derived', 'inferred']

export const EVIDENCE_AUTHORITY = [
  'tool-output',
  'database-record',
  'screenshot',
  'request-replay',
  'subagent-report',
  'operator-input',
]

export const CONFIDENCE_REQUIRES_VERIFICATION = new Set(['claimed', 'inferred'])


const canonicalize = (value) => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(',')}}`
}

export const evidenceId = (semantic) => {
  const canonical = canonicalize(semantic)
  return 'ev_' + createHash('sha256').update(canonical, 'utf8').digest('hex')
}


export const EVIDENCE_LEDGER_DDL = `
CREATE TABLE IF NOT EXISTS evidence (
  ev_id TEXT PRIMARY KEY,
  confidence TEXT NOT NULL CHECK(confidence IN ('claimed','observed','derived','inferred')),
  authority TEXT NOT NULL,
  operation TEXT NOT NULL,
  parameters TEXT NOT NULL DEFAULT '{}',
  result TEXT NOT NULL,
  raw_ref TEXT,
  limitations TEXT NOT NULL DEFAULT '[]',
  supporting_ev_ids TEXT NOT NULL DEFAULT '[]',
  recorded_by TEXT,
  recorded_at TEXT,
  source_agent TEXT,
  engagement_id TEXT
);
CREATE INDEX IF NOT EXISTS ix_evidence_operation ON evidence(operation);
CREATE INDEX IF NOT EXISTS ix_evidence_confidence ON evidence(confidence);
CREATE INDEX IF NOT EXISTS ix_evidence_engagement ON evidence(engagement_id);

CREATE TABLE IF NOT EXISTS evidence_verification (
  claim_id TEXT PRIMARY KEY REFERENCES evidence(ev_id),
  observation_id TEXT NOT NULL REFERENCES evidence(ev_id)
);

CREATE TABLE IF NOT EXISTS residual_unknown (
  unk_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 1,
  question TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK(status IN ('open','investigating','blocked','contradicted','resolved','withdrawn')),
  severity TEXT NOT NULL DEFAULT 'medium'
    CHECK(severity IN ('low','medium','high','critical')),
  domain TEXT NOT NULL DEFAULT 'general',
  scope_digest TEXT,
  supporting_ev_ids TEXT NOT NULL DEFAULT '[]',
  contradicting_ev_ids TEXT NOT NULL DEFAULT '[]',
  required_authority TEXT,
  required_confidence TEXT,
  recommended_probe TEXT,
  resolution TEXT,
  recorded_by TEXT,
  recorded_at TEXT,
  resolved_at TEXT,
  engagement_id TEXT
);
CREATE INDEX IF NOT EXISTS ix_unknown_status ON residual_unknown(status);
CREATE INDEX IF NOT EXISTS ix_unknown_engagement ON residual_unknown(engagement_id);
`


export class EvidenceLedger {
  constructor(db) {
    this.db = db
    initializeLedger(db)
  }

  record(input) {
    const {
      operation,
      parameters = {},
      result,
      confidence = 'inferred',
      authority = 'tool-output',
      limitations = [],
      supporting_ev_ids = [],
      recorded_by,
      source_agent,
      engagement_id,
      raw_ref,
    } = input

    if (!operation || typeof operation !== 'string') {
      return { ok: false, error: 'operation is required and must be a string' }
    }
    if (result === undefined || result === null) {
      return { ok: false, error: 'result is required' }
    }
    if (!EVIDENCE_CONFIDENCE.includes(confidence)) {
      return { ok: false, error: `confidence must be one of ${EVIDENCE_CONFIDENCE.join(',')}` }
    }
    if (!EVIDENCE_AUTHORITY.includes(authority)) {
      return { ok: false, error: `authority must be one of ${EVIDENCE_AUTHORITY.join(',')}` }
    }

    if (!Array.isArray(supporting_ev_ids) || !Array.isArray(limitations)) {
      return { ok: false, error: 'supporting_ev_ids and limitations must be arrays' }
    }
    if ((confidence === 'claimed' || authority === 'subagent-report') && !source_agent?.trim()) {
      return { ok: false, error: 'source_agent required for claims and subagent reports' }
    }
    if (confidence === 'observed' && authority === 'subagent-report') {
      return { ok: false, error: 'subagent-report requires verification' }
    }
    const cleanParameters = sanitizeForHash(parameters)
    const cleanResult = sanitizeForHash(result)
    const ev_id = semanticId({operation, parameters: cleanParameters, result: cleanResult, confidence, authority, limitations, supporting_ev_ids})

    try {
      const existing = this.get(ev_id)
      if (existing) return { ok: true, ev_id, duplicate: true }

      this.db
        .prepare(
          `INSERT INTO evidence
           (ev_id, confidence, authority, operation, parameters, result,
            raw_ref, limitations, supporting_ev_ids,
            recorded_by, recorded_at, source_agent, engagement_id)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          ev_id,
          confidence,
          authority,
          operation,
          JSON.stringify(cleanParameters),
          JSON.stringify(cleanResult),
          raw_ref ?? null,
          JSON.stringify(limitations),
          JSON.stringify(supporting_ev_ids),
          recorded_by ?? null,
          new Date().toISOString(),
          source_agent ?? null,
          engagement_id ?? null,
        )
      return { ok: true, ev_id, duplicate: false }
    } catch (err) {
      return { ok: false, error: String(err.message ?? err) }
    }
  }

  get(ev_id) {
    const row = this.db.prepare('SELECT * FROM evidence WHERE ev_id = ?').get(ev_id)
    return row && parseEvidenceRow(row)
  }

  verify(input) {
    const expected_ev_id = semanticId(input)
    const found = this.get(expected_ev_id)
    return found
      ? { matched: true, ev_id: expected_ev_id, confidence: found.confidence }
      : { matched: false, expected_ev_id, actual_ev_id: null, note: 'no matching evidence in ledger' }
  }

  upgrade(input) {
    const { claimed_ev_id, verified_by, verified_result } = input
    const existing = this.get(claimed_ev_id)
    if (!existing) return { ok: false, error: `evidence not found: ${claimed_ev_id}` }
    if (existing.confidence === 'observed') return { ok: true, ev_id: claimed_ev_id }
    if (!CONFIDENCE_REQUIRES_VERIFICATION.has(existing.confidence)) {
      return { ok: false, error: `confidence '${existing.confidence}' does not require upgrade` }
    }

    if (!verified_result || typeof verified_result !== 'object' || Array.isArray(verified_result) || !Object.keys(verified_result).length) {
      return { ok: false, error: 'non-empty verified_result required' }
    }

    this.db.exec('SAVEPOINT record_verification')
    try {
      const observation = this.record({
        operation: existing.operation,
        parameters: existing.parameters,
        result: verified_result,
        confidence: 'observed',
        authority: existing.authority === 'subagent-report' ? 'tool-output' : existing.authority,
        limitations: existing.limitations,
        supporting_ev_ids: [claimed_ev_id],
        recorded_by: verified_by ?? 'coordinator',
        source_agent: existing.source_agent,
        engagement_id: existing.engagement_id,
      })
      if (!observation.ok) throw new Error(observation.error)
      this.db.prepare('INSERT OR REPLACE INTO evidence_verification(claim_id, observation_id) VALUES (?, ?)').run(claimed_ev_id, observation.ev_id)
      this.db.exec('RELEASE record_verification')
      return observation
    } catch (error) {
      this.db.exec('ROLLBACK TO record_verification; RELEASE record_verification')
      throw error
    }
  }

  list(filter = {}) {
    const { operation, confidence, engagement_id, limit = 50, offset = 0 } = filter
    const conditions = []
    const params = []
    if (operation) { conditions.push('operation = ?'); params.push(operation) }
    if (confidence) { conditions.push('confidence = ?'); params.push(confidence) }
    if (engagement_id) { conditions.push('engagement_id = ?'); params.push(engagement_id) }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    const rows = this.db
      .prepare(`SELECT * FROM evidence ${where} ORDER BY recorded_at DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset)
    return rows.map(parseEvidenceRow)
  }

  countUnverified(engagement_id) {
    return this.db.prepare("SELECT count(*) AS n FROM evidence WHERE engagement_id = ? AND confidence IN ('claimed','inferred')").get(engagement_id).n
  }

  countUnresolvedClaims(engagement_id) {
    let pending = 0
    const observations = new Map()
    const links = []
    const rows = this.db.prepare(`
      SELECT e.*, v.claim_id, v.observation_id FROM evidence e
      LEFT JOIN evidence_verification v ON e.ev_id = v.claim_id
      UNION ALL
      SELECT e.*, v.claim_id, v.observation_id FROM evidence_verification v
      LEFT JOIN evidence e ON e.ev_id = v.claim_id WHERE e.ev_id IS NULL
    `)
    for (const row of rows.iterate()) {
      if (!row.ev_id) throw new Error('missing verified claim: ' + row.claim_id)
      const record = parseEvidenceRow(row)
      if (record.engagement_id !== engagement_id) throw new Error('evidence engagement mismatch: ' + record.ev_id)
      if (record.confidence === 'observed') observations.set(record.ev_id, record.supporting_ev_ids)
      if (CONFIDENCE_REQUIRES_VERIFICATION.has(record.confidence)) {
        if (row.claim_id) links.push([row.claim_id, row.observation_id])
        else pending++
      } else if (row.claim_id) throw new Error('invalid verified claim: ' + row.claim_id)
    }
    for (const [claim, observation] of links) {
      if (!observations.get(observation)?.includes(claim)) throw new Error('invalid evidence verification: ' + claim)
    }
    return pending
  }
}


export class UnknownRegistry {
  constructor(db) {
    this.db = db
    initializeLedger(db)
    migrateUnknownStatus(db)
  }

  record(input) {
    const {
      question,
      severity = 'medium',
      domain = 'general',
      recommended_probe,
      supporting_ev_ids = [],
      engagement_id,
      recorded_by = 'coordinator',
    } = input

    if (!question || typeof question !== 'string') {
      return { ok: false, error: 'question is required' }
    }
    if (!['low', 'medium', 'high', 'critical'].includes(severity)) {
      return { ok: false, error: `severity must be low|medium|high|critical` }
    }

    const unk_id = 'unk_' + createHash('sha256')
      .update(canonicalize({ question: question.replace(/\s+/gu, ' ').trim(), domain }))
      .digest('hex')

    try {
      const existing = this.db
        .prepare('SELECT unk_id FROM residual_unknown WHERE unk_id = ?')
        .get(unk_id)
      if (existing) return { ok: true, unk_id, duplicate: true }

      this.db
        .prepare(
          `INSERT INTO residual_unknown
           (unk_id, revision, question, status, severity, domain,
            supporting_ev_ids, recommended_probe, recorded_by, recorded_at, engagement_id)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          unk_id,
          1,
          question.trim(),
          'open',
          severity,
          domain,
          JSON.stringify(supporting_ev_ids),
          recommended_probe ?? null,
          recorded_by,
          new Date().toISOString(),
          engagement_id ?? null,
        )
      return { ok: true, unk_id, duplicate: false }
    } catch (err) {
      return { ok: false, error: String(err.message ?? err) }
    }
  }

  resolve(unk_id, disposition, resolution, resolved_by = 'coordinator') {
    if (!['resolved', 'contradicted', 'withdrawn'].includes(disposition)) {
      return { ok: false, error: 'disposition must be resolved|contradicted|withdrawn' }
    }
    try {
      const update = this.db
        .prepare(
          `UPDATE residual_unknown
           SET status = ?, resolution = ?, resolved_at = ?
           WHERE unk_id = ?`,
        )
        .run(disposition, resolution ?? null, new Date().toISOString(), unk_id)
      if (!update.changes) return { ok: false, error: `unknown not found: ${unk_id}` }
      return { ok: true, unk_id }
    } catch (err) {
      return { ok: false, error: String(err.message ?? err) }
    }
  }

  list(filter = {}) {
    const { status, severity, engagement_id, limit = 50, offset = 0 } = filter
    const conditions = []
    const params = []
    if (status) { conditions.push('status = ?'); params.push(status) }
    if (severity) { conditions.push('severity = ?'); params.push(severity) }
    if (engagement_id) { conditions.push('engagement_id = ?'); params.push(engagement_id) }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    return this.db
      .prepare(`SELECT * FROM residual_unknown ${where} ORDER BY recorded_at DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset)
      .map(parseUnknownRow)
  }
}


function initializeLedger(db) {
  const existing = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('evidence','residual_unknown','evidence_verification')").all()
  const names = new Set(existing.map(row => row.name))
  if (names.size && (!names.has('evidence') || !names.has('residual_unknown'))) {
    throw new Error('incomplete evidence ledger schema')
  }
  if (names.size < 3) db.exec(EVIDENCE_LEDGER_DDL)
}

function migrateUnknownStatus(db) {
  const schema = db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='residual_unknown'")
  if (schema.get().sql.includes("'withdrawn'")) return
  db.exec('BEGIN IMMEDIATE')
  try {
    const sql = schema.get().sql
    if (!sql.includes("'withdrawn'")) {
      const oldCheck = "status IN ('open','investigating','blocked','contradicted','resolved')"
      if (!sql.includes(oldCheck)) throw new Error('unrecognized residual_unknown status constraint')
      const dependents = db.prepare("SELECT sql FROM sqlite_schema WHERE tbl_name='residual_unknown' AND type IN ('index','trigger') AND sql IS NOT NULL").all()
      const replacement = sql.replace(oldCheck, oldCheck.slice(0, -1) + ",'withdrawn')").replace(/CREATE TABLE "?residual_unknown"?/i, 'CREATE TABLE residual_unknown_migration')
      db.exec(replacement)
      db.exec('INSERT INTO residual_unknown_migration SELECT * FROM residual_unknown; DROP TABLE residual_unknown; ALTER TABLE residual_unknown_migration RENAME TO residual_unknown')
      for (const item of dependents) db.exec(item.sql)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function semanticId({operation, parameters = {}, result, confidence = 'inferred', authority = 'tool-output', limitations = [], supporting_ev_ids = []}) {
  return evidenceId({operation, parameters: sanitizeForHash(parameters), result: sanitizeForHash(result),
    confidence, authority, limitations, supporting_ev_ids: [...supporting_ev_ids].sort()})
}

function parseEvidenceRow(row) {
  const record = { ...row, parameters: JSON.parse(row.parameters), result: JSON.parse(row.result),
    limitations: JSON.parse(row.limitations), supporting_ev_ids: JSON.parse(row.supporting_ev_ids) }
  if ((record.confidence === 'observed' && record.authority === 'subagent-report') ||
      !Array.isArray(record.supporting_ev_ids) || !Array.isArray(record.limitations) || semanticId(record) !== row.ev_id) {
    throw new Error('evidence integrity mismatch: ' + row.ev_id)
  }
  return record
}

function parseUnknownRow(row) {
  return {
    ...row,
    supporting_ev_ids: safeJsonParse(row.supporting_ev_ids, []),
    contradicting_ev_ids: safeJsonParse(row.contradicting_ev_ids, []),
  }
}

function safeJsonParse(text, fallback) {
  try {
    return JSON.parse(text)
  } catch {
    return fallback
  }
}

function sanitizeForHash(value) {
  if (value === undefined) return null
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'function') return '[function]'
  if (typeof value === 'symbol') return '[symbol]'
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(sanitizeForHash)
  const out = Object.create(null)
  for (const [k, v] of Object.entries(value)) out[k] = sanitizeForHash(v)
  return out
}
