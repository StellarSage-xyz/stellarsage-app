// "Check my answer": the student's own answer travels inside the question, so people can judge it with one tap.
export const VERDICTS = ['Correct', 'Not correct'];
const MARK = '\n\nMy answer: ';

export const questionText = (d) => (d.kind === 'check' ? `${d.question.trim()}${MARK}${d.mine.trim()}` : d.question.trim());

export const optionsOf = (d) => ({
  check: VERDICTS, yesno: ['Yes', 'No'], choices: d.choices.map((c) => c.trim()).filter(Boolean),
}[d.kind] ?? null);

// The reverse, to let someone edit a question whose payment didn't go through.
export function draftFrom({ question, options }) {
  const draft = { question, mine: '', kind: 'text', choices: ['', ''] };
  const same = (list) => options?.join('\n') === list.join('\n');
  const at = question.lastIndexOf(MARK);
  if (same(VERDICTS) && at > 0) return { ...draft, kind: 'check', question: question.slice(0, at), mine: question.slice(at + MARK.length) };
  if (same(['Yes', 'No'])) return { ...draft, kind: 'yesno' };
  return options ? { ...draft, kind: 'choices', choices: [...options] } : draft;
}
