'use strict'

// What the Solr admin state machines and the solr/ scripts do, given a SolrAdmin (lib/util/solr-admin.js):
//   planSchema / applySchema - bring the core's schema in line with solr/schema, and record its version
//   checkAnalysis            - check the search field types behave as intended (read-only)
//   solrStatus               - schema version, index size, synonyms and the last import (read-only)
//   removeSearchFields       - rollback: remove what applySchema added, leaving the base fields

const { loadWantedSchema } = require('./wanted-schema')
const { planSchemaChanges } = require('./plan-schema-changes')
const { PROPS, schemaHash, stampProps } = require('./schema-version')
const { finalTokens } = require('./analysis-tokens')
const analysisCases = require('./analysis-cases')

// The managed synonym list the text_search field type uses (see the searchSynonyms service)
const SYNONYMS_RESOURCE = 'tymly_search'

// What Solr has recorded about its schema, compared with this plugin's version
function versionInfo (userProps, localVersion) {
  const props = userProps || {}
  const version = props[PROPS.hash] || null
  return {
    version,
    appliedAt: props[PROPS.appliedAt] || null,
    source: props[PROPS.source] || null,
    matches: version !== null && version === localVersion
  }
}

async function planSchema (solrAdmin, wanted = loadWantedSchema()) {
  const localVersion = schemaHash(wanted)
  const [current, userProps] = await Promise.all([solrAdmin.getSchema(), solrAdmin.getUserProps()])
  return {
    localVersion,
    solrVersion: versionInfo(userProps, localVersion),
    plan: planSchemaChanges(current, wanted)
  }
}

/**
 * Shows what would change, and with apply: true makes the changes and records the schema version.
 * Safe to re-run: only what's missing or different is changed.
 */
async function applySchema (solrAdmin, { apply = false, source = 'not a git checkout', now = new Date() } = {}) {
  const { localVersion, solrVersion, plan } = await planSchema(solrAdmin)

  const result = {
    applied: false,
    pluginVersion: localVersion,
    before: solrVersion,
    changes: plan.summary,
    reindexNeeded: plan.reindexNeeded
  }

  if (!apply) {
    return {
      ...result,
      message: plan.summary.length
        ? `Dry run: ${plan.summary.length} change(s). Run again with apply: true to make them, then a full reindex.`
        : 'Nothing to change.'
    }
  }

  if (plan.summary.length) await solrAdmin.updateSchema(plan.commands)
  await solrAdmin.setUserProps(stampProps(localVersion, source, now))

  return {
    ...result,
    applied: true,
    after: versionInfo(await solrAdmin.getUserProps(), localVersion),
    message: plan.reindexNeeded
      ? `Applied ${plan.summary.length} change(s). Run a full reindex (clean=true) so every document is re-added and the new fields are filled.`
      : 'Nothing to change. Schema version recorded.'
  }
}

/**
 * Runs the example values in analysis-cases.js through Solr's /analysis/field API. Read-only.
 * A case Solr can't run (e.g. its field type is missing) fails with Solr's error.
 */
async function checkAnalysis (solrAdmin, cases = analysisCases) {
  const localVersion = schemaHash(loadWantedSchema())
  const solrVersion = versionInfo(await solrAdmin.getUserProps(), localVersion)

  const results = []
  for (const c of cases) {
    const result = { fieldType: c.fieldType, side: c.side, value: c.value, why: c.why }
    try {
      const response = await solrAdmin.analyse(c.fieldType, { [c.side]: c.value })
      const tokens = finalTokens(response, c.fieldType, c.side)
      result.tokens = tokens
      result.missing = c.includes.filter(t => !tokens.includes(t))
      result.unwanted = (c.excludes || []).filter(t => tokens.includes(t))
      result.ok = result.missing.length === 0 && result.unwanted.length === 0
    } catch (err) {
      result.ok = false
      result.error = solrErrorMessage(err)
    }
    results.push(result)
  }

  const failed = results.filter(r => !r.ok).length
  return {
    pluginVersion: localVersion,
    solrVersion,
    total: results.length,
    passed: results.length - failed,
    failed,
    results,
    message: `${results.length - failed} of ${results.length} analysis checks passed`
  }
}

/**
 * Read-only status: the schema version and search fields, the index, the synonym list and the last
 * DataImportHandler import. Each part is fetched on its own, so one Solr call failing (e.g. no
 * DataImportHandler on a local core) shows as that part's error rather than failing the whole status.
 */
