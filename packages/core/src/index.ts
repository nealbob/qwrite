/**
 * @qwrite/core: pure, dependency-light text algorithms. No I/O, no Node APIs:
 * this package must run in both Node and the browser.
 *
 * The exported signatures below are the contract the server and web packages
 * are built against. Implementations live in the sibling modules.
 */
export * from './types.js';
export { cleanContext, contextItems, contextLabel, type ContextItem } from './context.js';

export { splitBlocks, hashText } from './blocks.js';
export {
  parseComments,
  commentsToSpans,
  spansToComments,
  addComment,
  replyComment,
  resolveComment,
  stripComments,
  stripCommentsWithMap,
  formatThread,
  newCommentId,
} from './comments.js';
export { tokenize, diffTokens } from './tokens.js';
export { emptyMemoryTags, slugTag, normalizeMemoryTags, mergeMemoryTags, memoryApplies, sortMemories, isMemoryName } from './memory.js';
export { computeChanges, acceptChange, acceptChanges, rejectChange, acceptAll, rejectAll, foldEdit, type ComputeOptions } from './changes.js';
export { reconcile, merge3 } from './reconcile.js';
export { mergeQmd3, applyConflictChoices } from './merge.js';
export {
  normalizeTemplateSpec,
  defaultTemplateSpec,
  defaultSlidesSpec,
  SLIDE_SIZES,
  SLIDE_FORMATS,
  isSlideFormat,
  defaultCover,
  coverWithAttrs,
  coverSpecKey,
  COVER_ATTRS, COVER_IMAGES,
  lengthPt,
  splitPlaceholders,
  templateFormats,
  unifyTitleSizes,
  settingsFromMeta,
  deepMerge,
  splitExtensionFormat,
  TEMPLATE_PLACEHOLDERS,
  TYPST_PAPER,
  fontLineMetrics,
  type FontLineMetrics,
  type TemplateParseResult,
  type TemplateTextPart,
} from './template.js';
export {
  documentStats,
  historyStats,
  countWords,
  splitSentences,
  syllables,
  type DocumentStats,
  type SectionStats,
  type ReadabilityStats,
  type StatsBlock,
  type HistoryStats,
  type HistoryOptions,
  type AuthorContribution,
  type StatsAuthor,
  type StatsIntegrity,
  type StatsResponse,
} from './stats.js';
export { frontPartOf, frontParts } from './frontParts.js';
export { deckFormat, deckLevel, deckOutline, type DeckOutlineSlide } from './deck.js';
