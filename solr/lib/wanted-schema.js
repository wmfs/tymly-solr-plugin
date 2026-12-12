'use strict'

// The schema this plugin wants in Solr, from the files in solr/schema

const path = require('path')

const SCHEMA_DIR = path.join(__dirname, '..', 'schema')

function loadWantedSchema () {
  const base = require(path.join(SCHEMA_DIR, 'base-fields.json'))
  const search = require(path.join(SCHEMA_DIR, 'search-fields.json'))
  return {
    baseFields: base.fields,
    fieldTypes: search.fieldTypes,
    fields: search.fields,
    copyFields: search.copyFields
  }
}

module.exports = { loadWantedSchema, SCHEMA_DIR }
