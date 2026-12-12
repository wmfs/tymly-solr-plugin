'use strict'

// Puts the loaded blueprints' search synonyms into Solr's managed synonym list and reloads the core if anything changed, as on boot

const SolrAdminTask = require('../../../impl/solr-admin-task')
const { syncSynonyms } = require('../../services/search-synonyms/synonyms')

class SyncSolrSynonyms extends SolrAdminTask {
  constructor () {
    super('syncSolrSynonymsFail', require('./schema.json'))
  }

  async task (solrAdmin) {
    const service = this.services.searchSynonyms
    const groups = (service && service.groups) || []
    const result = await syncSynonyms(solrAdmin, groups)

    const messages = {
      noManagedList: 'Solr has no tymly_search synonym list yet. Apply the schema first (tymly_applySolrSchema_1_0).',
      upToDate: 'Synonyms already up to date.',
      updated: 'Synonyms updated and core reloaded.'
    }
    return { ...result, groups: groups.length, message: messages[result.status] }
  }
}

module.exports = SyncSolrSynonyms
