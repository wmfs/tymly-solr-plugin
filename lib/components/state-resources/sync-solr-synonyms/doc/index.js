'use strict'

module.exports = {
  description: "Puts the loaded blueprints' search synonyms into Solr's managed synonym list and reloads the core if anything changed, as on boot",
  example: require('./example.json')
}
