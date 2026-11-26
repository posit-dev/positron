# Positron data connection commands

Reading the data connections the user has configured, fetching the code that
opens one, walking the schema -- the tables and columns -- of a connection,
reading one object's details, and tracing an object's lineage. A connection is connected automatically when it is
not live yet. See
[SKILL.md]({{skill_dir}}/SKILL.md) for how to call these commands.

The **Arguments** and **Returns** entries below are generated from the running
build's command metadata, so they always match this Positron. The surrounding
guidance is hand-written.

## Two different panes, and only one of them is this

Positron has two panes with similar names, and they work in opposite directions:

- **Data Connections** (what these commands read) -- connections the user
  *configured in Positron itself*. They live in Positron's own configuration,
  exist whether or not any interpreter is running, and are the subject of this
  file.
- **Connections** (not covered here) -- connections *a running session opened*,
  which appear because the user's R or Python code created them. Nothing in this
  file reads or affects that pane.

If the user's connection came from code they ran, it is in the second pane and
these commands will not show it. Say so plainly rather than reporting that they
have no connections.

## Do not look for these connections by running code

A configured Data Connections profile is **invisible to code running in the
session**. It is Positron configuration, not session state, so no amount of
`executeCode` will find it: not listing DBI or `odbc` connections, not
inspecting session variables, not reading environment variables or a
`.Renviron`. Running code to answer "what connections do I have?" produces a
confident wrong answer, because an empty result there says nothing about what
the user has configured.

`positronDataConnections.getConnections` is the only way to see them. Call it
first, before any code. `executeCode` has exactly two jobs in this area, both
of them *after* a command has told you what exists: running the connection
snippet `positronDataConnections.getConnectionCode` hands you, and running the
final query.

## How these commands report trouble

All four commands are always callable: none has a precondition, so none ever
fails the *call* the way [SKILL.md]({{skill_dir}}/SKILL.md) describes -- you will
not see its command-level `disabled` (command gated off) or `not-found` (command
absent from this build) outcomes for these four. **They report trouble inside
the payload instead** -- an empty array, or an object with `connected: false` or
`available: false` and a `reason`. So a successful call tells you nothing on its
own; read the payload before concluding anything, and never read an empty result
as "the user has no data connections."

Two of those payload `reason` values reuse the names `disabled` and `not-found`,
and they mean something different from the command-level outcomes: in a payload,
`disabled` is the `dataConnections.enabled` setting being off, and `not-found` is
a `profileId` no saved profile has. Read them as described under each command
below -- a payload `not-found` calls for re-reading the catalog, not for
concluding the command is missing from this build.

This matters because the whole feature is behind the `dataConnections.enabled`
setting, which the user or an administrator can turn off. When it is off, all
four commands still exist and still succeed, but they report nothing.

{{setting:dataConnections.enabled}}

## Reading the user's configured connections

### `positronDataConnections.getConnections`

Lists every connection profile the user has saved, whether or not it is
currently connected. This is the cold-start entry point: it needs no live
connection, so reach for it first whenever the user refers to "my database",
"my warehouse", or a connection by name.

This is a catalog, not the full detail: each entry is a `profileId`, a
`connected` flag, and one `summary` line holding everything else, in the form

```
name=Sales DW | driver=snowflake | mechanism=odbc | languages=r, python | parameters=account=ab1234, user=analyst, password=****
```

Read the connection's name from `name=` when the user refers to it by name, and
`languages=` to see which languages this connection can be opened from -- those
are the ids `positronDataConnections.getConnectionCode` will accept. The
driver's own parameters are all inside the single `parameters=` field, so a
driver whose parameter happens to be named `driver` can't be mistaken for the
`driver=` field itself; split that field at its first `=` only. A value
containing a `|`, `,` or `=` is quoted as a JSON string, so
`dsn="Driver={ODBC},Server=db"` is one parameter, not two.

**No connection code comes back from this command.** Generating it costs a round
trip to each driver for each language, and answering "which connections do I
have?" needs none of it. Once you know which profile the user means, ask
`positronDataConnections.getConnectionCode` for that one.

**`languages=` may be missing** from a profile's summary. That means the driver's
extension isn't installed or hasn't activated yet, so no code can be generated
for it. Report that; don't retry, and don't fall back to writing connection code
yourself. A `languages=` that is present but empty is a different condition: the
driver is installed and activated but generates no connection code, which is
what `positronDataConnections.getConnectionCode` reports as `no-code`.

