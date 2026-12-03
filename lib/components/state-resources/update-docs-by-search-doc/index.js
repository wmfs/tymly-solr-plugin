const { camelCase, snakeCase } = require('lodash')
const { findSearchDoc } = require('../../../util/search-doc-replacements')
const { failureCause } = require('../../../util/solr-client')

class UpdateDocsBySearchDoc {
  init (resourceConfig, env) {
    this.services = env.bootedServices
    this.client = this.services.storage.client

    const { searchDocs, models, views } = env.blueprintComponents

    // a search doc another blueprint has replaced resolves to the replacing one
    this.searchDoc = findSearchDoc(searchDocs, resourceConfig.searchDoc).searchDoc
    if (!this.searchDoc) {
      throw new Error(`Cannot find search doc: ${resourceConfig.searchDoc}`)
    }

    this.model = this.searchDoc.modelId ? models[this.searchDoc.modelId] : views[this.searchDoc.viewId]
    if (!this.model) {
      // otherwise every save would fail its UpdateSolr step at run time
      throw new Error(`Search doc ${resourceConfig.searchDoc} uses ${this.searchDoc.modelId || this.searchDoc.viewId}, but no loaded model or view has that name`)
    }
  } // init

  get solr () { return this.services.solr }

  get logger () { return this.solr.logger }

  // shared client from the solr service; null when no Solr is configured
  get solrClient () { return this.solr.client }

  async run (event, context) {
    if (!this.solrClient) {
      this.logger.error('UpdateDocBySearchDoc - No solr client')
      return context.sendTaskSuccess()
    }

    const docIds = Array.isArray(event) ? event : [event]

    for (const docId of docIds) {
      let docIdValue = ''

      const columns = this.services.solr.solrSchemaFields.map(f => {
        const solrFieldName = f[0]
        const defaultValue = f[1]
        let mappedValue = this.searchDoc.attributeMapping[solrFieldName] || ''
        if (mappedValue[0] === '@') {
          mappedValue = snakeCase(mappedValue.substring(1))
        }

        if (solrFieldName === 'docId') {
          docIdValue = mappedValue || defaultValue
        }

        return `${mappedValue || defaultValue} AS ${snakeCase(solrFieldName)}`
      })

      const doc = await this.client.query(`SELECT ${columns.join(', ')} FROM ${snakeCase(this.model.namespace)}.${snakeCase(this.model.id)} WHERE ${docIdValue} = $1 ORDER BY modified DESC;`, [docId])

      try {
        await this.delete(docId)
      } catch (err) {
        // stop here: the task has failed, so don't go on to add, or to the next record
        return context.sendTaskFailure({ error: `UpdateDocBySearchDoc - failed to delete ${docId}`, cause: failureCause(err) })
      }

      if (doc.rows.length > 0) {
        const data = {}

        Object.keys(doc.rows[0]).forEach(key => { data[camelCase(key)] = doc.rows[0][key] })

        try {
          await this.add(data)
        } catch (err) {
          return context.sendTaskFailure({ error: `UpdateDocBySearchDoc - failed to add ${docId}`, cause: failureCause(err) })
        }
      }
    }

    try {
      await this.solrClient.commit()
    } catch (err) {
      return context.sendTaskFailure({ error: 'UpdateDocBySearchDoc - failed to commit', cause: failureCause(err) })
    }

    context.sendTaskSuccess()
  } // run

  add (doc) {
    this.logger.debug(`Adding ${JSON.stringify(doc)}`)

    return this.solrClient.add(doc)
  }

  delete (docId) {
    this.logger.debug(`Deleting ${docId}`)

    return this.solrClient.deleteByQuery(`docId:${quoteValue(docId)}`)
  }
}

// a doc ID as one exact Solr value, so spaces, colons and quotes in it can't break or widen the delete
function quoteValue (value) {
  return '"' + String(value).replace(/(["\\])/g, '\\$1') + '"'
}

module.exports = UpdateDocsBySearchDoc
