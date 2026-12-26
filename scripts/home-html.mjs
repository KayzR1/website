// The home page paragraphs, as markup. Shared by the build (index.html) and the admin (preview and the "is it live" check).
import { esc } from './markdown.mjs';

export const homeCopy = (paragraphs) => paragraphs.map((t) => `      <p>${esc(t)}</p>`).join('\n');
