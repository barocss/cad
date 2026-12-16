import assert from 'node:assert/strict';
import test from 'node:test';
import { parseXml, readUrdf } from '../src/robot/urdfCheck.ts';

test('#4509: parseXml and readUrdf reject unclosed closing tags without infinite loop and reject out-of-range numeric entities', () => {
  const t0 = performance.now();
  assert.throws(() => parseXml('<a></a '), /XML_MALFORMED|closing tag/i);
  assert.throws(() => readUrdf('<robot></robot '), /XML_MALFORMED|closing tag/i);
  assert.ok(performance.now() - t0 < 500);

  assert.throws(() => parseXml('<robot name="&#x110000;"/>'), /XML_MALFORMED|invalid numeric character reference/i);
  assert.throws(() => parseXml('<robot name="&#55296;"/>'), /XML_MALFORMED|invalid numeric character reference/i);

  // Valid XML and valid numeric entity continue to parse cleanly
  const ok = parseXml('<robot name="A&#x20;B"/>');
  assert.equal(ok.name, 'robot');
  assert.equal(ok.attrs.name, 'A B');
});
