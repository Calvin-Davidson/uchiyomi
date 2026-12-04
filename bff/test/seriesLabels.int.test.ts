import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const DSN = process.env.TEST_DATABASE_URL;
if (DSN) {
  process.env.DATABASE_URL = DSN;
  process.env.JWT_SECRET ||= 'test-secret-at-least-16-chars';
  process.env.CONFIG_DIR ||= '/tmp/uchiyomi-test-config';
  process.env.LIBRARY_BACKEND = 'owned';
}
const skip = DSN ? false : 'set TEST_DATABASE_URL to run';
let q: typeof import('../src/lib/db').q;
let owned: typeof import('../src/lib/ownedCatalog').owned;
let app: import('fastify').FastifyInstance;
let auth: { authorization: string };
let uid: string;
const ids = ['s_labels_a', 's_labels_b', 's_labels_c'];
const ctx = { userId: null, libraryIds: null, maxAgeRating: null, hideAdultLibraries: false, adultGenres: [], adultSources: [] };
const leaf = (kind: 'tag' | 'character', value: string, operator = 'is') => ({ [kind]: { value, operator } });
const search = (condition: any, size = 100) => owned.searchSeries(ctx, { condition }, 0, size);

before(async () => {
  if (!DSN) return;
  ({ q } = await import('../src/lib/db'));
  ({ owned } = await import('../src/lib/ownedCatalog'));
  await (await import('../src/lib/migrate')).migrate();
  await q("DELETE FROM users WHERE username = 'labels-admin'");
  uid = (await q<{ id: string }>(`INSERT INTO users (username, display_name, password_hash, role)
    VALUES ('labels-admin', 'Labels admin', 'x', 'admin') RETURNING id`))[0].id;
  app = (await import('fastify')).default();
  await app.register((await import('@fastify/jwt')).default, { secret: process.env.JWT_SECRET! });
  await app.register((await import('../src/routes/admin')).default);
  await app.register((await import('../src/routes/catalog')).default);
  await app.ready();
  auth = { authorization: `Bearer ${app.jwt.sign({ sub: uid, role: 'admin' })}` };
});

beforeEach(async () => {
  if (!DSN) return;
  await q('DELETE FROM lib_series WHERE id = ANY($1)', [ids]);
  for (const [i, id] of ids.entries()) {
    await q(`INSERT INTO lib_series (id, source, title, folder, tags, characters)
      VALUES ($1, 'T!labels', $1, $1, $2, $3)`, [id,
      i === 0 ? [' Found family ', 'Time travel', 'found FAMILY'] : i === 1 ? ['Found family'] : ['Pirates'],
      i === 0 ? ['Goku', 'Vegeta'] : i === 1 ? ['Goku'] : ['Robin']]);
  }
});

after(async () => {
  if (!DSN) return;
  await app?.close();
  await q('DELETE FROM lib_series WHERE id = ANY($1)', [ids]);
  await q('DELETE FROM users WHERE id = $1', [uid]);
});

test('tags and characters match whole names ignoring case, and combine before pagination', { skip }, async () => {
  const condition = { allOf: [leaf('tag', ' found FAMILY '), leaf('character', 'goku')] };
  const page = await search(condition, 1);
  assert.equal(page.totalElements, 2);
  assert.equal(page.content.length, 1);
  const narrowed = await search({ allOf: [...condition.allOf, leaf('tag', 'Time travel'), leaf('character', 'Vegeta')] });
  assert.deepEqual(narrowed.content.map((s) => s.id), [ids[0]]);
  assert.equal((await search(leaf('character', 'Go'))).totalElements, 0);
  assert.equal((await search(leaf('tag', "x') OR TRUE --"))).totalElements, 0);
  const negative = await search({ allOf: [leaf('character', 'Goku'), leaf('tag', 'Time travel', 'isNot')] });
  assert.deepEqual(negative.content.map((s) => s.id), [ids[1]]);
  assert.equal((await search({ anyOf: [leaf('tag', 'Pirates'), leaf('character', 'Goku')] })).totalElements, 3);
});