**The parameters are redacted, by design.** Every value is put through the
driver's redaction first, so a secret parameter appears in `parameters=` only in
redacted display form (e.g. `password=****`), or not at all -- and so does a
credential the driver finds embedded in an ordinary value, such as the `PWD=` in
an ODBC connection string. Never invent, guess, or prompt for a credential to
fill one in.

{{command:positronDataConnections.getConnections}}

## Reading the code that opens a connection

### `positronDataConnections.getConnectionCode`

Returns the user's own connection code for **one** profile, under
`languages[<languageId>].code`, along with the `variableName` that code binds the
connection to (e.g. `conn`, `con`, `engine`, `board`). To actually run it, pass
it to `executeCode` as written -- there is no command for opening a connection,
and you should not imply otherwise. Treat the snippet as the driver's answer to
"how do I open this connection", not as a starting point to edit.

**Name the `languageId`** whenever you know which session the user is working
in. Left out, every language the driver supports is generated -- usually two, so
the payload is roughly twice the size and the extra half is code you will not
run.

**The code omits the connection's stored secrets, by design.** Every value the
connection stores as a secret is left out, so for a driver that needs a password,
running the snippet verbatim will fail. Do not invent, guess, or prompt for
credentials to patch it up: point the user at the Data Connections pane's Connect
action, which supplies the secret itself, and then work against the resulting
live connection. Nothing in the code is masked either -- unlike the catalog's
`summary`, what you get is what the driver generated -- so treat the snippet as
sensitive and don't paste it anywhere the user hasn't asked you to.

**What each `reason` means when `available: false`:**

- **`disabled`** -- the `dataConnections.enabled` setting is off. Tell the user
  to enable it and reload the window.
- **`not-found`** -- no saved profile has that `profileId`. Re-read the catalog
  rather than guessing at another id.
- **`no-driver`** -- the profile's driver extension isn't installed, or hasn't
  activated yet. The same condition the catalog reports by leaving `languages=`
  out. Report it; don't write the connection code yourself.
- **`no-code`** -- the driver produced nothing. Usually the `languageId` asked
  for isn't one it supports: `supportedLanguageIds` says what is, so retry with
  one of those. If you asked for a supported language and still got this,
  generation failed for the profile's current parameters -- report that.

{{command:positronDataConnections.getConnectionCode}}

## Reading a connection's schema

### `positronDataConnections.getSchema`

Walks a connection and returns a bounded, one-line-per-object listing of its
schema -- databases, schemas, tables, and columns with their data types. Use
it before writing a query, so table and column names come from the real schema
rather than from a guess.

**The connection does not have to be live.** When the target profile isn't
connected yet, the command connects it automatically -- Positron opens the
connection itself, using the profile's stored secrets, the same way the Data
Connections pane does. That connect is a real side effect: the connection
comes up live in the pane and stays open. It is Positron's own connection,
though, not one the R or Python session can see; running a query still takes
the session-side connection described under
`positronDataConnections.getConnectionCode`.

**Reading a line.** Each entry in `lines` is
`<path> [<kind>][ <dataType>][ PK][ (<column>:<type>, ...)][ +<n> more]`: the
dot-joined path from the root, the object's kind, and -- for a table or view --
its columns folded onto the same line. So

```
sales.public [schema]
sales.public.orders [table] (order_id:integer PK, customer_id:integer, total:numeric)
sales.public.events [table] (id:bigint PK) +37 more
```

means the `orders` table has three columns, `order_id` is its primary key, and
37 of `events`' columns were left out by a cap. The path is already the
qualified name a query wants. A name containing a `.`, `,`, `:`, bracket or
space is quoted as a JSON string, so `"sales.2024" [table]` is one table whose
name contains a dot, and `"Order Details" [table]` one whose name contains a
space.

This shape is deliberately compact: a nested JSON tree of the same schema costs
roughly twice the characters, and the tool that hands you this result truncates
long payloads, so the difference is schema you either see or lose.

