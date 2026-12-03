/* eslint-env mocha */

'use strict'

const expect = require('chai').expect
const buildSolrQuery = require('../lib/components/state-resources/search/build-solr-query')
const { loadRelevanceSettings } = require('../lib/components/state-resources/search/relevance')

const GROUPS = [['dt', 'design and technology'], ['pe', 'physical education'], ['rd', 'road']]

function q (query, groups = GROUPS) {
  return buildSolrQuery.textQuery(query, loadRelevanceSettings(), groups).q
}

describe('synonym phrases are searched both ways', () => {
  it('the short form and the phrase give the same query', () => {
    expect(q('dt lesson')).to.eql('(dt OR "design and technology") lesson')
    expect(q('design and technology lesson')).to.eql('(dt OR "design and technology") lesson')
  })

  it('ignores case and punctuation round the words', () => {
    expect(q('Design And Technology, Smith')).to.eql('(dt OR "design and technology") Smith')
    expect(q('DT')).to.eql('(dt OR "design and technology")')
  })

  it('works anywhere in the search, and for several groups', () => {
    expect(q('smith pe dt')).to.eql('smith (pe OR "physical education") (dt OR "design and technology")')
    expect(q('physical education 12 high street')).to.eql('(pe OR "physical education") 12 high street')
  })

  it('leaves single-word groups to Solr\'s own synonym list', () => {
    expect(q('station rd')).to.eql('station rd')
  })

  it('never matches inside a reference', () => {
    expect(q('DT12/2024')).to.eql('"DT12/2024"')
  })

  it('only matches the whole phrase', () => {
    expect(q('design and build')).to.eql('design build')
    expect(q('technology design')).to.eql('technology design')
  })

  it('no groups: unchanged', () => {
    expect(q('design and technology', [])).to.eql('design technology')
  })
})
