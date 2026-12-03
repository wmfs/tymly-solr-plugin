'use strict'

// Base for the Solr admin state resources (applySolrSchema, checkSolrAnalysis, syncSolrSynonyms,
// getSolrStatus, removeSolrSearchFields). Each one does its work with a SolrAdmin on the core Tymly
// uses, logs the summary and returns it as the state machine's output.
// With no Solr configured they succeed with { status: 'noSolr' }, like the other Solr resources.

const SolrAdmin = require('../util/solr-admin')
const { solrErrorMessage } = require('../../solr/lib/schema-admin')

class SolrAdminTask {
  constructor (errorCode, schema) {
    this.errorCode = errorCode
    this.schema = schema
  }

  init (resourceConfig, env) {
    this.services = env.bootedServices
  }

  get solr () { return this.services.solr }

  get logger () { return this.solr.logger }

  // separate so tests can supply a stand-in
  createSolrAdmin () {
    return new SolrAdmin(this.solr.solrUrl, this.solr.core || 'tymly')
  }

  async run (event, context) {
    if (!this.solr || !this.solr.solrUrl) {
      return context.sendTaskSuccess({ status: 'noSolr', message: 'No Solr URL configured, nothing done' })
    }

    const name = this.constructor.name
    try {
      const result = await this.task(this.createSolrAdmin(), event || {}, context)
      this.logger.info(`${name} (user ${context.userId || 'unknown'}): ${JSON.stringify(result)}`)
      context.sendTaskSuccess(result)
    } catch (err) {
      this.logger.error(`${name} failed: ${(err && err.stack) || err}`)
      // Solr's message, never a stack, which would show server file paths in the browser
      context.sendTaskFailure({ error: this.errorCode, cause: { message: solrErrorMessage(err) } })
    }
  }

  // implemented by each resource: returns the summary
  async task (solrAdmin, event, context) {
    throw new Error('not implemented')
  }
}

module.exports = SolrAdminTask
