/**
 * Fausse base D1 en mémoire pour les tests de bout en bout de l'API.
 *
 * L'API Cloudflare (functions/api/[[path]].ts) ne peut pas tourner localement
 * sans wrangler ni vraie base D1 : les tests appellent donc son handler
 * `onRequest` directement, avec cette simulation fidèle de l'interface
 * D1Database (`prepare` / `bind` / `first` / `all` / `run` / `batch`).
 *
 * La simulation comprend le sous-ensemble SQL réellement utilisé par le
 * handler : CREATE TABLE, ALTER TABLE, CREATE INDEX, PRAGMA table_info (sans effet), INSERT (avec ON CONFLICT DO UPDATE et OR IGNORE
 * et contrôle des colonnes UNIQUE), SELECT (projection avec alias, JOIN
 * simple INNER ou LEFT sur une égalité, WHERE avec `=` / `<` / `>` /
 * `<=` / `>=`, littéraux, `json_extract()` et groupes OR, ORDER BY,
 * LIMIT / OFFSET, COUNT(*)), UPDATE et DELETE.
 *
 * Hors périmètre : la liste des salons (GET /api/rooms), qui combine
 * plusieurs JOIN, GROUP BY et COUNT(DISTINCT) — aucun test ne l'appelle
 * avec authentification.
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
  batch(statements: D1Statement[]): Promise<Array<{ success: boolean }>>;
}

function normalize(sql: string): string {
  return sql.replace(/\s+/g, " ").trim();
}

function columnName(raw: string): string {
  const parts = raw.trim().split(".");
  return parts[parts.length - 1];
}

/** Colonnes UNIQUE (ou clés primaires) par table, d'après le schéma. */
const UNIQUE_KEYS: Record<string, string[][]> = {
  users: [["email"]],
  sessions: [["token_hash"]], email_tokens: [["token_hash"]],
  invites: [["code"]],
  rooms: [["id"]],
  room_members: [["id"]],
  app_records: [["table_name", "id"]],
  rate_limits: [["key", "window_start"]],
};

interface JoinSpec {
  kind: "INNER" | "LEFT";
  table: string;
  alias: string;
  on: string;
}

interface SelectSpec {
  selectList: string;
  baseTable: string;
  baseAlias: string;
  join?: JoinSpec;
  where?: string;
  orderBy?: string;
  limit?: string;
  offset?: string;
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

  /** Lit une colonne (qualifiée ou non) ou un json_extract() dans une ligne. */
  function resolveColumn(row: Row, raw: string): unknown {
    const trimmed = raw.trim();
    const json = trimmed.match(/^json_extract\(([\w.]+),\s*'\$\.([\w]+)'\)$/);
    if (json) {
      const rawPayload = resolveColumn(row, json[1]);
      if (typeof rawPayload !== "string") return undefined;
      try {
        return (JSON.parse(rawPayload) as Row)[json[2]];
      } catch {
        return undefined;
      }
    }
    if (trimmed in row) return row[trimmed];
    const suffix = `.${columnName(trimmed)}`;
    for (const key of Object.keys(row)) {
      if (key.endsWith(suffix)) return row[key];
    }
    return undefined;
  }

  /** Qualifie chaque colonne d'une ligne avec le nom de sa table (ou son alias). */
  function qualify(row: Row, qualifier: string): Row {
    const out: Row = { ...row };
    for (const [key, value] of Object.entries(row)) out[`${qualifier}.${key}`] = value;
    return out;
  }

