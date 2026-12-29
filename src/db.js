const fs = require('node:fs');
const path = require('node:path');

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const VALID_TYPES = new Set(['feed', 'pee', 'poop', 'temp', 'supplement']);
const VALID_FEED_METHODS = new Set(['breast_direct', 'breast_bottle', 'formula']);
const VALID_SIDES = new Set(['left', 'right', 'both', '']);
const VALID_SUPPLEMENTS = new Set(['ad', 'd3', 'probiotics']);

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatLocalDate(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function formatLocalDateTime(date = new Date()) {
  return `${formatLocalDate(date)}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function addDays(dateStr, delta) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + delta);
  return formatLocalDate(dt);
}

function computeDailySummary(records) {
  const summary = {
    total_records: records.length,
    feed_count: 0,
    total_milk_ml: 0,
    feed_breakdown: {
      breast_direct: { count: 0, ml: 0, duration_min: 0 },
      breast_bottle: { count: 0, ml: 0 },
      formula: { count: 0, ml: 0 },
    },
    pee_count: 0,
    poop_count: 0,
    temp_count: 0,
    latest_temp: null,
    max_temp: null,
    min_temp: null,
    supplements: {
      count: 0,
      ad: 0,
      d3: 0,
      probiotics: 0,
      latest_by_type: {},
    },
  };

  for (const r of records) {
    if (r.type === 'feed') {
      summary.feed_count += 1;
      const ml = typeof r.amount_ml === 'number' && !Number.isNaN(r.amount_ml) ? r.amount_ml : 0;
      summary.total_milk_ml += ml;
      if (r.feed_method && summary.feed_breakdown[r.feed_method]) {
        summary.feed_breakdown[r.feed_method].count += 1;
        summary.feed_breakdown[r.feed_method].ml += ml;
        if (r.feed_method === 'breast_direct' && typeof r.duration_min === 'number') {
          summary.feed_breakdown.breast_direct.duration_min += r.duration_min;
        }
      }
    } else if (r.type === 'pee') {
      summary.pee_count += 1;
    } else if (r.type === 'poop') {
      summary.poop_count += 1;
    } else if (r.type === 'temp' && typeof r.temperature === 'number') {
      summary.temp_count += 1;
      if (summary.latest_temp === null) {
        summary.latest_temp = {
          temperature: r.temperature,
          recorded_at: r.recorded_at,
          temp_site: r.temp_site || '',
        };
      }
      if (summary.max_temp === null || r.temperature > summary.max_temp) {
        summary.max_temp = r.temperature;
      }
      if (summary.min_temp === null || r.temperature < summary.min_temp) {
        summary.min_temp = r.temperature;
      }
    } else if (r.type === 'supplement') {
      summary.supplements.count += 1;
      if (r.supplement_type && summary.supplements[r.supplement_type] !== undefined) {
        summary.supplements[r.supplement_type] += 1;
        if (!summary.supplements.latest_by_type[r.supplement_type]) {
          summary.supplements.latest_by_type[r.supplement_type] = {
            recorded_at: r.recorded_at,
            dosage: r.dosage || '',
          };
        }
      }
    }
  }

  return summary;
}

class SqliteStore {
  constructor(dbPath) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.dbPath = dbPath;
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.initSchema();
  }

  initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL CHECK(type IN ('feed', 'pee', 'poop', 'temp', 'supplement')),
        recorded_at TEXT NOT NULL,
        feed_method TEXT,
        amount_ml INTEGER,
        duration_min INTEGER,
        side TEXT,
        temperature REAL,
        temp_site TEXT,
        diaper_detail TEXT,
        supplement_type TEXT,
        dosage TEXT,
        note TEXT DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    // Migrate older databases whose CHECK constraint or columns don't yet support 'supplement'
    const tableInfo = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'records'")
      .get();
    if (tableInfo && typeof tableInfo.sql === 'string' && !tableInfo.sql.includes("'supplement'")) {
      this.db.exec(`
        BEGIN TRANSACTION;
        ALTER TABLE records RENAME TO records_v1_backup;
        CREATE TABLE records (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          type TEXT NOT NULL CHECK(type IN ('feed', 'pee', 'poop', 'temp', 'supplement')),
          recorded_at TEXT NOT NULL,
          feed_method TEXT,
          amount_ml INTEGER,
          duration_min INTEGER,
          side TEXT,
          temperature REAL,
          temp_site TEXT,
          diaper_detail TEXT,
          supplement_type TEXT,
          dosage TEXT,
          note TEXT DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO records (
          id, type, recorded_at, feed_method, amount_ml, duration_min, side,
          temperature, temp_site, diaper_detail, note, created_at, updated_at
        )
        SELECT
          id, type, recorded_at, feed_method, amount_ml, duration_min, side,
          temperature, temp_site, diaper_detail, note, created_at, updated_at
        FROM records_v1_backup;
        DROP TABLE records_v1_backup;
        COMMIT;
      `);
    }

    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_records_recorded_at ON records(recorded_at DESC);
      CREATE INDEX IF NOT EXISTS idx_records_type_date ON records(type, recorded_at DESC);
    `);

    const insertDefault = this.db.prepare(
      'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
    );
    insertDefault.run('baby_name', '小宝贝');
    insertDefault.run('birth_date', '');
  }

  getProfile() {
    const rows = this.db.prepare('SELECT key, value FROM settings').all();
    const profile = { baby_name: '小宝贝', birth_date: '' };
    for (const row of rows) {
      if (row.key === 'baby_name' || row.key === 'birth_date') {
        profile[row.key] = row.value;
      }
    }
    return profile;
  }

  updateProfile({ baby_name, birth_date }) {
    const upsert = this.db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    if (typeof baby_name === 'string') {
      upsert.run('baby_name', baby_name.trim() || '小宝贝');
    }
    if (typeof birth_date === 'string') {
      upsert.run('birth_date', birth_date.trim());
    }
    return this.getProfile();
  }

  listRecords({ date, type, startDate, endDate } = {}) {
    const clauses = [];
    const params = [];

    if (date) {
      clauses.push('substr(recorded_at, 1, 10) = ?');
      params.push(date);
    } else {
      if (startDate) {
        clauses.push('substr(recorded_at, 1, 10) >= ?');
        params.push(startDate);
      }
      if (endDate) {
        clauses.push('substr(recorded_at, 1, 10) <= ?');
        params.push(endDate);
      }
    }

    if (type && type !== 'all') {
      clauses.push('type = ?');
      params.push(type);
    }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const sql = `SELECT * FROM records ${where} ORDER BY recorded_at DESC, id DESC`;
    return this.db.prepare(sql).all(...params);
  }

  getRecordById(id) {
    return this.db.prepare('SELECT * FROM records WHERE id = ?').get(id) || null;
  }

  getLatestByType(type) {
    return (
      this.db
        .prepare('SELECT * FROM records WHERE type = ? ORDER BY recorded_at DESC, id DESC LIMIT 1')
        .get(type) || null
    );
  }

  createRecord(data) {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO records (
        type, recorded_at, feed_method, amount_ml, duration_min, side,
        temperature, temp_site, diaper_detail, supplement_type, dosage, note, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const result = stmt.run(
      data.type,
      data.recorded_at,
      data.feed_method ?? null,
      data.amount_ml ?? null,
      data.duration_min ?? null,
      data.side ?? null,
      data.temperature ?? null,
      data.temp_site ?? null,
      data.diaper_detail ?? null,
      data.supplement_type ?? null,
      data.dosage ?? null,
      data.note ?? '',
      now,
      now
    );
    return this.getRecordById(Number(result.lastInsertRowid));
  }

  updateRecord(id, data) {
    const existing = this.getRecordById(id);
    if (!existing) return null;

    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      UPDATE records SET
        type = ?,
        recorded_at = ?,
        feed_method = ?,
        amount_ml = ?,
        duration_min = ?,
        side = ?,
        temperature = ?,
        temp_site = ?,
        diaper_detail = ?,
        supplement_type = ?,
        dosage = ?,
        note = ?,
        updated_at = ?
      WHERE id = ?
    `);
    stmt.run(
      data.type,
      data.recorded_at,
      data.feed_method ?? null,
      data.amount_ml ?? null,
      data.duration_min ?? null,
      data.side ?? null,
      data.temperature ?? null,
      data.temp_site ?? null,
      data.diaper_detail ?? null,
      data.supplement_type ?? null,
      data.dosage ?? null,
      data.note ?? '',
      now,
      id
    );
    return this.getRecordById(id);
  }

  deleteRecord(id) {
    const result = this.db.prepare('DELETE FROM records WHERE id = ?').run(id);
    return result.changes > 0;
  }

  getDailyStats({ days = 7, endDate = formatLocalDate() } = {}) {
    const safeDays = Math.min(Math.max(Number(days) || 7, 1), 60);
    const startDate = addDays(endDate, -(safeDays - 1));
    const records = this.listRecords({ startDate, endDate });

    const byDate = new Map();
    for (let i = 0; i < safeDays; i++) {
      const d = addDays(startDate, i);
      byDate.set(d, []);
    }
    for (const r of records) {
      const d = String(r.recorded_at).slice(0, 10);
      if (byDate.has(d)) {
        byDate.get(d).push(r);
      }
    }

    const series = [];
    for (const [date, list] of byDate.entries()) {
      series.push({
        date,
        ...computeDailySummary(list),
      });
    }
    return { startDate, endDate, days: safeDays, series };
  }

  close() {
    this.db.close();
  }
}

class JsonStore {
  constructor(jsonPath) {
    fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
    this.jsonPath = jsonPath;
    this.state = {
      nextId: 1,
      profile: { baby_name: '小宝贝', birth_date: '' },
      records: [],
    };
    this.load();
  }

  load() {
    if (fs.existsSync(this.jsonPath)) {
      try {
        const raw = fs.readFileSync(this.jsonPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.records)) {
          this.state = parsed;
        }
      } catch {
        // Keep empty state if file is unreadable
      }
    }
  }

  save() {
    const tmp = `${this.jsonPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, this.jsonPath);
  }

  getProfile() {
    return { ...this.state.profile };
  }

  updateProfile({ baby_name, birth_date }) {
    if (typeof baby_name === 'string') {
      this.state.profile.baby_name = baby_name.trim() || '小宝贝';
    }
    if (typeof birth_date === 'string') {
      this.state.profile.birth_date = birth_date.trim();
    }
    this.save();
    return this.getProfile();
  }

  listRecords({ date, type, startDate, endDate } = {}) {
    return this.state.records
      .filter((r) => {
        const d = String(r.recorded_at).slice(0, 10);
        if (date && d !== date) return false;
        if (!date && startDate && d < startDate) return false;
        if (!date && endDate && d > endDate) return false;
        if (type && type !== 'all' && r.type !== type) return false;
        return true;
      })
      .sort((a, b) => {
        if (b.recorded_at !== a.recorded_at) {
          return b.recorded_at.localeCompare(a.recorded_at);
        }
        return b.id - a.id;
      });
  }

  getRecordById(id) {
    return this.state.records.find((r) => r.id === id) || null;
  }

  getLatestByType(type) {
    const list = this.listRecords({ type });
    return list[0] || null;
  }

  createRecord(data) {
    const now = new Date().toISOString();
    const record = {
      id: this.state.nextId++,
      type: data.type,
      recorded_at: data.recorded_at,
      feed_method: data.feed_method ?? null,
      amount_ml: data.amount_ml ?? null,
      duration_min: data.duration_min ?? null,
      side: data.side ?? null,
      temperature: data.temperature ?? null,
      temp_site: data.temp_site ?? null,
      diaper_detail: data.diaper_detail ?? null,
      supplement_type: data.supplement_type ?? null,
      dosage: data.dosage ?? null,
      note: data.note ?? '',
      created_at: now,
      updated_at: now,
    };
    this.state.records.push(record);
    this.save();
    return record;
  }

  updateRecord(id, data) {
    const idx = this.state.records.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    const now = new Date().toISOString();
    const updated = {
      ...this.state.records[idx],
      type: data.type,
      recorded_at: data.recorded_at,
      feed_method: data.feed_method ?? null,
      amount_ml: data.amount_ml ?? null,
      duration_min: data.duration_min ?? null,
      side: data.side ?? null,
      temperature: data.temperature ?? null,
      temp_site: data.temp_site ?? null,
      diaper_detail: data.diaper_detail ?? null,
      supplement_type: data.supplement_type ?? null,
      dosage: data.dosage ?? null,
      note: data.note ?? '',
      updated_at: now,
    };
    this.state.records[idx] = updated;
    this.save();
    return updated;
  }

  deleteRecord(id) {
    const before = this.state.records.length;
    this.state.records = this.state.records.filter((r) => r.id !== id);
    if (this.state.records.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  getDailyStats({ days = 7, endDate = formatLocalDate() } = {}) {
    const safeDays = Math.min(Math.max(Number(days) || 7, 1), 60);
    const startDate = addDays(endDate, -(safeDays - 1));
    const records = this.listRecords({ startDate, endDate });

    const byDate = new Map();
    for (let i = 0; i < safeDays; i++) {
      const d = addDays(startDate, i);
      byDate.set(d, []);
    }
    for (const r of records) {
      const d = String(r.recorded_at).slice(0, 10);
      if (byDate.has(d)) {
        byDate.get(d).push(r);
      }
    }

    const series = [];
    for (const [date, list] of byDate.entries()) {
      series.push({
        date,
        ...computeDailySummary(list),
      });
    }
    return { startDate, endDate, days: safeDays, series };
  }

  close() {}
}

function createStore(dataDir) {
  if (DatabaseSync) {
    return new SqliteStore(path.join(dataDir, 'baby-log.db'));
  }
  return new JsonStore(path.join(dataDir, 'baby-log.json'));
}

module.exports = {
  createStore,
  computeDailySummary,
  formatLocalDate,
  formatLocalDateTime,
  addDays,
  VALID_TYPES,
  VALID_FEED_METHODS,
  VALID_SIDES,
  VALID_SUPPLEMENTS,
};
