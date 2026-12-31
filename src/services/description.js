import {load} from 'cheerio';

// Only reparse recognizable markup. Preserve comparisons and types such as List<T>.
const markup = /<\/?(?:p|span|div|br|hr|ul|ol|li|h[1-6]|a|b|i|u|s|strong|em|font|table|thead|tbody|tr|th|td|section|article|header|footer|blockquote|pre|code|small|sup|sub|script|style|template|html|body|o:p)(?=[\s/>])|<!--/i;
const entity = /&(?:[a-z]{2,20}|#\d+|#x[\da-f]+);/i;
const blocks = new Set('p div br hr ul ol li h1 h2 h3 h4 h5 h6 table tr th td section article header footer blockquote pre'.split(' '));
const hidden = new Set(['script','style','template','noscript','title']);

function fragmentText(html) {
  const $ = load(html, {}, false);
  const stack = [...$.root()[0].children].reverse();
  const parts = [];
  while (stack.length) {
    const node = stack.pop();
    if (node === '\n') {
      parts.push(node);
    } else if (node.type === 'text') {
      parts.push(node.data);
    } else if (node.children && !hidden.has(node.name)) {
      if (blocks.has(node.name)) {
        parts.push('\n');
        stack.push('\n');
      }
      if (node.name === 'li') parts.push('• ');
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
    }
  }
  return parts.join('');
}

export function descriptionText(value) {
  let text = String(value || '');
  if (!markup.test(text) && !entity.test(text) && !text.includes('\u00a0')) return text;
  // Greenhouse can escape the entire HTML fragment as well as its entities.
  for (let i = 0; i < 3; i++) {
    const html = markup.test(text);
    if (!html && !entity.test(text)) break;
    if (html) text = text.replace(/\\(?=<\/?[a-z]|&(?:nbsp|amp);)/gi,'');
    const next = fragmentText(html ? text : text.replaceAll('<', '&lt;'));
    if (next === text) break;
    text = next;
  }
  return text.replace(/•\s+(?=[^\s•])/g,'• ').replace(/[^\S\n]+/g,' ').split('\n').map(line=>line.trim())
    .filter(line=>line && line !== '•').join('\n');
}
