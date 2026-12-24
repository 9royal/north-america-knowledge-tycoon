import { DatabaseSync } from 'node:sqlite';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

/**
 * An in-memory D1 boundary backed by SQLite itself. Queries are never matched or
 * answered from fixtures: constraints, conditional updates and JSON functions
 * execute in node:sqlite. batch() commits all statements or rolls all of them back.
 */
export class SQLiteD1 {
  #db;
  #batchSequence = 0;

  constructor(filename = ':memory:') {
    this.#db = new DatabaseSync(filename);
    this.#db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  }

  prepare(sql) {
    if (typeof sql !== 'string') throw new TypeError('D1 SQL must be a string');
    return new SQLiteD1Statement(this, sql, []);
  }

  async exec(sql) {
    const started = performance.now();
    try {
      this.#db.exec(sql);
      return { count: sql.split(';').filter(part => part.trim()).length, duration: performance.now() - started };
    } catch (error) {
      throw d1Error(error);
    }
  }

  async batch(statements) {
    if (!Array.isArray(statements)) throw new TypeError('D1 batch expects an array');
    const savepoint = `d1_test_batch_${++this.#batchSequence}`;
    this.#db.exec(`SAVEPOINT ${savepoint}`);
    try {
      const results = statements.map(statement => {
        if (!(statement instanceof SQLiteD1Statement) || statement.owner !== this) {
          throw new TypeError('Every batch statement must belong to this database');
        }
        return this.execute(statement.sql, statement.parameters, 'all');
      });
      this.#db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      return results;
    } catch (error) {
      this.#db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      this.#db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      throw d1Error(error);
    }
  }

  execute(sql, parameters, method) {
    const started = performance.now();
    try {
      const before = Number(this.#db.prepare('SELECT total_changes() AS value').get().value);
      const statement = this.#db.prepare(sql);
      const values = parameters.map(binding);
      let results = [], runResult;
      if (method === 'run') {
        runResult = statement.run(...values);
      } else {
        results = statement.all(...values).map(row => Object.fromEntries(Object.entries(row)));
      }
      const after = Number(this.#db.prepare('SELECT total_changes() AS value').get().value);
      const lastRow = Number(this.#db.prepare('SELECT last_insert_rowid() AS value').get().value);
      return {
        success: true,
        results,
        meta: {
          changes: Number(runResult?.changes ?? (after - before)),
          last_row_id: lastRow,
          changed_db: after !== before,
          duration: performance.now() - started,
          rows_read: results.length,
          rows_written: after - before,
          size_after: 0,
        },
      };
    } catch (error) {
      throw d1Error(error);
    }
  }

  columns(sql) {
    return this.#db.prepare(sql).columns().map(column => column.name);
  }

  /** Inspect the persistence boundary without coupling tests to table names. */
  persistedRows() {
    const tables = this.#db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
    return Object.fromEntries(tables.map(({ name }) => [name, this.#db.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all()]));
  }

  close() {
    this.#db.close();
  }
}

class SQLiteD1Statement {
  constructor(owner, sql, parameters) {
    this.owner = owner;
    this.sql = sql;
    this.parameters = parameters;
  }

  bind(...parameters) {
    parameters.forEach(binding);
    return new SQLiteD1Statement(this.owner, this.sql, parameters);
  }

  async first(column) {
    const row = this.owner.execute(this.sql, this.parameters, 'all').results[0] ?? null;
    return column === undefined ? row : row?.[column] ?? null;
  }

  async all() {
    return this.owner.execute(this.sql, this.parameters, 'all');
  }

  async run() {
    return this.owner.execute(this.sql, this.parameters, 'run');
  }

  async raw(options = {}) {
    const rows = this.owner.execute(this.sql, this.parameters, 'all').results;
    const columns = this.owner.columns(this.sql);
    const output = rows.map(row => columns.map(column => row[column]));
    return options.columnNames ? [columns, ...output] : output;
  }
}

function binding(value) {
  if (value === null || typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new TypeError(`D1_TYPE_ERROR: Unsupported binding type ${typeof value}`);
}

function d1Error(error) {
  if (error.message?.startsWith('D1_')) return error;
  return new Error(`D1_ERROR: ${error.message}`, { cause: error });
}

export async function createMigratedD1(directory) {
  const database = new SQLiteD1();
  try {
    const files = (await readdir(directory)).filter(name => name.endsWith('.sql')).sort();
    if (!files.length) throw new Error('No SQL migration was available for the API test');
    for (const name of files) await database.exec(await readFile(resolve(directory, name), 'utf8'));
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}