**When to pass `profileId`:** omit it when the target is unambiguous -- exactly
one connection is live, or nothing is live and exactly one profile is saved
(which the command then connects). Pass it when you have a specific connection
in mind -- take the `profileId` from
`positronDataConnections.getConnections`, or from `candidateProfileIds` after
an `ambiguous` result. The command never picks between several candidates on
your behalf, and it never auto-connects a profile it would have to pick.

**The caps and `truncated`:** `maxDepth`, `maxNodesPerLevel`, and
`maxTotalNodes` all default to a modest bound. Omit them and react to the
result rather than pre-tuning: `truncated: true` at the top level means some
cap left objects out somewhere, and a `+<n> more` on an individual line says how
many of *that* object's children were dropped. Root-level objects have no parent
line, so a cap that cuts them adds a bare `+<n> more` as the final line
instead. If what you need was cut,
raise the one cap that explains it -- a deep tree wants `maxDepth`, a wide
table list wants `maxNodesPerLevel` -- or narrow the walk with `objectName`.
Raising all three at once turns a cheap call into an expensive one.

**Narrowing with `objectName`.** A large connection -- a Databricks workspace
with many catalogs, say -- spends the caps on objects you don't need before it
reaches the one you do. Pass `objectName` with the path of a catalog, database
or schema (copied from an earlier line, e.g. `main.sales`) to summarize only
what is below it; the caps then apply from there down, and every line still
carries its full path. Read a large connection one level at a time: first with
`maxDepth: 2` to find the schema, then with `objectName` set to it.

**Objects the database would not list.** A line ending in
`!unreadable "<reason>"` is an object whose contents the database refused to
list -- a foreign catalog whose source is unreachable, or one the user lacks
access to. The rest of the result is complete; skip that object unless the
user asked about it, and if they did, report the reason.

Note that a line gives an object's name, kind, and data type, but not its
comment, definition or properties. For those, call
`positronDataConnections.getDetails` with the line's path.

**What each `reason` means when `connected: false`:**

- **`disabled`** -- the `dataConnections.enabled` setting is off. Tell the user
  to enable it and reload the window. Nothing else will work until then.
- **`not-found`** -- no saved profile has the `profileId` you passed. Re-read
  the catalog rather than guessing at another id.
- **`no-driver`** -- the profile's driver extension isn't installed, or hasn't
  activated yet, so it can't be connected. The same condition the catalog
  reports by leaving `languages=` out. Report it; don't retry.
- **`connect-failed`** -- the profile wasn't live and the automatic connection
  attempt failed: wrong or missing stored parameters, an unreachable server,
  and so on. Don't retry blindly; send the user to the Data Connections pane
  to check the profile and connect it there.
- **`no-connections`** -- the feature is on, but nothing is live and no profile
  is saved, so there is nothing to summarize or connect. The user needs to add
  a connection from the Data Connections pane first.
- **`ambiguous`** -- there are several candidates (the live connections, or
  every saved profile when none is live) and you named none. Retry with one of
  the `candidateProfileIds`, asking the user which they meant if it isn't clear
  from context.
- **`invalid-arguments`** -- `objectName` isn't a path in the form a line
  starts with. Fix the call.
- **`object-not-found`** -- nothing has that path. `resolvedPath` is the part
  that did resolve, and `candidateNames` the names that exist where the next
  one was looked for, closest first. Retry with the one the user meant -- ask
  if it isn't clear -- rather than guessing another name.

{{command:positronDataConnections.getSchema}}

## Reading one object's details

### `positronDataConnections.getDetails`

Returns what the Data Connections details view shows for a single object, as
Markdown lines: its comment, owner and properties, a view's SQL definition, a
table's columns with their comments, and -- for a semantic layer object -- each
dimension's and measure's expression, synonyms and format, plus how to query
it. Use it when the user asks what a table or column *means*, and **always
before querying a semantic layer object.**

**Semantic layer objects need it.** A `[semantic-view]` line in `getSchema` is a
Snowflake semantic view or a Databricks Unity Catalog metric view. Its
`[dimension]`, `[time-dimension]` and `[metric]` children are not ordinary
columns: `SELECT *` from a metric view fails, and a measure has to be wrapped in
`MEASURE()` and grouped (`GROUP BY ALL`). Call `getDetails` on the view, read its
query section, and start from the example query it gives rather than writing the
SQL from the member names alone. A member's own details (call `getDetails` on
its path, e.g. `main.sales.orders_metrics."Total Revenue"`) give its expression
and a query that breaks the view down by it. Prefer a measure's `display_name`
and `synonyms` when matching the user's words to a measure.

