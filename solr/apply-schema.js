#!/usr/bin/env node
'use strict'

// Applies solr/schema to a Solr core. Safe to re-run: only what's missing or
// different is changed. Shows the plan and changes nothing unless --apply is given.
//
//   node solr/apply-schema.js --url http://localhost:8983/solr [--core tymly] [--apply]
//
// The tymly_applySolrSchema_1_0 state machine does the same from Tymly (solr/lib/schema-admin.js).
//
// Search synonyms aren't set here: they come from blueprints' search-synonyms directories and are
// synced to Solr by the searchSynonyms service when Tymly boots, or by tymly_syncSolrSynonyms_1_0.
//
// After a change to fields, field types or copy fields, run a full reindex (clean=true) so
// every document is re-added and the new fields are filled.
//
// With --apply it also records the schema version in Solr (tymly.schemaHash, tymly.schemaAppliedAt,
// tymly.schemaSource as config user properties), so anyone can see what an environment is running.

const SolrAdmin = require('../lib/util/solr-admin')
const parseArgs = require('./lib/args')
const { loadWantedSchema } = require('./lib/wanted-schema')
const { applySchema } = require('./lib/schema-admin')
const { schemaSource, describeStamp, PROPS } = require('./lib/schema-version')

async function main () {
  const args = parseArgs(process.argv.slice(2), { core: 'tymly' })
  if (!args.url || args.url === true) {
    console.error('Usage: node solr/apply-schema.js --url <solr url, e.g. http://localhost:8983/solr> [--core tymly] [--apply]')
    process.exit(2)
  }

  const solr = new SolrAdmin(args.url, args.core)
  const apply = args.apply === true
  const source = schemaSource(__dirname)

  console.log(`Solr core: ${solr.coreUrl}${apply ? '' : '  (dry run: add --apply to make changes)'}`)

  const result = await applySchema(solr, { apply, source })

  console.log(`Schema files here: version ${result.pluginVersion} (${source})`)
  for (const line of describeStamp(stampOf(result.before), result.pluginVersion).lines) console.log(line)

  console.log(`\nSchema: ${result.changes.length ? `${result.changes.length} change(s)` : 'up to date'}`)
  for (const line of result.changes) console.log(`  - ${line}`)

  if (result.applied) {
    if (result.changes.length) console.log('  schema updated')
    console.log(`\nRecorded schema version ${result.pluginVersion} in Solr`)
  }

  if (result.reindexNeeded) {
    console.log(apply
      ? '\nRun a full reindex (clean=true) so every document is re-added and the new fields are filled.'
      : '\nApplying this will need a full reindex (clean=true) afterwards.')
  } else {
    console.log('\nNothing to change.')
  }
}

// versionInfo back to the user properties describeStamp reads
function stampOf (info) {
  if (!info || !info.version) return {}
  return { [PROPS.hash]: info.version, [PROPS.appliedAt]: info.appliedAt, [PROPS.source]: info.source }
}

if (require.main === module) {
  main().catch(err => {
    const detail = err.response ? ` (HTTP ${err.response.status}: ${JSON.stringify(err.response.data)})` : ''
    console.error(`Failed: ${err.message}${detail}`)
    process.exit(1)
  })
}

module.exports = { loadWantedSchema, stampOf }
