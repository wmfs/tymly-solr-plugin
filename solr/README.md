# Solr schema for the `tymly` core

The parts of the Solr schema that Tymly relies on are kept here, with a script that applies them to a Solr core, so every environment can be set up the same way.

| File | What it is |
|---|---|
| `schema/base-fields.json` | The fields every search doc fills (title, description, roles, ...). Only added to a core that doesn't have them, e.g. a new core. Never changed on an existing core. |
| `schema/search-fields.json` | The search field types (`text_search`, `text_prefix`, `text_shingle`), the `searchText`, `searchPrefix`, `searchShingle` and `uprns` fields, the `text_keys` type and `searchKeys` field, and the copy fields that fill them. |

What the search fields do:

- **`searchText`** (title, description, synopsis), using `text_search`:
  - **Plurals:** `Northlands` matches `Northland` (English minimal stemming only, so names aren't changed).
  - **Joined-up references and words:** `ABC122024` and `REF00123` match `ABC12/2024` and `REF-00123`.
  - **Apostrophes:** `adas` matches `Ada's`.
  - **Accents:** `cafe` matches `Café`.
  - **Synonyms**, at search time, from blueprints (see below).
  - **Split words as phrases:** a word that gets split up, such as `ABC12/2024` or `Upton-on-Sea`, is searched as a phrase (`autoGeneratePhraseQueries`), so it matches those words next to each other rather than any of them.
- **`searchPrefix`** (title, description): partial words of 3 to 10 letters. `brig` matches `Brightwater`, and `ABC` matches `ABC12/2024`.
- **`searchShingle`** (title, description): neighbouring words joined, so `oakhollow` matches `Oak Hollow`.
- **`searchKeys`** (additional terms), using `text_keys`: codes such as UPRNs, reference numbers and postcodes, kept whole (split only at spaces, lower-cased, with punctuation trimmed from each end). A code only matches when it's typed in full, or as "starts with" through a blueprint's prefix pattern (e.g. a partial postcode), so pieces of one code never match another search. Additional terms aren't copied into `searchText`, and nor is the doc id: it's mostly a prefix and a UUID, whose pieces matched unrelated searches. An exact doc id search is still boosted.

`searchPrefix` and `searchShingle` make the index bigger, so partial words are limited to 3 to 10 letters. In one test with the same 6.2 million documents, partial words of 2 to 20 letters from title and description made the index 2.7 times its size without them, against 1.7 times for 3 to 10 letters from titles only.
- **`uprns`**: a record's UPRN plus related UPRNs, for filtering. Filled by search docs, not copy fields.

Searching only uses these fields once the search state resource queries them. Applying the schema on its own changes no search results.

## Applying to a Solr core

**From Tymly (UAT and production):** state machines do everything the scripts do, so no one needs to run a script on a server. Only `tymly_solrAdmin` can run them. Each one logs its result and returns it as the execution's output, to copy to the release ticket.

| State machine | Input | What it does |
|---|---|---|
| `tymly_applySolrSchema_1_0` | `{ "apply": true }` | Lists the changes, like the dry run below. With `apply: true` it makes them and records the schema version. Then run a full reindex |
| `tymly_checkSolrAnalysis_1_0` | | Read-only: runs `check-analysis.js`'s checks |
| `tymly_syncSolrSynonyms_1_0` | | The boot synonym sync, without a restart (see "Search synonyms") |
| `tymly_getSolrStatus_1_0` | | Read-only: schema version and missing search fields, documents and index size, synonym count, last import |
| `tymly_removeSolrSearchFields_1_0` | `{ "confirm": true }` | Rollback only: removes the search copy fields, fields and field types, and clears the schema version. A dry run without `confirm`. Never removes base fields |
| `tymly_fullReindex_1_0` | | Full reindex (unchanged) |

They use the core Tymly uses (`SOLR_CORE`, default `tymly`), and need Tymly to reach Solr's `/schema`, `/config`, `/analysis/field`, `/dataimport` and `/admin/cores` endpoints.

**From a terminal (local, dev, alpha):** `--url` is the Solr base URL, ending in `/solr`. Run from the plugin folder.

```bash
# 1. See what would change (changes nothing)
node solr/apply-schema.js --url http://<solr host>:8983/solr

# 2. Apply. Safe to re-run: only what's missing or different is changed.
node solr/apply-schema.js --url http://<solr host>:8983/solr --apply

# 3. Check the field types behave as intended (read-only, needs no data)
node solr/check-analysis.js --url http://<solr host>:8983/solr
```

Option: `--core <name>` (default `tymly`).

Then, whichever way you applied it:

4. **Run a full reindex** (`clean=true`), e.g. the Solr full reindex state machine. Copy fields only fill the new fields when documents are re-added.
5. **Note the index size and how long the full import took**, from `tymly_getSolrStatus_1_0` or the Solr admin UI (Core Admin, then Dataimport). Partial words and joined words make the index bigger, so compare with before.

On a live system, do steps 2 to 4 at a quiet time. Search keeps working throughout, and the new fields are empty until the reindex finishes.

### Keeping a record

The schema is only ever changed from the files in `solr/schema`, so their git history is the record of every change. Don't change fields, field types or copy fields by hand in the Solr admin UI: the next dry run would show the difference and `--apply` would undo it.

**Which version each environment has:** applying (`tymly_applySolrSchema_1_0` or `--apply`) saves the version of the schema files in Solr, as config user properties:
- `tymly.schemaHash`: a short fingerprint of `solr/schema`;
- `tymly.schemaAppliedAt`: when it was applied;
- `tymly.schemaSource`: where it came from: the git commit for the scripts, or the plugin version and user for the state machine.

`tymly_getSolrStatus_1_0` and both scripts show it, and say whether it matches the plugin's schema files. To read it directly: `GET <solr>/<core>/config/overlay`, under `userProps`.

**Tymly checks it on boot too.** The `searchSynonyms` service logs a warning if Solr is missing the search fields (the schema was never applied: text searches then only match titles, and searches for codes in additional terms, such as UPRNs and postcodes, find nothing), or if Solr's recorded version isn't the one in this plugin. Check the boot log after each release.

**For each release that changes the schema**, save on the release ticket:
1. the dry run output before applying (`tymly_applySolrSchema_1_0` without `apply`, or the script without `--apply`), which shows what will change and any drift since last time;
2. the apply output;
3. the analysis check output (`tymly_checkSolrAnalysis_1_0` or `check-analysis.js`): every check passes and the version matches;
4. the full reindex's document count, index size and time, from `tymly_getSolrStatus_1_0`.


**Undoing it:** the change only adds things, so it can simply be left in place. To remove it, run `tymly_removeSolrSearchFields_1_0` with `confirm: true`, which deletes the copy fields, then the fields, then the field types through the Schema API, then run a full reindex.

## Search synonyms

Synonyms come from blueprints, so each one lives with the process it belongs to. A blueprint can have a `search-synonyms` directory of JSON files, each holding groups of words or phrases that mean the same thing when searching:

```json
{
  "description": "Address abbreviations",
  "synonyms": [
    ["rd", "road"],
    ["st", "street"]
  ]
}
```

On boot, the `searchSynonyms` service puts the synonyms of every loaded blueprint into Solr's managed synonym list (`tymly_search`), removes any that no loaded blueprint has, and reloads the core if anything changed. No reindex is needed, as synonyms are only used when searching `searchText`. It runs in the background and never stops Tymly booting: if Solr can't be reached, or the schema hasn't been applied yet, it logs a warning. After applying the schema to a new core, run `tymly_syncSolrSynonyms_1_0` (or restart Tymly) to fill the list.

Each term is mapped to its whole group, itself included (`street` -> `[st, street]`). Solr replaces a searched word with what it maps to, so without itself in the list a search for `street` would only look for `st`. A term that loses a synonym is deleted and set again, because setting a term only adds to its list.

The current list is at `<solr url>/tymly/schema/analysis/synonyms/tymly_search`.

## Local Solr for development

Any Solr 7.x core with these fields works for trying schema and search changes. To index documents into a local core without setting up the DataImportHandler, export `tymly.solr_data` from your database as JSON lines and load it:

```bash
psql "$PG_CONNECTION_STRING" -At -c 'select row_to_json(s) from tymly.solr_data s' > /tmp/solr_data.jsonl
node solr/index-jsonl.js --url http://localhost:8983/solr --file /tmp/solr_data.jsonl --clean
rm /tmp/solr_data.jsonl
```

Point Tymly at it with `SOLR_HOST`, `SOLR_PORT` and `SOLR_PATH` (e.g. `localhost`, `8983`, `/solr`). The full and delta reindex state machines need the DataImportHandler set up on the core.
