/* eslint-env mocha */
'use strict'

const expect = require('chai').expect
const path = require('path')
const {
  applySchema,
  checkAnalysis,
  solrStatus,
  planRemoveSearchFields,
  removeSearchFields
} = require('../solr/lib/schema-admin')
const { loadWantedSchema } = require('../solr/lib/wanted-schema')
const { PROPS, schemaHash } = require('../solr/lib/schema-version')
const { SEARCH_FIELDS } = require('../lib/components/services/search-synonyms/schema-check')

const ApplySolrSchema = require('../lib/components/state-resources/apply-solr-schema')
const CheckSolrAnalysis = require('../lib/components/state-resources/check-solr-analysis')
const SyncSolrSynonyms = require('../lib/components/state-resources/sync-solr-synonyms')
const GetSolrStatus = require('../lib/components/state-resources/get-solr-status')
const RemoveSolrSearchFields = require('../lib/components/state-resources/remove-solr-search-fields')

const wanted = loadWantedSchema()
const localVersion = schemaHash(wanted)
const STATE_MACHINE_DIR = path.resolve(__dirname, '../lib/blueprints/solr-blueprint/state-machines')
const ADMIN_STATE_MACHINES = ['apply-solr-schema', 'check-solr-analysis', 'sync-solr-synonyms', 'get-solr-status', 'remove-solr-search-fields']

// A core with no search parts: just the base fields, with Solr's _default field types
function baseOnlySchema () {
  return {
    fieldTypes: [],
    fields: wanted.baseFields.map(f => ({ ...f })),
    copyFields: []
  }
}

// A core with everything applied
function appliedSchema () {
  return {
    fieldTypes: wanted.fieldTypes.map(t => ({ ...t })),
    fields: [...wanted.baseFields, ...wanted.fields].map(f => ({ ...f })),
    copyFields: wanted.copyFields.map(c => ({ ...c }))
  }
}

// Stands in for lib/util/solr-admin.js, recording what would be sent to Solr
function fakeSolr ({ schema = baseOnlySchema(), userProps = {}, analyse, fail = {} } = {}) {
  const calls = []
  const props = { ...userProps }
  const maybeFail = async (name, value) => {
    if (fail[name]) throw fail[name]
    return value
  }
  return {
    calls,
    core: 'tymly',
    getSchema: async () => maybeFail('getSchema', schema),
    getUserProps: async () => maybeFail('getUserProps', { ...props }),
    updateSchema: async commands => { calls.push(['updateSchema', commands]) },
    setUserProps: async p => { calls.push(['setUserProps', p]); Object.assign(props, p) },
    unsetUserProps: async names => { calls.push(['unsetUserProps', names]); for (const n of names) delete props[n] },
    analyse: analyse || (async () => ({})),
    get: async (p) => maybeFail('fields', { fields: schema.fields }),
    coreStatus: async () => maybeFail('coreStatus', {
      status: { tymly: { index: { numDocs: 3301010, deletedDocs: 12, size: '2.11 GB', sizeInBytes: 2265595085, lastModified: '2026-12-03T03:45:00Z' } } }
    }),
    getSynonyms: async () => maybeFail('getSynonyms', { st: ['st', 'street'], street: ['st', 'street'] }),
    dataImportStatus: async () => maybeFail('dataImportStatus', {
      status: 'idle',
      statusMessages: { 'Total Documents Processed': '3301010', 'Time taken': '0:12:59.1' }
    })
  }
}

// Stands in for a state machine's context
function fakeContext (userId = 'solr-admin') {
  const context = { userId }
  context.done = new Promise(resolve => {
    context.sendTaskSuccess = output => resolve({ success: true, output })
    context.sendTaskFailure = failure => resolve({ success: false, failure })
  })
  return context
}

const logger = { info () {}, warn () {}, error () {}, debug () {} }

function resource (Class, { solrUrl = 'http://localhost:8983/solr', solrAdmin, searchSynonyms } = {}) {
  const r = new Class()
  r.init({}, { bootedServices: { solr: { solrUrl, core: 'tymly', logger }, searchSynonyms } })
  if (solrAdmin) r.createSolrAdmin = () => solrAdmin
  return r
}

async function runResource (r, event) {
  const context = fakeContext()
  r.run(event, context)
  return context.done
}

