/**
 * Text scanner for the coordinate-system contract (.kiro/specs/geospatial-programme, R1, and
 * .kiro/specs/poi-source-integration, R4). It reads SQL text, so it needs no database.
 * `tests/unit/crs-contract.test.ts` and `tests/unit/poi-sql-lint.test.ts` apply it.
 */

/**
 * Argument lists (top-level, parenthesis-balanced) of every call to `fn` in `sql`. A comma or parenthesis inside a
 * quoted identifier (`"a,b"`) or a string literal (`'a)b'`) is text, not structure; a doubled quote is an escape.
 */
export function callsOf(sql: string, fn: string): string[][] {
  const calls: string[][] = [];
  const opening = new RegExp(`\\b${fn}\\s*\\(`, "gi");
  for (let match = opening.exec(sql); match; match = opening.exec(sql)) {
    const args: string[] = [];
    let depth = 1;
    let start = match.index + match[0].length;
    for (let i = start; i < sql.length && depth > 0; i++) {
      const c = sql[i];
      if (c === '"' || c === "'") {
        for (i++; i < sql.length; i++) {
          if (sql[i] !== c) continue;
          if (sql[i + 1] !== c) break;
          i++;
        }
      } else if (c === "(") depth++;
      else if (c === ")") {
        depth--;
        if (depth === 0) args.push(sql.slice(start, i).trim());
      } else if (c === "," && depth === 1) {
        args.push(sql.slice(start, i).trim());
        start = i + 1;
      }
    }
    calls.push(args);
  }
  return calls;
}

const LONGITUDE = /(^|[^a-z])(lng|lon|longitude)([^a-z]|$)|^\$2\b/i;
const LATITUDE = /(^|[^a-z])(lat|latitude)([^a-z]|$)|^\$1\b/i;
/** The only spatial reference systems the contract allows a conversion to. */
const ALLOWED_TRANSFORM_TARGETS = new Set(["3414", "4326"]);

const IDENTIFIER = "[a-z_][a-z0-9_]*";

/** Column names declared with a geography type, as in `location geography(Point,4326)`. */
export function geographyColumns(ddl: string): Set<string> {
  const declaration = new RegExp(`\\b(${IDENTIFIER})\\s+geography\\s*\\(`, "gi");
  return new Set([...ddl.matchAll(declaration)].map((match) => match[1].toLowerCase()));
}

/** Names a statement gives to an expression it casts to geography, as in `...::geography AS point`. */
function geographyAliases(sql: string): Set<string> {
  const alias = new RegExp(`::\\s*geography\\s+AS\\s+(${IDENTIFIER})\\b`, "gi");
  return new Set([...sql.matchAll(alias)].map((match) => match[1].toLowerCase()));
}

/**
 * True only when the operand is provably geography: its last cast is `::geography`, or it is a bare (optionally
 * qualified) name that a declaration types as geography. A name that merely contains "location", or a geography
 * column cast to geometry, is not.
 */
function isGeographyOperand(operand: string, geographyNames: ReadonlySet<string>): boolean {
  if (/::\s*geography$/i.test(operand)) return true;
  const bare = new RegExp(`^(?:${IDENTIFIER}\\.)?(${IDENTIFIER})$`, "i").exec(operand);
  return bare !== null && geographyNames.has(bare[1].toLowerCase());
}

/** Column names declared as SVY21 geometry, as in `loc_svy21 geometry(Point,3414)`. */
export function svy21Columns(ddl: string): Set<string> {
  const declaration = new RegExp(
    `\\b(${IDENTIFIER})\\s+geometry\\s*\\(\\s*[a-z]+\\s*,\\s*3414\\s*\\)`,
    "gi",
  );
  return new Set([...ddl.matchAll(declaration)].map((match) => match[1].toLowerCase()));
}

/**
 * True only when the operand is provably SVY21 (EPSG:3414) geometry: a bare (optionally qualified) column that a
 * migration types `geometry(..., 3414)`, a whole `ST_Transform(..., 3414)` call, or a value passed through the
 * `poi_assert_svy21` guard.
 */