test('filter choices deduplicate names and respect visibility, age limits, and library access', { skip }, async () => {
  assert.deepEqual(await owned.tags(ctx), ['Found family', 'Pirates', 'Time travel']);
  assert.deepEqual(await owned.characters(ctx), ['Goku', 'Robin', 'Vegeta']);
  await q('UPDATE lib_series SET deleted_at = now() WHERE id = $1', [ids[2]]);
  assert.deepEqual(await owned.characters(ctx), ['Goku', 'Vegeta']);
  await q('UPDATE lib_series SET age_rating = 18 WHERE id = $1', [ids[0]]);
  assert.deepEqual(await owned.tags({ ...ctx, maxAgeRating: 13 }), ['Found family']);
  assert.deepEqual(await owned.characters({ ...ctx, hideAdultLibraries: true }), ['Goku']);
  assert.deepEqual(await owned.tags({ ...ctx, libraryIds: [] }), []);
  await q('UPDATE lib_series SET is_private = true, owner_user_id = $2 WHERE id = $1', [ids[1], uid]);
  assert.deepEqual(await owned.characters({ ...ctx, maxAgeRating: 13 }), []);
  assert.deepEqual(await owned.characters({ ...ctx, userId: uid, maxAgeRating: 13 }), ['Goku']);
});

test('HTTP edits survive rescans, preserve omitted fields, and distinguish clear from inherit', { skip }, async () => {
  const put = (payload: unknown) => app.inject({ method: 'PUT', url: `/api/admin/series/${ids[0]}/meta`, headers: auth, payload });
  const result = await put({ title: 'Edited', tags: [' Adventure ', 'adventure'], characters: [' Nami ', 'nami'] });
  assert.equal(result.statusCode, 200, result.body);
  // The next scan replaces the raw fields but never the user's edits.
  await q('UPDATE lib_series SET tags = $2, characters = $3 WHERE id = $1', [ids[0], ['Scanned'], ['Scanned character']]);
  assert.equal((await put({ title: 'Retitled by an older client' })).statusCode, 200);
  const res = await app.inject({ url: `/api/series/${ids[0]}`, headers: auth });
  assert.equal(res.statusCode, 200, res.body);
  assert.deepEqual(res.json().metadata.tags, ['Adventure']);
  assert.deepEqual(res.json().metadata.characters, ['Nami']);
  assert.deepEqual(res.json().overrides.characters, ['Nami']);
  assert.deepEqual(res.json().booksMetadata.tags, ['Adventure']);
  assert.equal((await search(leaf('character', 'Nami'))).content[0].id, ids[0]);
  assert.equal((await search(leaf('tag', 'Time travel'))).totalElements, 0);
  assert.equal((await put({ tags: [], characters: [] })).statusCode, 200);
  assert.deepEqual((await owned.series(ctx, ids[0])).metadata.tags, []);
  assert.equal((await search(leaf('character', 'Scanned character'))).totalElements, 0);
  assert.equal((await put({ tags: null, characters: null })).statusCode, 200);
  assert.deepEqual((await owned.series(ctx, ids[0])).metadata.characters, ['Scanned character']);
});

test('metadata name endpoints return the editable names and reject malformed edits', { skip }, async () => {
  for (const kind of ['tags', 'characters'] as const) {
    const r = await app.inject({ url: `/api/${kind}`, headers: auth });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json().content, await owned[kind]({ ...ctx, userId: uid }));
    for (const value of ['not an array', [''], ['x'.repeat(121)], Array(101).fill('x')]) {
      const bad = await app.inject({ method: 'PUT', url: `/api/admin/series/${ids[0]}/meta`, headers: auth, payload: { [kind]: value } });
      assert.equal(bad.statusCode, 400, bad.body);
    }
  }
});