  function evalCondition(row: Row, condition: string, params: unknown[], cursor: { index: number }): boolean {
    const match = condition.match(/^(.+?)\s*(=|<|>|<=|>=)\s*(\?|'[^']*')$/);
    if (!match) throw new Error(`Condition WHERE non prise en charge : ${condition}`);
    const value = match[3] === "?" ? params[cursor.index++] : match[3].slice(1, -1);
    const actual = resolveColumn(row, match[1]);
    const compared = compareValues(actual, value);
    if (match[2] === "=") return actual === value;
    if (match[2] === "<") return compared < 0;
    if (match[2] === ">") return compared > 0;
    if (match[2] === "<=") return compared <= 0;
    return compared >= 0;
  }

  function matchesWhere(row: Row, where: string | undefined, params: unknown[], startIndex: number): boolean {
    if (!where) return true;
    for (const orGroup of where.split(" OR ")) {
      const cursor = { index: startIndex };
      let groupOk = true;
      for (const rawCondition of orGroup.split(" AND ")) {
        if (!evalCondition(row, rawCondition.trim(), params, cursor)) {
          groupOk = false;
          break;
        }
      }
      if (groupOk) return true;
    }
    return false;
  }

  function matchesOn(merged: Row, on: string, params: unknown[], cursor: { index: number }): boolean {
    for (const rawCondition of on.split(" AND ")) {
      const condition = rawCondition.trim();
      const match = condition.match(/^([\w.]+)\s*=\s*(\?|[\w.]+)$/);
      if (!match) throw new Error(`Condition JOIN non prise en charge : ${condition}`);
      const left = resolveColumn(merged, match[1]);
      const right = match[2] === "?" ? params[cursor.index++] : resolveColumn(merged, match[2]);
      if (left !== right) return false;
    }
    return true;
  }

  function applySet(row: Row, setClause: string, next: Row, params: unknown[], startIndex: number): void {
    let index = startIndex;
    for (const rawAssignment of setClause.split(",")) {
      const assignment = rawAssignment.trim().match(/^(\w+)\s*=\s*(.+)$/);
      if (!assignment) throw new Error(`Affectation non prise en charge : ${rawAssignment}`);
      const excluded = assignment[2].match(/^excluded\.(\w+)$/);
      const increment = assignment[2].match(/^[\w.]+\.(\w+) \+ 1$/);
      if (excluded) row[assignment[1]] = next[excluded[1]];
      else if (increment) row[assignment[1]] = (row[increment[1]] as number) + 1;
      else if (assignment[2] === "?") row[assignment[1]] = params[index++];
      else throw new Error(`Affectation non prise en charge : ${rawAssignment}`);
    }
  }

  function project(row: Row, selectList: string): Row {
    if (selectList.trim() === "*") return { ...row };
    const out: Row = {};
    for (const rawItem of selectList.split(",")) {
      const item = rawItem.trim();
      const literal = item.match(/^(\d+)(?:\s+AS\s+(\w+))?$/);
      if (literal) {
        out[literal[2] ?? literal[1]] = Number(literal[1]);
        continue;
      }
      const aliased = item.match(/^([\w.*]+)(?:\s+AS\s+(\w+))?$/i);
      if (!aliased) throw new Error(`Projection non prise en charge : ${item}`);
      const key = aliased[2] ?? columnName(aliased[1]);
      out[key] = aliased[1] === "*" ? row : resolveColumn(row, aliased[1]);
    }
    return out;
  }

  function parseSelect(query: string): SelectSpec {
    let rest = query;
    let limit: string | undefined;
    let offset: string | undefined;
    const limitMatch = rest.match(/ LIMIT (\?|\d+)(?: OFFSET (\?|\d+))?$/);
    if (limitMatch) {
      limit = limitMatch[1];
      offset = limitMatch[2];
      rest = rest.slice(0, limitMatch.index);
    }
    let orderBy: string | undefined;
    const orderMatch = rest.match(/ ORDER BY (.+)$/);
    if (orderMatch) {
      orderBy = orderMatch[1];
      rest = rest.slice(0, orderMatch.index);
    }
    let where: string | undefined;
    const whereMatch = rest.match(/ WHERE (.+)$/);
    if (whereMatch) {
      where = whereMatch[1];
      rest = rest.slice(0, whereMatch.index);
    }
    const fromMatch = rest.match(/^SELECT (.+?) FROM (.+)$/);
    if (!fromMatch) throw new Error(`SELECT non pris en charge : ${query}`);
    const fromPart = fromMatch[2];
    const joinMatch = fromPart.match(
      /^(\w+)(?:\s+(?:AS\s+)?(?!JOIN\b|LEFT\b)(\w+))?\s+(LEFT\s+)?JOIN\s+(\w+)(?:\s+(?:AS\s+)?(?!ON\b)(\w+))?\s+ON\s+(.+)$/,
    );
    if (joinMatch) {
      return {
        selectList: fromMatch[1],
        baseTable: joinMatch[1],
        baseAlias: joinMatch[2] ?? joinMatch[1],
        join: {
          kind: joinMatch[3] ? "LEFT" : "INNER",
          table: joinMatch[4],
          alias: joinMatch[5] ?? joinMatch[4],
          on: joinMatch[6],
        },
        where,
        orderBy,
        limit,
        offset,
      };
    }
    const baseMatch = fromPart.trim().match(/^(\w+)(?:\s+(?:AS\s+)?(\w+))?$/);
    if (!baseMatch) throw new Error(`FROM non pris en charge : ${fromPart}`);
    return {
      selectList: fromMatch[1],
      baseTable: baseMatch[1],
      baseAlias: baseMatch[2] ?? baseMatch[1],
      where,
      orderBy,
      limit,
      offset,
    };
  }

  function executeSelect(spec: SelectSpec, params: unknown[]): Row[] {
    const onParams = spec.join ? (spec.join.on.match(/\?/g) ?? []).length : 0;
    let rows: Row[];
    if (spec.join) {
      const joined: Row[] = [];
      for (const baseRow of table(spec.baseTable)) {
        const baseMerged = qualify(baseRow, spec.baseAlias);
        let matched = false;
        for (const joinedRow of table(spec.join.table)) {
          const merged = { ...baseMerged, ...qualify(joinedRow, spec.join.alias) };
          if (matchesOn(merged, spec.join.on, params, { index: 0 })) {
            matched = true;
            joined.push(merged);
          }
        }
        if (!matched && spec.join.kind === "LEFT") joined.push(baseMerged);
      }
      rows = joined;
    } else {
      rows = table(spec.baseTable).map((row) => qualify(row, spec.baseAlias));
    }
    rows = rows.filter((row) => matchesWhere(row, spec.where, params, onParams));
    const count = spec.selectList.match(/^COUNT\(\*\) AS (\w+)$/i);
    if (count) return [{ [count[1]]: rows.length }];
    if (spec.orderBy) {
      const keys = spec.orderBy.split(",").map((part) => {
        const order = part.trim().match(/^([\w.]+)(?:\s+(ASC|DESC))?$/i);
        if (!order) throw new Error(`Tri non pris en charge : ${part}`);
        return { column: order[1], direction: (order[2] ?? "ASC").toUpperCase() };
      });
      rows = [...rows].sort((a, b) => {
        for (const key of keys) {
          const compared = compareValues(resolveColumn(a, key.column), resolveColumn(b, key.column));
          if (compared !== 0) return key.direction === "DESC" ? -compared : compared;
        }
        return 0;
      });
    }
    if (spec.limit !== undefined) {
      const whereParams = (spec.where?.match(/\?/g) ?? []).length;
      const limitIndex = onParams + whereParams;
      const limit = spec.limit === "?" ? (params[limitIndex] as number) : Number(spec.limit);
      const offset =
        spec.offset === undefined
          ? 0
          : spec.offset === "?"
            ? (params[limitIndex + 1] as number)
            : Number(spec.offset);
      rows = rows.slice(offset, offset + limit);
    }
    return rows.map((row) => project(row, spec.selectList));
  }

  function execute(sql: string, params: unknown[]): { rows: Row[]; success: boolean } {
    const query = normalize(sql);
    if (query.startsWith("CREATE TABLE")) return { rows: [], success: true };
    if (query.startsWith("ALTER TABLE")) return { rows: [], success: true }; if (query.startsWith("CREATE INDEX") || query.startsWith("PRAGMA table_info")) return { rows: [], success: true };

    const insert = query.match(/^INSERT (?:OR IGNORE )?INTO (\w+) \(([^)]+)\) VALUES \(([^)]+)\)(?: ON CONFLICT\(([^)]+)\) DO UPDATE SET (.+))?$/);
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
          applySet(existing, insert[5], next, params, index);
          return { rows: [], success: true };
        }
      } else {
        for (const key of UNIQUE_KEYS[insert[1]] ?? []) {
          if (rows.some((row) => key.every((c) => row[c] === next[c]))) {
            if (query.startsWith("INSERT OR IGNORE")) return { rows: [], success: true }; throw new Error(`UNIQUE constraint failed: ${insert[1]}.${key.join(",")}`);
          }
        }
      }
      rows.push(next);
      return { rows: [], success: true };
    }

    if (query.startsWith("SELECT ")) {
      return { rows: executeSelect(parseSelect(query), params), success: true };
    }

    const update = query.match(/^UPDATE (\w+) SET (.+?) WHERE (.+)$/);
    if (update) {
      const assignments = update[2].split(",").map((raw, i) => {
        const assignment = raw.trim().match(/^(\w+)\s*=\s*\?$/);
        if (!assignment) throw new Error(`Affectation non prise en charge : ${raw}`);
        return { column: assignment[1], value: params[i] };
      });
      const whereParams = params.slice(assignments.length);
      for (const row of table(update[1])) {
        if (matchesWhere(row, update[3], whereParams, 0)) {
          for (const assignment of assignments) row[assignment.column] = assignment.value;
        }
      }
      return { rows: [], success: true };
    }

    const remove = query.match(/^DELETE FROM (\w+)(?: WHERE (.+))?$/);
    if (remove) {
      const kept = table(remove[1]).filter((row) => !matchesWhere(row, remove[2], params, 0));
      tables.set(remove[1], kept);
      return { rows: [], success: true };
    }

    throw new Error(`Requête SQL non prise en charge par la fausse D1 : ${query}`);
  }

  return {
    prepare(sql: string): D1Statement {
      let bound: unknown[] = [];
      const statement = {
        bind(...params: unknown[]): D1Statement {
          bound = params;
          return statement as D1Statement;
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
        _execute(): { rows: Row[]; success: boolean } {
          return execute(sql, bound);
        },
      };
      return statement as D1Statement;
    },
    async batch(statements: D1Statement[]): Promise<Array<{ success: boolean }>> {
      const results: Array<{ success: boolean }> = [];
      for (const statement of statements) {
        const executor = (statement as unknown as { _execute?: () => { rows: Row[]; success: boolean } })._execute;
        if (!executor) throw new Error("batch() ne prend en charge que les requêtes préparées par cette fausse D1");
        results.push(executor());
      }
      return results;
    },
  };
}
