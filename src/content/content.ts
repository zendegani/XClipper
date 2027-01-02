// Content-script browser entry point for x.com pages. Registered on
// *://x.com/* as one bundle so SPA navigations from feeds/bookmarks to
// /status/<id> work without a reload (issues #219, #265).

import { mountContent } from './mount';

mountContent();