**Naming the object.** Pass `objectName` exactly as a `getSchema` line starts
with it, keeping case and JSON-quoted parts. Container rows such as "Tables" or
"Measures" are not part of the path. `profileId` works as for `getSchema`.

**What each `reason` means when `available: false`:** the connection reasons
(`disabled`, `not-found`, `no-driver`, `connect-failed`, `no-connections`,
`ambiguous`) mean what they mean for `getSchema`. In addition:

- **`invalid-arguments`** -- `objectName` is missing or isn't a path (a whole
  `getSchema` line pasted in, say), or `maxLines` isn't a number. Fix the call.
- **`object-not-found`** -- nothing has that path. `resolvedPath` is the part
  that did resolve, and `candidateNames` the names that exist where the next
  one was looked for, closest first. Retry with one of them rather than
  guessing.
- **`no-details`** -- the object exists, but its driver offers no details for
  it. Fall back to its `getSchema` line.
- **`query-failed`** -- the connection failed while reading the details. Retry
  once; then send the user to the Data Connections pane.

{{command:positronDataConnections.getDetails}}

## Tracing lineage

### `positronDataConnections.getLineage`

Reads an object's lineage from the data source: the objects its data comes
from, or the objects built from it. Use it for "where does this table's data
come from?" (`direction: 'upstream'`) and "what breaks if I change this
column?" (`direction: 'downstream'`, `domain: 'column'`). Answer from the
lineage, not from table names that merely look related.

**Only some data sources track lineage.** Today that is Snowflake, and only
on Enterprise Edition or higher. Any other connection reports
`unsupported-driver`; say lineage isn't available for that kind of connection
rather than guessing at it from the schema.

**Naming the object.** Pass the fully qualified name: `database.schema.table`
for a table or view, `database.schema.table.column` (with `domain: 'column'`)
for a column. Copy it from the start of a `positronDataConnections.getSchema`
line (or a `getLineage` line) exactly, rather than typing it from the user's
description: each part is matched exactly, case and all, so
`SALES.PUBLIC.orders` is a table called lowercase `orders` and not `ORDERS`.
Keep a JSON-quoted part as it is -- `SALES.PUBLIC."Order Details"` is one table
whose name contains a space. Like getSchema, the command connects the target profile
automatically when it isn't live, and takes `profileId` on the same terms.

**Reading a line.** Each entry in `lines` is
`<distance> <source> -> <target>`. Data always flows left to right, whichever
direction you asked for, and distance 1 is a direct relationship. So, upstream
of `SALES.PUBLIC.ORDERS_DAILY`,

```
1 SALES.PUBLIC.ORDERS -> SALES.PUBLIC.ORDERS_DAILY
2 SALES.RAW.ORDERS_LOAD [stage] -> SALES.PUBLIC.ORDERS
```

means `ORDERS_DAILY` is built from `ORDERS`, which is loaded from a stage. An
end that isn't a table or column carries its kind in brackets. On a column
edge, the bracket names the kind of object that holds the column:
`SALES.PUBLIC.ORDERS_V.TOTAL [view]` is the `TOTAL` column of the view
`ORDERS_V`. `<masked>` is an
object the user's role isn't allowed to see: say that something upstream is
hidden from them, and don't guess what it is. An empty `lines` means there is
no lineage in that direction -- for an upstream request, that the object is a
source rather than derived from anything Snowflake has recorded.

**Depth and `truncated`.** `depth` defaults to 2 hops and goes up to 5.
Start with the default, and go deeper only when the question needs the full
chain (the original source of a value, everything affected by a change).
`truncated: true` means `maxEdges` cut the farthest edges off; narrow the
question (a column rather than its table, a smaller depth) before raising it.

**What each `reason` means when `available: false`:**

- **`disabled`**, **`not-found`**, **`no-driver`**, **`connect-failed`**,
  **`no-connections`**, **`ambiguous`** -- the same as for
  `positronDataConnections.getSchema`, and handled the same way.