async function solrStatus (solrAdmin, { searchFields = [], now = new Date() } = {}) {
  const localVersion = schemaHash(loadWantedSchema())

  const [userProps, fields, core, synonyms, dataImport] = await Promise.all([
    settle(solrAdmin.getUserProps()),
    settle(solrAdmin.get('/schema/fields', { showDefaults: false })),
    settle(solrAdmin.coreStatus()),
    settle(solrAdmin.getSynonyms(SYNONYMS_RESOURCE)),
    settle(solrAdmin.dataImportStatus())
  ])

  const schema = userProps.error
    ? { error: userProps.error }
    : { pluginVersion: localVersion, ...versionInfo(userProps.value, localVersion) }

  if (fields.error) {
    schema.missingSearchFields = { error: fields.error }
  } else {
    const names = new Set((fields.value.fields || []).map(f => f.name))
    schema.missingSearchFields = searchFields.filter(name => !names.has(name))
  }

  return {
    checkedAt: now.toISOString(),
    schema,
    index: core.error ? { error: core.error } : indexStatus(core.value, solrAdmin.core),
    synonyms: synonyms.error
      ? { error: synonyms.error }
      : synonyms.value === null
        ? { list: SYNONYMS_RESOURCE, exists: false, terms: 0 }
        : { list: SYNONYMS_RESOURCE, exists: true, terms: Object.keys(synonyms.value).length },
    lastImport: dataImport.error
      ? { error: dataImport.error }
      : { status: dataImport.value.status || null, ...(dataImport.value.statusMessages || {}) }
  }
}

function indexStatus (coreStatusResponse, coreName) {
  const core = (coreStatusResponse && coreStatusResponse.status && coreStatusResponse.status[coreName]) || {}
  const index = core.index
  if (!index) return { error: `Solr has no core called ${coreName}` }
  return {
    core: coreName,
    documents: index.numDocs,
    deletedDocuments: index.deletedDocs,
    size: index.size,
    sizeInBytes: index.sizeInBytes,
    lastModified: index.lastModified || null
  }
}

/**
 * Rollback: the Schema API commands that remove what applySchema adds, in the order Solr needs.
 * Copy fields into the search fields first, then the search fields, then the search field types
 * (unless a field still uses one). Base fields are never removed.
 */
function planRemoveSearchFields (current, wanted = loadWantedSchema()) {
  const searchFieldNames = new Set((wanted.fields || []).map(f => f.name))
  const searchTypeNames = new Set((wanted.fieldTypes || []).map(t => t.name))
  const currentFields = current.fields || []
  const currentTypeNames = new Set((current.fieldTypes || []).map(t => t.name))

  const commands = {}
  const summary = []
  const push = (command, item, description) => {
    if (!commands[command]) commands[command] = []
    commands[command].push(item)
    summary.push(description)
  }

  for (const { source, dest } of current.copyFields || []) {
    for (const d of Array.isArray(dest) ? dest : [dest]) {
      if (searchFieldNames.has(d)) push('delete-copy-field', { source, dest: d }, `remove copy field ${source} -> ${d}`)
    }
  }

  for (const field of currentFields) {
    if (searchFieldNames.has(field.name)) push('delete-field', { name: field.name }, `remove field ${field.name}`)
  }

  const stillUsed = new Set(currentFields.filter(f => !searchFieldNames.has(f.name)).map(f => f.type))
  const keptTypes = []
  for (const name of searchTypeNames) {
    if (!currentTypeNames.has(name)) continue
    if (stillUsed.has(name)) {
      keptTypes.push(name)
    } else {
      push('delete-field-type', { name }, `remove field type ${name}`)
    }
  }

  return { commands, summary, keptTypes }
}

/**
 * Removes the search fields (rollback). Shows what would be removed, and with confirm: true removes
 * it and clears the schema version, so the boot check and status show the search fields are missing.
 */
async function removeSearchFields (solrAdmin, { confirm = false } = {}) {
  const { commands, summary, keptTypes } = planRemoveSearchFields(await solrAdmin.getSchema())

  const result = {
    removed: false,
    changes: summary,
    keptFieldTypes: keptTypes
  }

  if (!confirm) {
    return {
      ...result,
      message: summary.length
        ? `Dry run: ${summary.length} change(s). Run again with confirm: true to remove them.`
        : 'Nothing to remove.'
    }
  }

  if (summary.length) await solrAdmin.updateSchema(commands)
  await solrAdmin.unsetUserProps(Object.values(PROPS))

  return {
    ...result,
    removed: true,
    message: summary.length
      ? `Removed ${summary.length} item(s) and cleared the schema version. Run a full reindex to clear their data from the index.`
      : 'Nothing to remove. Schema version cleared.'
  }
}

// { value } or { error }, so one failed call doesn't stop the others
async function settle (promise) {
  try {
    return { value: await promise }
  } catch (err) {
    return { error: solrErrorMessage(err) }
  }
}

// Solr's own message when it gives one, e.g. "undefined field type text_search", never a stack
function solrErrorMessage (err) {
  const res = err && err.response
  if (res) {
    const msg = res.data && res.data.error && res.data.error.msg
    return `Solr ${res.status}: ${msg || res.statusText || 'error'}`
  }
  return (err && err.message) || String(err)
}

module.exports = {
  SYNONYMS_RESOURCE,
  versionInfo,
  planSchema,
  applySchema,
  checkAnalysis,
  solrStatus,
  planRemoveSearchFields,
  removeSearchFields,
  solrErrorMessage
}