function isSvy21Operand(operand: string, svy21Names: ReadonlySet<string>): boolean {
  if (/^(?:public\.)?poi_assert_svy21\s*\(/i.test(operand)) return true;
  const transform = /^ST_Transform\s*\(/i.test(operand)
    ? callsOf(operand, "ST_Transform")[0]
    : undefined;
  if (transform && transform.length === 2 && transform[1] === "3414" && operand.endsWith(")"))
    return true;
  const bare = new RegExp(`^(?:${IDENTIFIER}\\.)?(${IDENTIFIER})$`, "i").exec(operand);
  return bare !== null && svy21Names.has(bare[1].toLowerCase());
}

/**
 * Functions whose numeric argument or result is in the units of the geometry's SRID, with the number of geometry
 * operands each reads. None has a geodesic form the contract accepts: `ST_Buffer` on geography picks a planar
 * projection of its own, and the standing rule is that a buffer is made in SVY21.
 */
const PLANAR_ONLY_FUNCTIONS: Record<string, 1 | 2> = {
  ST_ClusterDBSCAN: 1,
  ST_ClusterWithin: 1,
  ST_Buffer: 1,
  ST_DFullyWithin: 2,
  ST_3DDWithin: 2,
  ST_3DDFullyWithin: 2,
  ST_3DDistance: 2,
  ST_MaxDistance: 2,
  ST_3DMaxDistance: 2,
  ST_HausdorffDistance: 2,
  ST_FrechetDistance: 2,
};
/**
 * Topological predicates. R4.2: containment is decided on SVY21, so both operands must be SVY21 geometry; the
 * geography forms PostGIS has for some of them are not accepted.
 */
const PREDICATES = [
  "ST_Contains",
  "ST_ContainsProperly",
  "ST_Within",
  "ST_Covers",
  "ST_CoveredBy",
  "ST_Intersects",
  "ST_Touches",
  "ST_Crosses",
  "ST_Overlaps",
  "ST_Disjoint",
];
/** Measures that are metres on geography and SRID units on geometry. */
const MEASURES = ["ST_Area", "ST_Length", "ST_Perimeter"];

/**
 * The expression a statement names `AS <alias>`, for each alias that is also the name of an SVY21 column. The text
 * runs back from `AS` to the comma or SELECT that opens the select-list item.
 */
function aliasedAsSvy21(sql: string, svy21Names: ReadonlySet<string>): [string, string][] {
  const found: [string, string][] = [];
  const alias = new RegExp(`\\bAS\\s+(${IDENTIFIER})\\b`, "gi");
  for (const match of sql.matchAll(alias)) {
    if (!svy21Names.has(match[1].toLowerCase())) continue;
    let depth = 0;
    let start = match.index;
    while (start > 0) {
      const c = sql[start - 1];
      if (c === ")") depth++;
      else if (c === "(") {
        if (depth === 0) break;
        depth--;
      } else if (depth === 0 && (c === "," || /\bSELECT\s*$/i.test(sql.slice(0, start)))) break;
      start--;
    }
    found.push([match[1], sql.slice(start, match.index).trim()]);
  }
  return found;
}

/**
 * Every way the text of a SQL statement can break the contract. Empty means it does not. `declaredGeography` holds
 * the column names the schema declares as geography; names the statement itself casts to geography are added.
 */
export function crsViolations(
  sql: string,
  declaredGeography: ReadonlySet<string> = new Set(),
  declaredSvy21: ReadonlySet<string> = new Set(),
): string[] {
  const found: string[] = [];
  const geographyNames = new Set([...declaredGeography, ...geographyAliases(sql)]);
  for (const args of callsOf(sql, "ST_SetSRID")) {
    if (args.length !== 2 || !/^ST_MakePoint\s*\(/i.test(args[0]) || args[1] !== "4326")
      found.push(
        `ST_SetSRID is a label: only ST_SetSRID(ST_MakePoint(lng, lat), 4326) is allowed, found ST_SetSRID(${args.join(", ")})`,
      );
  }
  for (const args of callsOf(sql, "ST_MakePoint")) {
    if (args.length !== 2 || !LONGITUDE.test(args[0]) || !LATITUDE.test(args[1]))
      found.push(
        `ST_MakePoint takes (longitude, latitude), found ST_MakePoint(${args.join(", ")})`,
      );
  }
  for (const args of callsOf(sql, "ST_Transform")) {
    if (args.length !== 2 || !ALLOWED_TRANSFORM_TARGETS.has(args[1]))
      found.push(
        `ST_Transform may target only EPSG:3414 or 4326, found ST_Transform(${args.join(", ")})`,
      );
  }
  // A distance is metres in two ways only: geodesic on two geography operands, or planar on two SVY21 operands.
  for (const fn of ["ST_DWithin", "ST_Distance"]) {
    for (const args of callsOf(sql, fn)) {
      const operands = args.slice(0, 2);
      const all = (test: (operand: string) => boolean) =>
        operands.length === 2 && operands.every(test);
      if (
        !all((operand) => isGeographyOperand(operand, geographyNames)) &&
        !all((operand) => isSvy21Operand(operand, declaredSvy21))
      )
        found.push(
          `${fn} must compare geography (metres) or two SVY21 geometries, found ${fn}(${args.join(", ")})`,
        );
    }
  }
  // A column name proves SVY21 only while nothing else carries it: a CTE that names a 4326 expression `loc_svy21`
  // would pass every check below, so such an alias must itself be SVY21.
  for (const [name, expression] of aliasedAsSvy21(sql, declaredSvy21)) {
    if (!isSvy21Operand(expression, declaredSvy21))
      found.push(
        `an alias may reuse the SVY21 column name ${name} only for SVY21 geometry, found ${expression} AS ${name}`,
      );
  }
  for (const [fn, operandCount] of Object.entries(PLANAR_ONLY_FUNCTIONS)) {
    for (const args of callsOf(sql, fn)) {
      const geometries = args.slice(0, operandCount);
      if (
        geometries.length < operandCount ||
        !geometries.every((operand) => isSvy21Operand(operand, declaredSvy21))
      )
        found.push(`${fn} is planar and must read SVY21 geometry, found ${fn}(${args.join(", ")})`);
    }
  }
  for (const fn of PREDICATES) {
    for (const args of callsOf(sql, fn)) {
      const operands = args.slice(0, 2);
      const all = (test: (operand: string) => boolean) =>
        operands.length === 2 && operands.every(test);
      if (!all((operand) => isSvy21Operand(operand, declaredSvy21)))
        found.push(`${fn} must compare two SVY21 geometries, found ${fn}(${args.join(", ")})`);
    }
  }
  for (const fn of MEASURES) {
    for (const args of callsOf(sql, fn)) {
      if (
        args.length === 0 ||
        !(isGeographyOperand(args[0], geographyNames) || isSvy21Operand(args[0], declaredSvy21))
      )
        found.push(
          `${fn} must measure geography or SVY21 geometry, found ${fn}(${args.join(", ")})`,
        );
    }
  }
  return found;
}