- **`invalid-arguments`** -- an argument is malformed: `objectName` is missing
  or isn't a dot-joined name (an empty part, an unterminated quote), `direction`
  or `domain` isn't one of the allowed values, `depth` or `maxEdges` isn't a
  number, or `profileId` isn't a string. Fix the call; don't retry as-is.
- **`unsupported-driver`** -- the connection's data source doesn't provide
  lineage. Report it.
- **`lineage-unavailable`** -- the data source declined: the object doesn't
  exist or the role can't access it, it doesn't support lineage (Snowflake has
  none for shared databases, the `SNOWFLAKE` database, or `INFORMATION_SCHEMA`),
  or the account isn't Enterprise Edition. `message` is the data source's own
  explanation; relay it. If the name might be wrong, check it against
  `positronDataConnections.getSchema` before telling the user lineage is
  unavailable.
- **`query-failed`** -- the connection failed while reading the lineage. Retry
  once; if it fails again, send the user to the Data Connections pane to check
  the connection.

{{command:positronDataConnections.getLineage}}

## Worked flow -- an empty `getConnections` is ambiguous

An empty array from `positronDataConnections.getConnections` has two very
different causes: the user has no connection configured, *or*
`dataConnections.enabled` is off so the payload is suppressed. One
`positronDataConnections.getSchema` call separates them:

1. Call `positronDataConnections.getConnections`. If the array is non-empty,
   this flow doesn't apply.
2. Call `positronDataConnections.getSchema` with no arguments.
3. `reason: 'disabled'` means the feature is off -- tell the user to turn on
   `dataConnections.enabled` and reload the window.
4. `reason: 'no-connections'` means the feature is on and the user simply
   hasn't set up a connection yet.
5. Anything else -- a schema, or `ambiguous` -- means a connection appeared
   between the two calls. Drivers report the connections they find on the
   machine asynchronously as their extensions activate, so an empty catalog
   early in a session can fill in a moment later. Re-read
   `positronDataConnections.getConnections` and carry on from there; do not tell
   the user they have no connections.

Both answers this probe exists for are decided before `getSchema` touches a
database. Step 5 is the case where it doesn't stop there: with exactly one
connection in the catalog, `getSchema` opens it, which is a real connection to a
real data source. That is the intended behavior of an unnamed call, not a
failure -- but it is why this probe is worth running only when the catalog came
back empty.

Do not assert either cause without step 2. Guessing wrong sends the user
looking for a connection they never made, or hunting a setting that was already
on.

## Worked flow -- from cold start to a query

1. Call `positronDataConnections.getConnections`. Pick the profile the user
   means, by the `name=` field of its `summary`.
2. Call `positronDataConnections.getSchema` with that `profileId` and read the
   tables and columns you need from `lines`. The profile does not have to be
   connected first: the command connects it automatically, using its stored
   secrets. A `connect-failed` here means those stored parameters don't work --
   send the user to the Data Connections pane to check the profile, rather
   than retrying.
3. The query itself runs in the R or Python session, and the session needs its
   own connection object -- the connection `getSchema` opened belongs to
   Positron, not to the session. If the `summary`'s `parameters=` shows a
   redacted secret (e.g. `password=****`), no generated code will run as-is --
   send the user to the Data Connections pane's Connect action, which supplies
   the secret itself, and skip to step 5 once they have connected.
4. If there is no secret, call `positronDataConnections.getConnectionCode` with
   that `profileId` and the `languageId` of the session the user is working in,
   and run `languages[<languageId>].code` with `executeCode` **verbatim** -- do
   not rewrite it or refill its arguments from the summary yourself. The driver
   generated that snippet from the profile, so it already carries the right
   call, arguments, and defaults; a hand-written equivalent silently drops
   whatever the driver knew that you don't. Keep the `variableName` it reports.
5. If the table you are querying is a `[semantic-view]`, call
   `positronDataConnections.getDetails` on it first and follow the query syntax
   and example it gives.
6. Write the query against the real names from step 2 and run it with
   `executeCode`, referring to the connection by the `variableName` from step 4.
   If you skipped step 4 -- the user connected from the pane -- you have no
   `variableName`: nothing in the `getConnections` payload carries one. Call
   `positronDataConnections.getConnectionCode` for that `profileId` to see the
   name the driver's own snippet binds, which is the name the pane's Connect
   action uses too, and confirm it exists in the session before querying
   through it. Never guess `conn`.
