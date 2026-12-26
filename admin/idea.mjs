// Turns the one line typed in the quick-idea box into a draft that the notes API accepts, and the address helper
// the editor uses for new notes.
export const slugify = (s) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');

// -> { title, slug, date } or null when the line is empty. `taken` is the set of addresses already in use.
export function ideaDraft(line, taken, date) {
  const title = String(line).normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\s]+/g, ' ').trim().slice(0, 120).trim();
  if (!title) return null;
  const base = slugify(title) || `idea-${date}`;
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base.slice(0, 60 - String(n).length - 1).replace(/-+$/, '')}-${n}`;
  return { title, slug, date };
}
