import test from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readMetadataFilter, writeMetadataFilter, metadataHref } from '../lib/metadataFilters';
import { conditionOfQuery, queryOfParams, sameQuery } from '../lib/libraryQuery';
import { seedMeta, metaBody } from '../lib/seriesMeta';
import { SeriesMetadataLinks } from '../components/SeriesMetadataLinks';
import { LibraryFilters } from '../components/LibraryFilters';
import type { Series } from '../lib/types';

(globalThis as any).React = React;

test('filter URLs preserve punctuation and Unicode and ignore duplicate selections', () => {
  const names = ['Goku, Son', 'ロビン', 'A & B'];
  assert.deepEqual(readMetadataFilter(writeMetadataFilter(names)), names);
  assert.deepEqual(readMetadataFilter(' Found family,found FAMILY, Time travel '), ['Found family', 'Time travel']);
  assert.deepEqual(readMetadataFilter('[invalid'), []);
  assert.deepEqual(readMetadataFilter('[null,3,"Robin"," "]'), ['Robin']);
  const q = queryOfParams(new URLSearchParams(metadataHref('characters', names[0]).split('?')[1]));
  assert.deepEqual(conditionOfQuery(q), { allOf: [{ character: { operator: 'is', value: names[0] } }] });
  assert.equal(sameQuery(q, { ...q, characters: ['Robin'] }), false);
  assert.equal(sameQuery(q, { ...q, tags: ['Pirates'] }), false);
});

test('metadata edits keep tags and characters, including an explicit empty override', () => {
  const s = { name: 'Story', metadata: { tags: ['Pirates'], characters: ['Robin'] },
    overrides: { tags: [], characters: ['Nami'] } } as unknown as Series;
  const m = seedMeta(s);
  assert.deepEqual(m.tags, []);
  assert.deepEqual(m.characters, ['Nami']);
  assert.deepEqual(metaBody({ ...m, title: 'Renamed' }).characters, ['Nami']);
  assert.deepEqual(seedMeta({ ...s, overrides: undefined }).tags, ['Pirates']);
});

test('series tags and character names link to matching Library filters', () => {
  const html = renderToStaticMarkup(createElement(SeriesMetadataLinks, { tags: ['Found family'], characters: ['Goku, Son'] }));
  assert.match(html, /data-series-metadata="tags"/);
  assert.match(html, /data-series-metadata="characters"/);
  assert.ok(html.includes(metadataHref('characters', 'Goku, Son')));
  assert.ok(html.includes(metadataHref('tags', 'Found family')));
  assert.equal(renderToStaticMarkup(createElement(SeriesMetadataLinks, {})), '');
});

test('Library filters show both sections and recognize selected spellings case-insensitively', () => {
  const client = new QueryClient();
  client.setQueryData(['library', 'metadata-names', 'tags'], ['Found family', 'Time travel']);
  client.setQueryData(['library', 'metadata-names', 'characters'], ['Robin']);
  client.setQueryData(['library', 'sources'], { sources: [], none: 0 });
  client.setQueryData(['genres-overview'], []);
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(LibraryFilters, {
    read: '', status: '', genres: [], tags: ['found FAMILY'], characters: ['robin'],
    lib: '', libs: [], mainSrc: '', anySrc: '', onSet: () => {},
  })));
  assert.match(html, />Tags</);
  assert.match(html, />Characters</);
  assert.match(html, /aria-pressed="true"[^>]*>[\s\S]*?Found family/);
  assert.match(html, /aria-pressed="true"[^>]*>[\s\S]*?Robin/);
  client.clear();
});
