'use strict'

// Checks the search field types behave as intended, with example values (read-only)

const SolrAdminTask = require('../../../impl/solr-admin-task')
const { checkAnalysis } = require('../../../../solr/lib/schema-admin')

class CheckSolrAnalysis extends SolrAdminTask {
  constructor () {
    super('checkSolrAnalysisFail', require('./schema.json'))
  }

  task (solrAdmin) {
    return checkAnalysis(solrAdmin)
  }
}

module.exports = CheckSolrAnalysis
