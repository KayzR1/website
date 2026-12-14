import assert from 'node:assert';
import { nodes, match } from './chat.js';

for (const [id, n] of Object.entries(nodes)) {
  for (const next of n.next) assert(nodes[next]?.label, `${id} -> ${next}`);
  // every button's text, typed by hand, gives the same answer as tapping it
  if (n.label) assert.equal(match(n.label), id, n.label);
}
assert.equal(match('Why did you make Frank?'), 'frankWhy');
assert.equal(match('  Tell me about the MOON thing '), 'ember');
assert.equal(match('this'), 'unknown');
assert.equal(match(''), 'unknown');
console.log('ok');
