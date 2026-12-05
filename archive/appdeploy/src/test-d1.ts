/**
 * Fausse base D1 en mémoire pour les tests de bout en bout de l'API.
 *
 * L'API Cloudflare (functions/api/[[path]].ts) ne peut pas tourner localement
 * sans wrangler ni vraie base D1 : les tests appellent donc son handler
 * `onRequest` directement, avec cette simulation fidèle de l'interface
 * D1Database (`prepare` / `bind` / `first` / `all` / `run`).
 *
 * La simulation comprend le sous-ensemble SQL réellement utilisé par le
 * handler : CREATE TABLE (sans effet), INSERT (avec ON CONFLICT DO UPDATE),
 * SELECT (projection avec alias, WHERE avec `=` / `<` / `>` et littéraux,
 * ORDER BY, LIMIT / OFFSET, COUNT(*)), UPDATE et DELETE.
 */

export type Row = Record<string, unknown>;

export interface D1Statement {
  bind(...params: unknown[]): D1Statement;
  first<T = Row>(): Promise<T | null>;
  all<T = Row>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean }>;
}

export interface D1DatabaseLike {
  prepare(sql: string): D1Statement;
}

function normalize(sql: string): string {
  return sql.replace(/\s+/g, " ").trim();
}

function columnName(raw: string): string {
  const parts = raw.trim().split(".");
  return parts[parts.length - 1];
}

