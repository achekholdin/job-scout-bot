// Cheerio 1.2's selector engine expects the node guards re-exported by
// domutils 3. In domutils 4 those exports live in domhandler.
export * from 'domutils-v4';
export { isTag, isText, isCDATA, isComment, isDocument, hasChildren } from 'domhandler';
