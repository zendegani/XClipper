import type { Block, Document, ImageNode, TweetNode, VideoNode } from './types';

interface DocumentVisitor {
  tweet?: (tweet: TweetNode) => void;
  image?: (image: ImageNode) => void;
  video?: (video: VideoNode) => void;
}

// Walk every tweet and media block in a Document in reading order: reply
// context (oldest first), then body, recursing into quoted tweets and container
// blocks so every AST walker traverses the exact same tree.
export function walkDocument(doc: Document, visitor: DocumentVisitor): void {
  if (doc.context) {
    for (const tweet of doc.context) walkTweet(tweet, visitor);
  }
  walkBlock(doc.body, visitor);
}

function walkTweet(tweet: TweetNode, visitor: DocumentVisitor): void {
  visitor.tweet?.(tweet);
  if (tweet.quotedTweet) walkTweet(tweet.quotedTweet, visitor);
}

function walkBlock(block: Block, visitor: DocumentVisitor): void {
  switch (block.type) {
    case 'tweet':
      walkTweet(block, visitor);
      return;
    case 'thread':
      for (const tweet of block.tweets) walkTweet(tweet, visitor);
      return;
    case 'article':
    case 'list':
    case 'listItem':
    case 'blockquote':
      for (const child of block.children) walkBlock(child, visitor);
      return;
    case 'image':
      visitor.image?.(block);
      return;
    case 'video':
      visitor.video?.(block);
      return;
    case 'paragraph':
    case 'heading':
    case 'code':
    case 'table':
    case 'poll':
    case 'linkCard':
    case 'articleCard':
    case 'thematicBreak':
      return;
  }
}
