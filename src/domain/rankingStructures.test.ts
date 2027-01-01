import test from 'node:test';
import assert from 'node:assert/strict';
import { InvertedIndex, MinHeap, topK } from './rankingStructures.ts';

test('MinHeap pops values in comparator order', () => {
  const heap = new MinHeap<number>((a, b) => a - b);
  heap.push(5);
  heap.push(1);
  heap.push(3);
  assert.equal(heap.size, 3);
  assert.equal(heap.pop(), 1);
  assert.equal(heap.pop(), 3);
  assert.equal(heap.pop(), 5);
  assert.equal(heap.pop(), undefined);
});

test('topK returns best k items deterministically', () => {
  const items = [
    { id: 'c', score: 10 },
    { id: 'a', score: 30 },
    { id: 'b', score: 20 },
    { id: 'd', score: 20 },
  ];
  const out = topK(items, 2, (x, y) => y.score - x.score || x.id.localeCompare(y.id));
  assert.deepEqual(out.map((x) => x.id), ['a', 'b']);
  assert.equal(topK(items, 0, (x, y) => y.score - x.score).length, 0);
});

test('InvertedIndex ranks matching doc highest and respects limit/tie-break', () => {
  const index = new InvertedIndex();
  index.addDocument('doc-a', { title: 'Climate venture capital', body: 'funding for climate founders' }, { title: 3, body: 1 });
  index.addDocument('doc-b', { title: 'Healthcare recruiting', body: 'executive search' }, { title: 3, body: 1 });
  index.addDocument('doc-c', { title: 'Climate data platform', body: 'analytics for energy teams' }, { title: 3, body: 1 });

  const out = index.query('climate venture funding', { limit: 2, fieldBoost: { title: 3, body: 1 } });
  assert.equal(out.length, 2);
  assert.equal(out[0]?.id, 'doc-a');
  assert.ok((out[0]?.score ?? 0) > (out[1]?.score ?? 0));

  const tie = new InvertedIndex();
  tie.addDocument('b', { t: 'same token' });
  tie.addDocument('a', { t: 'same token' });
  const tied = tie.query('same', { limit: 2 });
  assert.deepEqual(tied.map((r) => r.id), ['a', 'b']);
});
