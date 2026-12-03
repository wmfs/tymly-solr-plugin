/* eslint-env mocha */
'use strict'

const expect = require('chai').expect
const UpdateDocsBySearchDoc = require('../lib/components/state-resources/update-docs-by-search-doc')

// The update-docs-by-search-doc state resource with a fake Solr client and database:
// each Solr failure ends the task with exactly one failure, and nothing runs after it.
describe('update docs by search doc', () => {
  function setup ({ failOn, rows = [{ doc_id: 'x', title: 'A title' }] } = {}) {
    const calls = []
    const fail = step => {
      if (failOn === step) throw new Error(`${step} failed`)
    }
    const solrClient = {
      deleteByQuery: async q => { calls.push(['delete', q]); fail('delete') },
      add: async doc => { calls.push(['add', doc]); fail('add') },
      commit: async () => { calls.push(['commit']); fail('commit') }
    }
    const resource = Object.create(UpdateDocsBySearchDoc.prototype)
    resource.services = {
      solr: {
        client: solrClient,
        solrSchemaFields: [['docId', "''"], ['title', "''"]],
        logger: { error: () => {}, debug: () => {} }
      }
    }
    resource.client = {
      query: async (sql, params) => { calls.push(['sql', sql, params]); return { rows } }
    }
    resource.searchDoc = { attributeMapping: { docId: '@docId', title: '@title' } }
    resource.model = { namespace: 'test', id: 'thing' }
    return { resource, calls }
  }

  async function run (resource, event) {
    const outcomes = []
    await resource.run(event, {
      sendTaskSuccess: output => outcomes.push({ success: output }),
      sendTaskFailure: failure => outcomes.push({ failure })
    })
    await new Promise(resolve => setTimeout(resolve, 20))
    return outcomes
  }

  const steps = calls => calls.map(c => c[0])

  it('deletes, adds and commits, then succeeds once', async () => {
    const { resource, calls } = setup()
    const outcomes = await run(resource, 'x')
    expect(outcomes).to.eql([{ success: undefined }])
    expect(steps(calls)).to.eql(['sql', 'delete', 'add', 'commit'])
  })

  it('a failed delete fails once, and nothing is added or committed', async () => {
    const { resource, calls } = setup({ failOn: 'delete' })
    const outcomes = await run(resource, ['x', 'y'])
    expect(outcomes).to.have.length(1)
    expect(outcomes[0].failure.error).to.eql('UpdateDocBySearchDoc - failed to delete x')
    expect(steps(calls)).to.eql(['sql', 'delete'])
  })

  it('a failed add fails once, and nothing more is done or committed', async () => {
    const { resource, calls } = setup({ failOn: 'add' })
    const outcomes = await run(resource, ['x', 'y'])
    expect(outcomes).to.have.length(1)
    expect(outcomes[0].failure.error).to.eql('UpdateDocBySearchDoc - failed to add x')
    expect(steps(calls)).to.eql(['sql', 'delete', 'add'])
  })

  it('a failed commit fails once, with no success', async () => {
    const { resource } = setup({ failOn: 'commit' })
    const outcomes = await run(resource, 'x')
    expect(outcomes).to.have.length(1)
    expect(outcomes[0].failure.error).to.eql('UpdateDocBySearchDoc - failed to commit')
  })

  it('a doc ID with special characters is deleted as one exact value', async () => {
    const { resource, calls } = setup()
    await run(resource, 'a b:"c\\d')
    expect(calls.find(c => c[0] === 'delete')[1]).to.eql('docId:"a b:\\"c\\\\d"')
  })

  it('the doc ID is passed to the database as a parameter, not put in the SQL', async () => {
    const { resource, calls } = setup()
    await run(resource, "x' OR '1'='1")
    const [, sql, params] = calls.find(c => c[0] === 'sql')
    expect(sql).to.include('WHERE doc_id = $1')
    expect(sql).to.not.include("'1'='1")
    expect(params).to.eql(["x' OR '1'='1"])
  })

  it('a doc with no database row is deleted from Solr and not added', async () => {
    const { resource, calls } = setup({ rows: [] })
    const outcomes = await run(resource, 'x')
    expect(outcomes).to.eql([{ success: undefined }])
    expect(steps(calls)).to.eql(['sql', 'delete', 'commit'])
  })
})
