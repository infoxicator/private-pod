export function childNodes(...children) {
  return children.flat(Infinity).filter((child) => typeof child === 'string' ||
    (child !== null && typeof child === 'object'));
}

export function safeHTTP(candidate) {
  try {
    const url = new URL(candidate);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password &&
        !(url.hostname === 'vertexaisearch.cloud.google.com' && url.pathname.startsWith('/grounding-api-redirect'))) return url.href;
  } catch { /* Non-web links remain plain text. */ }
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', bull: '•', ndash: '–', mdash: '—' };
const unescape = (text) => String(text ?? '').replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (raw, part) => {
  if (part.startsWith('#')) {
    const code = /^#x/i.test(part) ? Number.parseInt(part.slice(2), 16) : Number(part.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : raw;
  }
  return Object.hasOwn(entities, part.toLowerCase()) ? entities[part.toLowerCase()] : raw;
});

export function renderMarkdown(source, document, lex) {
  const root = document.createElement('div');
  root.className = 'markdown';
  const text = (value) => document.createTextNode(unescape(value));
  const node = (name, children) => {
    const element = document.createElement(name);
    element.append(...children);
    return element;
  };
  const visit = (tokens) => (tokens ?? []).filter((token) => token.type !== 'space').map((token) => {
    const nested = () => token.tokens ? visit(token.tokens) : [text(token.text)];
    switch (token.type) {
      case 'paragraph': return node('p', nested());
      case 'strong': return node('strong', nested());
      case 'em': return node('em', nested());
      case 'del': return node('del', nested());
      case 'heading': return node('h' + Math.max(3, Math.min(6, token.depth)), nested());
      case 'codespan': return node('code', [text(token.text)]);
      case 'code': return node('pre', [node('code', [text(token.text)])]);
      case 'br': return node('br', []);
      case 'blockquote': return node('blockquote', nested());
      case 'list': {
        const list = node(token.ordered ? 'ol' : 'ul', token.items.map((item) => node('li', visit(item.tokens))));
        if (token.ordered && Number.isInteger(token.start) && token.start > 1) list.setAttribute('start', String(token.start));
        return list;
      }
      case 'link': {
        const href = safeHTTP(token.href);
        const link = node(href ? 'a' : 'span', nested());
        if (href) {
          link.setAttribute('href', href);
          link.setAttribute('rel', 'noopener noreferrer');
          link.setAttribute('target', '_blank');
        }
        return link;
      }
      // HTML, images and unknown constructs are always inert text.
      default: return token.tokens ? node('span', nested()) : text(token.text ?? token.raw);
    }
  });
  root.append(...visit(lex(String(source ?? ''), { gfm: true })));
  return root;
}
