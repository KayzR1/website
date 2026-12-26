// How the posts are written. The shapes come from a study of LinkedIn posts that earned real reactions: a post is one true
// story with specific details, told by a person, and it ends on something honest. These are shapes, not text to copy.
// Hooks that state something untrue as a joke ("we got into YC... kidding") are left out on purpose: a post written for the
// author must never say a false thing. The hooks that stay are true from the first line.

export const FORMATS = {
  project: {
    label: 'Project demo',
    formula: 'Open with a plain line about what it is, or a light line that is true. Say what it does in one sentence. Give three or four short, concrete facts (a number, how it works, what makes it hard). Then the part only the author knows, taken from their answer. End on one honest line.',
  },
  hackathon: {
    label: 'Hackathon',
    formula: 'Open with the state the author was in or the situation, then the project as a joke or a comparison that is true to the story. Say how it works in a sentence or two. Name what happened (teammates, the result, even a loss, said plainly). End on what it was like or what is next.',
  },
  result: {
    label: 'Result or event',
    formula: 'Say the result or the verdict first, plainly. Then two or three real moments, one honest opinion, and the people involved if the material names them. If it was a loss, say so plainly, then the numbers, then what happens next.',
  },
  lesson: {
    label: 'What I learned',
    formula: 'Open with the thing that went wrong or the confession, then what was built or fixed, then two or three real lessons only this author could write, taken from their answer. No generic advice.',
  },
};

export const HOOKS = {
  plain: 'Say what you built or did, plainly and specifically. The detail does the work.',
  number: 'Put two true numbers from the material side by side that surprise each other.',
  confession: 'Admit something slightly embarrassing that is true, first.',
  callback: 'Open with a light true line and return to it in the last line.',
};

export const BANNED = /\b(thrilled|excited to (?:announce|share)|delighted|humbled|game[- ]?chang\w*|leverag\w+|unlock\w*|journey|passionate|synerg\w+|revolutioni[sz]\w*|cutting[- ]edge|state[- ]of[- ]the[- ]art|next[- ]level|deep dive|dive into)\b|\b(?:agree|thoughts|what do you think)\?/i;

// which shape fits the entries a story is based on
export function formatFor(entries) {
  const types = new Set(entries.map((e) => e.type));
  if (types.has('hackathon')) return 'hackathon';
  if (['competition', 'win', 'event'].some((t) => types.has(t))) return 'result';
  if (!['shipped', 'started', 'released'].some((t) => types.has(t)) && ['learned', 'fixed'].some((t) => types.has(t))) return 'lesson';
  return 'project';
}
