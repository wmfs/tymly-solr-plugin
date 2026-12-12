'use strict'

// Solr schema version and search fields, documents and index size, synonyms and the last import (read-only)

const SolrAdminTask = require('../../../impl/solr-admin-task')
const { solrStatus } = require('../../../../solr/lib/schema-admin')
const { SEARCH_FIELDS } = require('../../services/search-synonyms/schema-check')

class GetSolrStatus extends SolrAdminTask {
  constructor () {
    super('getSolrStatusFail', require('./schema.json'))
  }

  task (solrAdmin) {
    return solrStatus(solrAdmin, { searchFields: SEARCH_FIELDS })
  }
}

module.exports = GetSolrStatus
