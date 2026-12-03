'use strict'

// Rollback: removes the search copy fields, fields and field types the schema added, and clears the schema version. Base fields are never removed. A dry run unless confirm is true.

const SolrAdminTask = require('../../../impl/solr-admin-task')
const { removeSearchFields } = require('../../../../solr/lib/schema-admin')

class RemoveSolrSearchFields extends SolrAdminTask {
  constructor () {
    super('removeSolrSearchFieldsFail', require('./schema.json'))
  }

  task (solrAdmin, event) {
    return removeSearchFields(solrAdmin, { confirm: event.confirm === true })
  }
}

module.exports = RemoveSolrSearchFields
