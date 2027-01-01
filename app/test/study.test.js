import test from 'node:test';
import assert from 'node:assert/strict';
import { VERDICTS, draftFrom, optionsOf, questionText } from '../src/lib/study.js';

const draft = (d) => ({ question: 'What is 7 × 8?', mine: '', kind: 'check', choices: ['', ''], ...d });

test('checking an answer: people see the question and the answer, and judge it with one tap', () => {
  const d = draft({ question: ' What is 7 × 8? ', mine: ' 54 ' });
  assert.equal(questionText(d), 'What is 7 × 8?\n\nMy answer: 54');
  assert.deepEqual(optionsOf(d), VERDICTS);
});

test('other kinds send the question as it is, without an answer typed earlier', () => {
  for (const kind of ['yesno', 'choices', 'text']) assert.equal(questionText(draft({ kind, mine: '54' })), 'What is 7 × 8?');
  assert.deepEqual(optionsOf(draft({ kind: 'choices', choices: [' 54', '', '56 '] })), ['54', '56']);
  assert.equal(optionsOf(draft({ kind: 'text' })), null);
});

test('an unpaid question comes back exactly as it was typed', () => {
  for (const d of [
    draft({ mine: '54' }), draft({ kind: 'yesno' }), draft({ kind: 'text' }), draft({ kind: 'choices', choices: ['54', '56'] }),
    draft({ question: 'Two lines\n\nMy answer: a quote', mine: '54' }),
  ]) assert.deepEqual(draftFrom({ question: questionText(d), options: optionsOf(d) }), d);
  // Somebody's own choices that happen to read the same are not a check.
  assert.equal(draftFrom({ question: 'Plain', options: VERDICTS }).kind, 'choices');
});