describe('Solr admin state machines', () => {
  describe('state machine definitions', () => {
    for (const name of ADMIN_STATE_MACHINES) {
      const definition = require(path.join(STATE_MACHINE_DIR, `${name}.json`))

      it(`${name} is only for the Solr admin role`, () => {
        expect(definition.restrictions.map(r => r.roleId)).to.eql(['tymly_solrAdmin'])
      })
    }
  })

  describe('applySchema', () => {
    it('a dry run by default: lists the changes and changes nothing', async () => {
      const solr = fakeSolr()
      const result = await applySchema(solr)

      expect(result.applied).to.eql(false)
      expect(result.changes).to.include('add field searchText')
      expect(result.reindexNeeded).to.eql(true)
      expect(result.message).to.include('Dry run')
      expect(solr.calls).to.eql([])
    })

    it('apply: makes the changes and records the version', async () => {
      const solr = fakeSolr()
      const result = await applySchema(solr, { apply: true, source: 'test', now: new Date('2026-12-03T10:00:00Z') })

      expect(result.applied).to.eql(true)
      expect(solr.calls.map(c => c[0])).to.eql(['updateSchema', 'setUserProps'])
      expect(result.before.version).to.eql(null)
      expect(result.after).to.eql({ version: localVersion, appliedAt: '2026-12-03T10:00:00.000Z', source: 'test', matches: true })
      expect(result.message).to.include('full reindex')
    })

    it('already applied: nothing to change, no reindex needed', async () => {
      const solr = fakeSolr({ schema: appliedSchema(), userProps: { [PROPS.hash]: localVersion } })
      const result = await applySchema(solr, { apply: true })

      expect(result.changes).to.eql([])
      expect(result.reindexNeeded).to.eql(false)
      expect(solr.calls.map(c => c[0])).to.eql(['setUserProps'])
    })
  })

  describe('checkAnalysis', () => {
    it('reports each case, and a case Solr cannot run as failed with Solr\'s message', async () => {
      const cases = [
        { why: 'ok', fieldType: 'text_search', side: 'index', value: 'Northlands', includes: ['northland'] },
        { why: 'missing', fieldType: 'text_search', side: 'index', value: 'x', includes: ['y'] },
        { why: 'error', fieldType: 'text_nope', side: 'index', value: 'x', includes: ['x'] }
      ]
      const analyse = async (fieldType, { index }) => {
        if (fieldType === 'text_nope') {
          const err = new Error('Request failed with status code 400')
          err.response = { status: 400, data: { error: { msg: 'undefined field type text_nope' } } }
          throw err
        }
        const text = index === 'Northlands' ? 'northland' : 'x'
        return { analysis: { field_types: { [fieldType]: { index: ['stage', [{ text }]] } } } }
      }

      const result = await checkAnalysis(fakeSolr({ analyse }), cases)

      expect(result.total).to.eql(3)
      expect(result.passed).to.eql(1)
      expect(result.failed).to.eql(2)
      expect(result.results[1].missing).to.eql(['y'])
      expect(result.results[2].error).to.eql('Solr 400: undefined field type text_nope')
      expect(result.message).to.eql('1 of 3 analysis checks passed')
    })
  })

  describe('solrStatus', () => {
    it('shows the schema version, missing search fields, index, synonyms and last import', async () => {
      const solr = fakeSolr({ schema: appliedSchema(), userProps: { [PROPS.hash]: localVersion, [PROPS.appliedAt]: '2026-12-03T10:00:00Z' } })
      const result = await solrStatus(solr, { searchFields: SEARCH_FIELDS, now: new Date('2026-12-03T11:00:00Z') })

      expect(result.checkedAt).to.eql('2026-12-03T11:00:00.000Z')
      expect(result.schema.matches).to.eql(true)
      expect(result.schema.missingSearchFields).to.eql([])
      expect(result.index).to.include({ core: 'tymly', documents: 3301010, deletedDocuments: 12, size: '2.11 GB' })
      expect(result.synonyms).to.eql({ list: 'tymly_search', exists: true, terms: 2 })
      expect(result.lastImport).to.include({ status: 'idle', 'Total Documents Processed': '3301010' })
    })

    it('one part failing shows as that part\'s error, the rest still shown', async () => {
      const noHandler = new Error('Request failed with status code 404')
      noHandler.response = { status: 404, statusText: 'Not Found', data: {} }
      const result = await solrStatus(fakeSolr({ fail: { dataImportStatus: noHandler } }), { searchFields: SEARCH_FIELDS })

      expect(result.lastImport).to.eql({ error: 'Solr 404: Not Found' })
      expect(result.schema.missingSearchFields).to.eql(SEARCH_FIELDS)
      expect(result.index.documents).to.eql(3301010)
    })
  })

  describe('removing the search fields (rollback)', () => {
    it('removes copy fields, then fields, then field types, and never a base field', () => {
      const { commands, summary } = planRemoveSearchFields(appliedSchema())

      expect(Object.keys(commands)).to.eql(['delete-copy-field', 'delete-field', 'delete-field-type'])
      expect(commands['delete-field'].map(f => f.name)).to.have.members(wanted.fields.map(f => f.name))
      expect(commands['delete-field-type'].map(t => t.name)).to.have.members(wanted.fieldTypes.map(t => t.name))
      const baseNames = wanted.baseFields.map(f => f.name)
      expect(commands['delete-field'].some(f => baseNames.includes(f.name))).to.eql(false)
      expect(summary.length).to.be.greaterThan(0)
    })

    it('keeps a field type another field still uses', () => {
      const schema = appliedSchema()
      schema.fields.push({ name: 'someoneElses', type: 'text_search' })
      const { commands, keptTypes } = planRemoveSearchFields(schema)

      expect(keptTypes).to.eql(['text_search'])
      expect(commands['delete-field-type'].map(t => t.name)).to.not.include('text_search')
    })

    it('a dry run unless confirm is true', async () => {
      const solr = fakeSolr({ schema: appliedSchema() })
      const result = await removeSearchFields(solr)

      expect(result.removed).to.eql(false)
      expect(result.message).to.include('Dry run')
      expect(solr.calls).to.eql([])
    })

    it('confirm: removes them and clears the schema version', async () => {
      const solr = fakeSolr({ schema: appliedSchema(), userProps: { [PROPS.hash]: localVersion } })
      const result = await removeSearchFields(solr, { confirm: true })

      expect(result.removed).to.eql(true)
      expect(solr.calls.map(c => c[0])).to.eql(['updateSchema', 'unsetUserProps'])
      expect(solr.calls[1][1]).to.have.members(Object.values(PROPS))
    })

    it('nothing to remove on a core without the search fields', async () => {
      const result = await removeSearchFields(fakeSolr(), { confirm: false })
      expect(result.changes).to.eql([])
      expect(result.message).to.eql('Nothing to remove.')
    })
  })

  describe('state resources', () => {
    it('with no Solr configured, succeed and do nothing', async () => {
      for (const Class of [ApplySolrSchema, CheckSolrAnalysis, SyncSolrSynonyms, GetSolrStatus, RemoveSolrSearchFields]) {
        const { success, output } = await runResource(resource(Class, { solrUrl: null }), {})
        expect(success).to.eql(true)
        expect(output.status).to.eql('noSolr')
      }
    })

    it('applySolrSchema only applies with apply: true, and records who ran it', async () => {
      const dryRunSolr = fakeSolr()
      const dryRun = await runResource(resource(ApplySolrSchema, { solrAdmin: dryRunSolr }), { apply: 'true' })
      expect(dryRun.output.applied).to.eql(false)
      expect(dryRunSolr.calls).to.eql([])

      const solr = fakeSolr()
      const applied = await runResource(resource(ApplySolrSchema, { solrAdmin: solr }), { apply: true })
      expect(applied.output.applied).to.eql(true)
      expect(applied.output.after.source).to.match(/^tymly-solr-plugin .*, run by solr-admin from Tymly$/)
    })

    it('removeSolrSearchFields only removes with confirm: true', async () => {
      const solr = fakeSolr({ schema: appliedSchema() })
      const { output } = await runResource(resource(RemoveSolrSearchFields, { solrAdmin: solr }), {})
      expect(output.removed).to.eql(false)
      expect(solr.calls).to.eql([])
    })

    it('syncSolrSynonyms syncs the groups the searchSynonyms service loaded', async () => {
      const calls = []
      const solrAdmin = {
        getSynonyms: async () => ({}),
        putSynonyms: async (resource, map) => { calls.push(['put', map]) },
        deleteSynonym: async () => {},
        reloadCore: async () => { calls.push(['reload']) }
      }
      const r = resource(SyncSolrSynonyms, { solrAdmin, searchSynonyms: { groups: [['st', 'street']] } })
      const { output } = await runResource(r, {})

      expect(output.status).to.eql('updated')
      expect(output.groups).to.eql(1)
      expect(calls).to.eql([['put', { st: ['st', 'street'], street: ['st', 'street'] }], ['reload']])
    })

    it('a Solr error fails the task with Solr\'s message, never a stack', async () => {
      const err = new Error('Request failed with status code 500')
      err.response = { status: 500, data: { error: { msg: 'boom' } } }
      // status settles each part, so a failing part isn't a failure
      const status = await runResource(resource(GetSolrStatus, { solrAdmin: fakeSolr({ fail: { getUserProps: err } }) }), {})
      expect(status.success).to.eql(true)
      expect(status.output.schema.error).to.eql('Solr 500: boom')

      const failing = await runResource(resource(ApplySolrSchema, { solrAdmin: fakeSolr({ fail: { getSchema: err } }) }), {})
      expect(failing.success).to.eql(false)
      expect(failing.failure).to.eql({ error: 'applySolrSchemaFail', cause: { message: 'Solr 500: boom' } })
      expect(JSON.stringify(failing.failure)).to.not.include('at ')
    })
  })
})
