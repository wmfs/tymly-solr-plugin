#!/usr/bin/env node
'use strict'

// Checks the search field types on a Solr core behave as intended, using example
// values. Read-only: needs no data and changes nothing.
//
//   node solr/check-analysis.js --url http://localhost:8983/solr [--core tymly]
//
// The tymly_checkSolrAnalysis_1_0 state machine does the same from Tymly (solr/lib/schema-admin.js).

const SolrAdmin = require('../lib/util/solr-admin')
const parseArgs = require('./lib/args')
const { checkAnalysis } = require('./lib/schema-admin')
const { describeStamp } = require('./lib/schema-version')
const { stampOf } = require('./apply-schema')

async function main () {
  const args = parseArgs(process.argv.slice(2), { core: 'tymly' })
  if (!args.url || args.url === true) {
    console.error('Usage: node solr/check-analysis.js --url <solr url, e.g. http://localhost:8983/solr> [--core tymly]')
    process.exit(2)
  }

  const solr = new SolrAdmin(args.url, args.core)
  console.log(`Solr core: ${solr.coreUrl}`)

  const result = await checkAnalysis(solr)
  for (const line of describeStamp(stampOf(result.solrVersion), result.pluginVersion).lines) console.log(line)
  console.log('')

  for (const r of result.results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.fieldType} ${r.side} "${r.value}" (${r.why})`)
    if (r.error) console.log(`      ${r.error}`)
    if (r.missing && r.missing.length) console.log(`      missing ${r.missing.join(', ')}; got ${r.tokens.join(', ')}`)
    if (r.unwanted && r.unwanted.length) console.log(`      should not have ${r.unwanted.join(', ')}; got ${r.tokens.join(', ')}`)
  }

  console.log(`\n${result.message}`)
  process.exit(result.failed ? 1 : 0)
}

main().catch(err => {
  const detail = err.response ? ` (HTTP ${err.response.status}: ${JSON.stringify(err.response.data)})` : ''
  console.error(`Failed: ${err.message}${detail}`)
  process.exit(1)
})
