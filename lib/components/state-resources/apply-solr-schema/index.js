'use strict'

// Shows the changes needed to bring the Solr schema in line with solr/schema, and with apply: true makes them and records the schema version. Needs a full reindex afterwards.

const SolrAdminTask = require('../../../impl/solr-admin-task')
const { applySchema } = require('../../../../solr/lib/schema-admin')
const { version } = require('../../../../plugin.json')

class ApplySolrSchema extends SolrAdminTask {
  constructor () {
    super('applySolrSchemaFail', require('./schema.json'))
  }

  task (solrAdmin, event, context) {
    return applySchema(solrAdmin, {
      apply: event.apply === true,
      source: `tymly-solr-plugin ${version}, run by ${context.userId || 'unknown'} from Tymly`
    })
  }
}

module.exports = ApplySolrSchema