export function createTestDb(): D1DatabaseLike {
  const tables = new Map<string, Row[]>();

  const table = (name: string): Row[] => {
    let rows = tables.get(name);
    if (!rows) {
      rows = [];
      tables.set(name, rows);
    }
    return rows;
  };

  function compareValues(a: unknown, b: unknown): number {
    if (typeof a === "number" && typeof b === "number") return a - b;
    return String(a).localeCompare(String(b));
  }

  function matchesWhere(row: Row, where: string | undefined, params: unknown[]): boolean {
    if (!where) return true;
    let index = 0;
    for (const rawCondition of where.split(" AND ")) {
      const condition = rawCondition.trim();
      const match = condition.match(/^([\w.]+)\s*(=|<|>|<=|>=)\s*(\?|'[^']*')$/);
      if (!match) throw new Error(`Condition WHERE non prise en charge : ${condition}`);
      const value = match[3] === "?" ? params[index++] : match[3].slice(1, -1);
      const actual = row[columnName(match[1])];
      const compared = compareValues(actual, value);
      if (match[2] === "=" && actual !== value) return false;
      if (match[2] === "<" && !(compared < 0)) return false;
      if (match[2] === ">" && !(compared > 0)) return false;
      if (match[2] === "<=" && !(compared <= 0)) return false;
      if (match[2] === ">=" && !(compared >= 0)) return false;
    }
    return true;
  }

  function project(row: Row, selectList: string): Row {
    const out: Row = {};
    for (const rawItem of selectList.split(",")) {
      const item = rawItem.trim();
      const aliased = item.match(/^([\w.*]+)(?:\s+AS\s+(\w+))?$/i);
      if (!aliased) throw new Error(`Projection non prise en charge : ${item}`);
      const key = aliased[2] ?? columnName(aliased[1]);
      out[key] = aliased[1] === "*" ? row : row[columnName(aliased[1])];
    }
    return out;
  }

  function execute(sql: string, params: unknown[]): { rows: Row[]; success: boolean } {
    const query = normalize(sql);
    if (query.startsWith("CREATE TABLE")) return { rows: [], success: true };

    const insert = query.match(/^INSERT INTO (\w+) \(([^)]+)\) VALUES \(([^)]+)\)(?: ON CONFLICT\(([^)]+)\) DO UPDATE SET (.+))?$/);
    if (insert) {
      const rows = table(insert[1]);
      const columns = insert[2].split(",").map((c) => c.trim());
      let index = 0;
      const next: Row = {};
      for (const column of columns) next[column] = params[index++];
      if (insert[4]) {
        const conflictColumns = insert[4].split(",").map((c) => c.trim());
        const existing = rows.find((row) => conflictColumns.every((c) => row[c] === next[c]));
        if (existing) {
          for (const rawAssignment of insert[5].split(",")) {
            const assignment = rawAssignment.trim().match(/^(\w+) = (.+)$/);
            if (!assignment) throw new Error(`Affectation non prise en charge : ${rawAssignment}`);
            const excluded = assignment[2].match(/^excluded\.(\w+)$/);
            const increment = assignment[2].match(/^[\w.]+\.(\w+) \+ 1$/);
            if (excluded) existing[assignment[1]] = next[excluded[1]];
            else if (increment) existing[assignment[1]] = (existing[increment[1]] as number) + 1;
            else if (assignment[2] === "?") existing[assignment[1]] = params[index++];
            else throw new Error(`Affectation non prise en charge : ${rawAssignment}`);
          }
          return { rows: [], success: true };
        }
      }
      rows.push(next);
      return { rows: [], success: true };
    }

    const select = query.match(/^SELECT (.+?) FROM (\w+)(?: WHERE (.+?))?(?: ORDER BY (.+?))?(?: LIMIT (\?|\d+)(?: OFFSET (\?|\d+))?)?$/);
    if (select) {
      let rows = table(select[2]).filter((row) => matchesWhere(row, select[3], params));
      const count = select[1].match(/^COUNT\(\*\) AS (\w+)$/i);
      if (count) return { rows: [{ [count[1]]: rows.length }], success: true };
      if (select[4]) {
        const keys = select[4].split(",").map((part) => {
          const order = part.trim().match(/^([\w.]+)(?:\s+(ASC|DESC))?$/i);
          if (!order) throw new Error(`Tri non pris en charge : ${part}`);
          return { column: columnName(order[1]), direction: (order[2] ?? "ASC").toUpperCase() };
        });
        rows = [...rows].sort((a, b) => {
          for (const key of keys) {
            const compared = compareValues(a[key.column], b[key.column]);
            if (compared !== 0) return key.direction === "DESC" ? -compared : compared;
          }
          return 0;
        });
      }
      if (select[5] !== undefined) {
        const whereParamCount = (select[3]?.match(/\?/g) ?? []).length;
        const limit = select[5] === "?" ? (params[whereParamCount] as number) : Number(select[5]);
        const offset =
          select[6] === undefined ? 0 : select[6] === "?" ? (params[whereParamCount + 1] as number) : Number(select[6]);
        rows = rows.slice(offset, offset + limit);
      }
      return { rows: rows.map((row) => project(row, select[1])), success: true };
    }

    const update = query.match(/^UPDATE (\w+) SET (.+?) WHERE (.+)$/);
    if (update) {
      const assignments = update[2].split(",").map((raw, i) => {
        const assignment = raw.trim().match(/^(\w+) = \?$/);
        if (!assignment) throw new Error(`Affectation non prise en charge : ${raw}`);
        return { column: assignment[1], value: params[i] };
      });
      const whereParams = params.slice(assignments.length);
      for (const row of table(update[1])) {
        if (matchesWhere(row, update[3], whereParams)) {
          for (const assignment of assignments) row[assignment.column] = assignment.value;
        }
      }
      return { rows: [], success: true };
    }

    const remove = query.match(/^DELETE FROM (\w+)(?: WHERE (.+))?$/);
    if (remove) {
      const kept = table(remove[1]).filter((row) => !matchesWhere(row, remove[2], params));
      tables.set(remove[1], kept);
      return { rows: [], success: true };
    }

    throw new Error(`Requête SQL non prise en charge par la fausse D1 : ${query}`);
  }

  return {
    prepare(sql: string): D1Statement {
      let bound: unknown[] = [];
      const statement: D1Statement = {
        bind(...params: unknown[]): D1Statement {
          bound = params;
          return statement;
        },
        async first<T = Row>(): Promise<T | null> {
          const { rows } = execute(sql, bound);
          return (rows[0] as T | undefined) ?? null;
        },
        async all<T = Row>(): Promise<{ results: T[] }> {
          const { rows } = execute(sql, bound);
          return { results: rows as T[] };
        },
        async run(): Promise<{ success: boolean }> {
          return execute(sql, bound);
        },
      };
      return statement;
    },
  };
}
