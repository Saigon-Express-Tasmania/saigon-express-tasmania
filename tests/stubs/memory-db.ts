/**
 * A small in-memory stand-in for the Supabase client: tables are arrays of rows, and the query
 * builder knows the calls the automation makes. Anything else throws, so a test can't pass on a
 * filter that was silently ignored.
 */
type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;

class Query implements PromiseLike<{ data: unknown; error: { message: string } | null }> {
  private filters: Filter[] = [];
  private sorts: Array<{ column: string; ascending: boolean }> = [];
  private window: [number, number] | null = null;
  private one: "single" | "maybeSingle" | null = null;
  private write:
    | { kind: "insert" | "update" | "upsert"; rows: Row[]; conflict?: string[]; ignore?: boolean }
    | { kind: "delete" }
    | null = null;

  constructor(private db: MemoryDb, private table: string) {}

  select(_columns?: string) {
    return this;
  }
  insert(rows: Row | Row[]) {
    this.write = { kind: "insert", rows: Array.isArray(rows) ? rows : [rows] };
    return this;
  }
  update(values: Row) {
    this.write = { kind: "update", rows: [values] };
    return this;
  }
  upsert(rows: Row | Row[], options: { onConflict?: string; ignoreDuplicates?: boolean } = {}) {
    this.write = {
      kind: "upsert",
      rows: Array.isArray(rows) ? rows : [rows],
      conflict: (options.onConflict ?? "id").split(","),
      ignore: options.ignoreDuplicates,
    };
    return this;
  }
  delete() {
    this.write = { kind: "delete" };
    return this;
  }
  eq(column: string, value: unknown) {
    this.filters.push((row) => row[column] === value);
    return this;
  }
  in(column: string, values: readonly unknown[]) {
    this.filters.push((row) => values.includes(row[column]));
    return this;
  }
  gt(column: string, value: number | string) {
    this.filters.push((row) => (row[column] as number | string) > value);
    return this;
  }
  gte(column: string, value: number | string) {
    this.filters.push((row) => (row[column] as number | string) >= value);
    return this;
  }
  lt(column: string, value: number | string) {
    this.filters.push((row) => (row[column] as number | string) < value);
    return this;
  }
  /** "a.eq.1,b.in.(x,y)" */
  or(expression: string) {
    const tests = expression.split(/,(?![^(]*\))/).map((part): Filter => {
      const [, column, operator, value] = /^(\w+)\.(eq|in)\.(.+)$/.exec(part) ?? [];
      if (operator === "eq") return (row) => String(row[column]) === value;
      if (operator === "in") return (row) => value.slice(1, -1).split(",").includes(String(row[column]));
      throw new Error(`Unsupported filter: ${part}`);
    });
    this.filters.push((row) => tests.some((test) => test(row)));
    return this;
  }
  order(column: string, { ascending = true } = {}) {
    this.sorts.push({ column, ascending });
    return this;
  }
  range(from: number, to: number) {
    this.window = [from, to];
    return this;
  }
  limit(count: number) {
    this.window = [0, count - 1];
    return this;
  }
  single() {
    this.one = "single";
    return this;
  }
  maybeSingle() {
    this.one = "maybeSingle";
    return this;
  }

  then<A, B>(
    resolve?: ((value: { data: unknown; error: { message: string } | null }) => A | PromiseLike<A>) | null,
    reject?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ) {
    return Promise.resolve()
      .then(() => this.run())
      .then(resolve, reject);
  }

  private run() {
    const failure = this.db.failures.get(`${this.write?.kind ?? "select"} ${this.table}`);
    if (failure) return { data: null, error: { message: failure } };
    const table = this.db.rows(this.table);
    let found = table.filter((row) => this.filters.every((filter) => filter(row)));
    const write = this.write;
    if (write?.kind === "insert") found = write.rows.map((row) => this.db.add(this.table, row));
    else if (write?.kind === "update") for (const row of found) Object.assign(row, structuredClone(write.rows[0]));
    else if (write?.kind === "delete") this.db.tables[this.table] = table.filter((row) => !found.includes(row));
    else if (write?.kind === "upsert") {
      found = write.rows.flatMap((values) => {
        const same = table.find((row) => write.conflict!.every((column) => row[column] === values[column]));
        if (!same) return [this.db.add(this.table, values)];
        if (write.ignore) return [];
        return [Object.assign(same, structuredClone(values))];
      });
    }
    for (const { column, ascending } of [...this.sorts].reverse()) {
      found.sort((a, b) => {
        const [x, y] = [a[column] as string, b[column] as string];
        return (x < y ? -1 : x > y ? 1 : 0) * (ascending ? 1 : -1);
      });
    }
    if (this.window) found = found.slice(this.window[0], this.window[1] + 1);
    // Rows are copies, as they are over the network.
    const data = structuredClone(found);
    if (!this.one) return { data, error: null };
    if (data.length === 1) return { data: data[0], error: null };
    if (!data.length && this.one === "maybeSingle") return { data: null, error: null };
    return { data: null, error: { message: `expected one row of ${this.table}, found ${data.length}` } };
  }
}

export class MemoryDb {
  tables: Record<string, Row[]>;
  /** "insert blog_posts" -> the error that call answers with. */
  failures = new Map<string, string>();
  private lastId = 1000;

  constructor(tables: Record<string, Row[]>, private defaults: Record<string, () => Row> = {}) {
    this.tables = structuredClone(tables);
  }
  from(table: string) {
    return new Query(this, table);
  }
  rows(table: string): Row[] {
    return (this.tables[table] ??= []);
  }
  add(table: string, values: Row): Row {
    const row = { id: ++this.lastId, ...this.defaults[table]?.(), ...structuredClone(values) };
    this.rows(table).push(row);
    return row;
  }
}
