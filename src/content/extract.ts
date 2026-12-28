import type { ExtractResponse } from '../types/messages';
import { docToExtracted } from '../shared/extracted-content';
import { isArticlePage } from './dom';
import { domToAstWithHints } from './dom-to-ast';
import { fillTruncatedText } from './full-text';
import { extractTweetWithHints } from './tweet';

export interface ExtractOptions {
  includeMetadata?: boolean;
  singleTweet?: boolean;
  // Fill in the posts X cut off at "Show more" (issue #184). Single export
  // only: Scroll batch passes false.
  fullText?: boolean;
}

export async function extract(options?: ExtractOptions): Promise<ExtractResponse> {
  try {
    if (!window.location.pathname.includes('/status/')) {
      return {
        success: false,
        error: 'Not on an X.com status page. Navigate to a tweet or article first.',
      };
    }

    const isArticle = isArticlePage();
    const { doc, translatedIds } = isArticle
      ? domToAstWithHints()
      : await extractTweetWithHints({ singleTweet: options?.singleTweet });
    const data = docToExtracted(doc);
    if (options?.fullText !== false) await fillTruncatedText(data, translatedIds);

    return { success: true, data };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
