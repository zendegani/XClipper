# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

### Changed

- **Zip files now appears beside Save locally in Single and Batch**: moved **Zip files (one download)** out of Settings into both Single export and Batch Options so it visibly greys out with a one-line explanation whenever Zip does not apply (Save locally set to Off or non-Markdown in Single; local Markdown media or One for all / CSV in Batch), and appends `· Zip` to the collapsed Batch Options summary when active. (#286)

## [2.9.0] - 2026-12-28

### Changed

- **Batch export redesigned into a calm three-zone layout**: source tabs now show clear labels alongside their icons (`Bookmarks`, `Profile`, `Likes`, `Timeline`, `Selection`) above a single solid primary export button and one collapsible **Batch options** drawer underneath — matching the visual rhythm of Single export and removing stacked blue bars from the resting view. (#212)
- **Batch options unified into one collapsible summary drawer**: **Fetch engine** (`Scroll`, `Auto Full`, `Auto Fast`), **Scope** (`Recent`, `Resume`, `Date range`), and **Output** (`Format`, `Files`, `Save media locally`, `Zip files`, `Show engagement stats inline`, `Include metadata (YAML)`) now live together in one drawer whose header summarizes your active setup at a glance (e.g. `Auto Full · Resume · .md · One per post · Zip`). `Files` and `Save media locally` now use compact dropdowns instead of cramped inline button groups, and the Auto session note is accessible from an inline `i` button beside **Fetch engine**. (#212)
- **Running exports now display a single compact progress card**: while an export runs, the primary button is replaced by one card showing the source and active phase, a tabular progress counter, a smooth progress bar, and labeled `Pause` / `Stop` controls — replacing the separate step-lights bar and duplicate engine summary line. (#212)
- **Setup steps, rate limits, and history reset are now actionable in place**: missing Auto Full / Auto Fast prerequisites appear only when needed as a checklist with `Reload`, `How?`, and `Use Scroll instead` actions; clicking a Scroll-only source (`Timeline` or `Selection`) in Auto mode offers a one-click `Switch to Scroll` banner; X soft rate limits show a recovery card with `Continue in Resume mode`; and **Reset history** asks for a quick inline confirmation before clearing exported records. (#212)
- **Popup contrast and dark-mode controls improved**: updated light and dark color tokens for WCAG AA contrast, neutralized inactive segmented pills so only the primary export action carries the solid blue fill, and aligned native form controls (date pickers and dropdowns) with the active theme across all six supported languages. (#212)

### Fixed

- **Auto Full and Auto Fast Bookmarks now become ready reliably without repeated reloads**: X's rebuilt web app server-side renders page 1 of `x.com/i/history` without firing a `BookmarkTimeline` network request on reload, causing the **Reload bookmarks** step to stay unready across repeated clicks. XClipper now reads the live `BookmarkTimeline` (and `likesQuery`) request template directly from the page's SSR HTML once your X session is active, shows `Reloading…` while a checklist reload is in flight, registers its capture listener synchronously across service-worker restarts, and updates the readiness checklist immediately as templates arrive. (#227)

## [2.8.13] - 2026-12-23

### Fixed

- **Auto-translated posts now export their translated text**: when X automatically translates a post on its rebuilt web app, it omits the `lang` attribute from the post's text container, causing XClipper to skip the body and save only the header or quoted post. Auto-translated posts, quoted posts, and thread replies now copy and export their displayed translation without leaking X's "Translated from … / Show original" controls. (#206)
- **Long auto-translated and Show original posts cut off at Show more match what you see**: when expanding truncated (>280-character) posts in a thread, reply context, or quote, XClipper now resolves each post's displayed language — keeping auto-translated posts in translation and posts switched to **Show original** in their original language — via X's same-origin SSR payload, `TweetDetail`, or post-page fallback. (#206)
- **Single-post video exports now download thumbnails and MP4 files again**: X's rebuilt web app began serving video thumbnails with `?format=webp`, which XClipper rewrote into a `.webp` path URL that `pbs.twimg.com` rejects with 404 ("File wasn't available on site") and that no longer matched GraphQL's `.jpg` poster path when attaching local `.mp4` videos. Video thumbnails now canonicalize to `.jpg` (or `.png` when `format=png`) and video matching ignores the poster file extension.

## [2.8.12] - 2026-12-13

### Fixed

- **Exports work again on X's rebuilt web app**: X rolled out a new web frontend (`x-web`) that removed the page hooks XClipper relied on (`data-testid` attributes, `<time>` elements, and legacy article containers). Single exports, threads, quote posts, media, polls, link cards, X Articles, the inline download button, selection mode, and Scroll batch export now read the new page structure while keeping support for the previous layout. (#204)
- **Focal quote posts no longer fail with "Couldn't find this post on the page"**: on X's new layout, a quoted post's hidden link overlay sits ahead of the outer post's timestamp link, which caused XClipper to read the quoted post's ID instead of the requested post's. Quote overlays, inline tweet links, and video attribution pills are now ignored when matching the focal post. (#204)
- **Auto Full, Auto Fast, and local video saving work again on X's new GraphQL API**: X moved its web GraphQL requests from `x.com/i/api/graphql` to `api.x.com/graphql`, renamed the Bookmarks and Likes operations (`BookmarkTimeline`, `likesQuery`), reshaped tweet and timeline payloads, and split full X Article bodies into `ArticleByTweetId`. Auto Full, Auto Fast, full-text expansion, and local **Media** video saving now capture and read the new `api.x.com` endpoints. Existing Auto Full / Auto Fast / Media users will see a one-time browser prompt to grant optional access to `api.x.com`. (#204)

## [2.8.11] - 2026-11-23

### Fixed

- **Include reposts now reads the Reposts tab**: Auto Full and Auto Fast read a profile's Reposts tab and save each repost as the original post. Before this, the control added nothing, because X keeps reposts off the Posts tab. Open that profile's Reposts tab once before you export, so the request can be captured. Scroll includes the Reposts tab when you open it. The control stays off by default. A run with it on can save more files than before. A date range keeps a repost when the repost itself is inside the window. (#110)
- **Profile light names the Reposts tab**: When Include reposts is on, the first step light says "Profile & reposts". A red light names the profile page, the Reposts tab, or both, before you click Export. (#110)
- **Reposts stay distinct from the original post**: A file saved because a profile reposted a post starts with "Reposted by Name (@handle) on YYYY-MM-DD." The frontmatter adds `reposted_by` and `reposted_at`. The default file name is `handle-repost-<id>.md`. The author's own export of that post is still saved as its own file. The control stays off by default. A run with it on can save more files than before. (#110)
- **Repost fields can be switched off**: `reposted_by` and `reposted_at` are in Frontmatter fields, in both modes. They stay grey while Include reposts is off. Turn Include reposts on to switch each field on or off. Both stay on until you switch them off. (#110)

## [2.8.10] - 2026-10-26

### Fixed

- **Popup exports now finish after the popup closes**: if you closed the popup while Add to Obsidian, Copy, or Download was still working, for example on a long thread with cut-off posts, the export stopped without a message. No note, no file, and no error. The export now finishes on the page and a message there tells you the result. If the copy can't reach the clipboard, for example because you changed to another app, the message says so. If you open the popup again before the export ends, the button shows "Extracting…" until it is done. PDF export was not affected. (#191)
- **Add to Obsidian now works for long posts on Windows**: on Windows, Add to Obsidian silently did nothing for a long post or thread. No note was created and no error was shown. XClipper put the whole note inside the `obsidian://` link, and Windows refuses links longer than about 32,000 characters. Chinese, Japanese, and other non-Latin text hits that limit after only a few thousand characters. XClipper now copies the note to your clipboard and opens Obsidian with a short link that tells it to read the note from there, so notes of any length arrive on every system. This replaces whatever you had copied; a message tells you the note is on your clipboard. If you mistyped the vault name, Obsidian's "Vault not found" message is now a few lines long, instead of a full screen of encoded text that hid its OK button. (thanks @zzz1280 for tracking down the cause, #181)
- **Right-click and post-button exports now say when they fail**: if the post never finished loading, or XClipper couldn't read it, an export started from the right-click menu or the button on a post did nothing at all. It now shows a message: "Reload the page and try again.", or the reason the export failed. Copy from the right-click menu also no longer says "Copied!" when nothing reached the clipboard; it says the copy failed. (#181)
- **Long threads export completely after scrolling**: if you scrolled down a long thread before exporting it from the popup, the right-click menu, or the inline button on the page you were reading, the file had only the posts still on screen. It started partway through the thread and showed that later post's date and stats under the requested post's link. This happened from v2.8.6 on. XClipper now scrolls back to find the requested post and exports the whole thread from its first post, as it did before. Single-post exports find the requested post the same way. If the post can't be found, the export stops with an error instead of saving a different post.
- **Threads exported from a later post now start at the first post**: exporting a long thread from one of its later posts gave only that post, about seven posts above it, and the rest of the thread below. XClipper stopped looking for earlier posts before X had finished loading them, and then skipped the ones at the top of the thread because the requested post was too far down the page to be on screen with them. It now waits long enough and keeps every post it scrolls past, so the file starts at the thread's first post. This happened from v2.8.6 on. A reply deep in a long conversation now also shows every post above it under "In reply to", back to the conversation's first post, instead of only the few that were on screen. Each thread export, and each post in a Scroll batch, takes up to about half a second longer, and up to about a second when you've scrolled past the post you're exporting.
- **Long posts cut off at Show more now export in full**: X shows every post except the one you open as a preview that stops at **Show more**, about 280 characters in. A thread exported from a later post, a post under "In reply to", or a post embedded in an article was saved with only that preview, often ending mid-sentence with no sign that text was missing. Single exports now get the rest of the text. If you've picked Media (or use Auto Full or Auto Fast), XClipper reads it from X's data for the post. Otherwise it opens each cut-off post's own page in a background window for a few seconds. A post it still can't get ends with "… [Show more]" and a link to it. Scroll batch exports don't fetch the full text yet; their cut-off posts get the link.
- **Links to other posts now open from the Markdown file**: when a post's text linked to another post on X, the export wrote a relative link like `/alice/status/123…` that didn't open anything, with the full URL and a trailing "…" as its text. It now writes a full `https://x.com/…` link, labelled the way X shows it, as Auto Full and Auto Fast already did. This affected single exports and Scroll batch.

## [2.8.9] - 2026-10-17

### Fixed

- **Removed languages no longer ship with the extension**: XClipper dropped Arabic, Hindi, Italian, Persian, Portuguese (Brazil), and Russian in August, but an old copy of their translations stayed in every release package since. If your browser uses one of those languages, the popup showed that outdated translation, partly in English and with old names such as Manual and Auto. It now shows English. English, German, Spanish, French, Japanese, and Chinese (Simplified) are unchanged.
- **Firefox build now declares that it collects no data**: Mozilla Add-ons requires every new extension to state what data it collects, and refused XClipper without it. The Firefox build now states that it collects none. Chrome is not affected.

## [2.8.8] - 2026-10-17

### Changed

- **Batch engines renamed to Scroll, Auto Full, and Auto Fast**: Manual is now **Scroll**, Auto is now **Auto Full**, and Super is now **Auto Fast**, in all six languages. The new names say how each one works: Scroll saves the posts you load by scrolling, and Auto Full and Auto Fast fetch posts for you without scrolling. Auto Fast's caption no longer says it saves only each post's first tweet. It now explains that Auto Fast skips thread expansion but still expands articles and replies to other people. The Beta badges on Auto Full and Auto Fast are gone. Your chosen engine and your settings carry over, and exported files do not change.
- **Batch Output selector renamed to Files**: the batch control that chooses between one file per post, a single file with every post, or both is now **Files: One per post · One for all · Both**, instead of **Output: Separate · Both · Combined**. Both moved to the end, so it reads as "both of the above". Your saved choice carries over, and exported files do not change.
- **Batch popup rows aligned to one height**: Single export and Batch export, Export settings, the source tabs, the engine and fetch-mode selectors, and the Export button are now the same height.
- **Engine and fetch-mode selectors restyled to match the export tabs**: the engine selector (Scroll, Auto Full, Auto Fast) and the fetch-mode selector (Recent, Resume, Date range) no longer sit together in a gray box. Each is now its own row with a blue pill on the selected option, like the Single export and Batch export tabs. A short line separates two options that are not selected, so you can see at a glance that each row has three choices. The explanation for each row still appears right under it when you click an option.
- **One blue for every selected control**: the source tabs, the engine and fetch-mode selectors, the Export button, and the progress bar used a slightly greener blue than the Single export and Batch export tabs. They now all use the same blue.
- **Session warning moved beside the engine selector**: the red mark that says Auto Full and Auto Fast use your logged-in X session is now a warning triangle in the margin, next to the engine selector. It no longer takes up its own row between the engine and fetch-mode selectors. Hover over it or focus it to read the note, as before.

### Fixed

- **Auto Full and Auto Fast now selectable in Firefox**: clicking either engine in Firefox fell back to Scroll, because Firefox only lets an extension ask for a permission straight from the click. The popup now asks right away, and you see no extra prompt if you already allowed it. If the prompt closes the popup, your choice is still kept once you allow it. Firefox also refused how the extension read your X session, so these engines could not fetch posts there. That works in Firefox now too. Choosing Media under Save locally had the same permission problem in Firefox and is fixed too. Chrome is not affected.
- **Popup actions now reach the background in Firefox**: the background only trusted pages with Chrome's extension address, so in Firefox it silently ignored the popup. Starting Auto Full or Auto Fast said "Could not start", and other popup actions that go through the background failed the same way. The background now recognizes the popup in both browsers and still ignores other extensions and web pages.
- **Downloads now work in Firefox**: Firefox refused every file XClipper saved, with "Access denied for URL data:…", so a single post did not download and a batch hung at Writing with no way to stop it. Files now reach Firefox in a form it accepts. If the browser refuses a file anyway, a batch now skips that file and carries on instead of hanging. Chrome downloads files the same way as before.
- **Firefox build now requires Firefox 128 or later**: Auto Full and Auto Fast ask for x.com access through a setting Firefox only supports from version 128, so on older versions they could never work. The Firefox build now says it needs 128, the version that brought that support.
- **Right-click menu now appears on posts in Firefox**: Firefox showed the XClipper menu only when you right-clicked a post's timestamp, not its text or the rest of the page. It now appears wherever it does in Chrome. Chrome is not affected.

## [2.8.7] - 2026-10-11

### Added

- **Saved replies include the posts they answer**: a reply on its own often makes no sense, so an exported reply now starts with the posts it answers, under "In reply to", all the way up to the conversation's first post. Then comes a rule, then the reply exactly as before. In a long conversation you see the first post and the last two, with a link to the reply on X for the rest. The file's author, date, name, and stats are still the reply's. This works in Manual, Auto, and Super, and in Markdown, PDF, and HTML. Super skips a later post in an author's own thread, as before, so that post comes without context there. With Save locally, images in those posts are saved, but their videos stay links. Super now also fetches each reply to someone else, which uses some of its rate limit, and exports it with any posts its author added right after it, as Auto does. Replies you already exported keep their old files. (#154)

### Changed

- **Manual batch keeps its starting settings for the whole run**: changing a setting such as the file name template or the Obsidian frontmatter while a Manual batch runs no longer changes the files exported after that point. Auto and Super already worked this way. Change your settings before you start a batch. (#138)

### Fixed

- **Failed downloads now show the real error**: when a download failed in the background, for example while it built a zip file, the popup did not get the error. It waited, then showed only "Download failed." Now the popup shows the error that occurred. The XClipper button on a post and the right-click **Download tweet as …** items showed "Downloaded!" also when the download failed. Now they show the error and keep the tab open. All async background messages now send a response when they fail. (#167)
- **Post button and right-click menu now save videos**: set **Save locally** to **Media**. Then the XClipper button on a post and the right-click **Download tweet as Markdown** item save the `.mp4` file next to the Markdown. The popup's **Download** button does the same. Before, they saved only the images, and the video stayed a link. If XClipper cannot get the video, the video stays a link. A message tells you to reload the post and export again, and the tab stays open. (#170)
- **Auto and Super name the page to reload**: the first readiness light said "Reload x.com", but reloading the home page never turns it green. It only turns green after the page for that source loads. It now says "Reload bookmarks", "Reload likes", or "Reload profile", and its tooltip names the page to open.
- **Batch export keeps your source when you open a post**: when you opened a post to set up Auto or Super, the popup switched from **Export posts** to **Export bookmarks**. Then you could start the wrong export by mistake. Now the popup switches source only on a Bookmarks, Likes, profile, or Home page. On any other page, such as a post, it keeps the last source you used. This works in Manual, Auto, and Super.

### Security

- **PDF print requests now check the sender**: the background now accepts a PDF print request only from XClipper's script on x.com. Before, it did not check the sender. All background messages now go through one sender check, so a new message type cannot skip it. (#141)
- **XClipper's script on x.com can now ask for video file links**: the background now gives the video file links to XClipper's script on x.com, not only to the popup. The post button and the right-click menu need this to save videos. The request uses your X session, and only XClipper's script on x.com passes the sender check. (#170)

---

## [2.8.6] - 2026-10-10

### Fixed

- **Auto and Super runs no longer stop during long video downloads**: with Save locally set to **Media**, a video that took more than about 30 seconds to download made Chrome shut down the run's background worker. The run stopped partway through with no error, and never wrote `data.json`. The run now keeps the worker awake until it finishes. (#117)
- **Cut-off Auto and Super runs no longer re-download the same posts**: a run saved its progress only at the very end. If it was cut off, the "already exported" count stayed the same, and every re-run downloaded the same posts again. Progress is now saved within a couple of seconds of each post's files finishing, so the next run picks up where the last one stopped. Posts from runs that were cut off before this fix are exported once more on the next run. (#148)
- **Bookmarked replies now export the reply, not the post it answers**: Auto and Super exported the post a bookmarked reply was answering, under the reply's link, and left out the reply's own text. Posts embedded in an Article had the same problem when the embedded post was a reply, and single export with Save locally set to **Media** saved the parent's videos in place of the reply's. Replies exported before this fix are still marked as exported. To get them again, delete those files and click **Reset history** before the next run. (#150)
- **Manual exports a bookmarked reply, not the post it answers**: Manual batch export, and exporting a reply from its own page, saved the post the reply was answering under the reply's link. A reply to the author's own older post, with someone else's post in between, came out as that older post. The export now has the reply, along with any posts the same author added right before or after it. (#153)
- **Auto and Super keep a link that sits mid-sentence**: when a post's link-card URL appeared in the middle of its text, Auto and Super deleted it, leaving a gap such as "via  and more." The link now stays in the text, as in Manual. A link at the very end of a post is still left out, since the card below already shows it. (#152)
- **Auto and Super name a thread after the post you saved**: when you saved a later post in an author's own thread, Auto and Super named the file after the thread's first post, while its `source:` and Manual's file name used the post you saved. The file name now uses the post you saved, so both engines produce the same file. Threads already exported keep their old names and are not exported again. (#157)
- **Manual saves working links when X shortens them**: for a long link that X shows cut off, such as `example.com/watch?v=abc…`, Manual saved a URL ending in `…`, which didn't open the page, and a label with the part X hides. The URL is now the full link and the label matches what the page shows, as in Auto. (#158)
- **Auto and Super export YouTube link cards**: for a post linking a YouTube video, Auto and Super exported no card, and left the link in the text even when it ended the post. They now export the card's title, thumbnail, description, and site, as Manual does. (#160)

---

## [2.8.5] - 2026-10-09

### Changed

- **Format picker folded into one Format button**: Single export showed five format buttons next to Copy and Download. They now live behind one **Format** button between Copy and Download, which shows the active format; click it to pick `.html`, `.json`, `.md`, `.csv` or `.txt`. Your saved format and the files you export are unchanged.
- **Thousands-of-files warning now fixes itself in one click**: the yellow Auto/Super warning is down to one line with a button that turns on **Zip files**, or picks **Combined** output when saving images or media locally rules out Zip. The warning disappears once either is on.
- **Batch explanations show only when you need them**: the lines explaining Manual, Auto, Super and Recent, Resume, Date range now appear when you click one of those options and hide again on your next click elsewhere. Hovering an option shows the same explanation. The engine and fetch-mode selectors now share one box, with the red ⓘ for Auto and Super between them.
- **Batch controls fold away while an export runs**: the engine (Manual, Auto, Super) and fetch mode (Recent, Resume, Date range) can't change mid-run, so during a run both selectors shrink to one line such as "Auto · Resume", and the Zip/Combined warning hides. They come back when the run ends.
- **Export settings moved below the Single export buttons**: in Single export, the Export settings panel now sits below the export buttons, so the actions you use most are the first thing under the tabs. Batch export keeps it above the batch controls.

---

## [2.8.4] - 2026-10-03

### Fixed

- **Custom Obsidian tags now apply to every Markdown export**: the **Tags** template you set in the popup was honored only by the popup's own Download, Copy and Add to Obsidian buttons. The inline button, the right-click menu, and every batch export — Manual, Auto and Super, to a folder or a zip — ignored it and wrote the default `clippings, x, {type}` instead. They now all use your template. If you never changed the Tags field, nothing changes. (#135)
- **Auto and Super now save videos when Output is Both**: with Format **Markdown**, Output **Both** and Save locally **Media**, the Auto and Super engines skipped the `.mp4` files and linked each post's video on X, while Manual saved them. They now save the videos and link the local files, like Manual and like Output **Separate**. (#136)

---

## [2.8.3] - 2026-09-19

### Fixed

- **CSV exports now open as UTF-8 in Excel**: a post in Japanese, Chinese, Arabic or any language past plain ASCII — or simply one with an emoji in it — came out of a CSV export as mojibake: 主婦 read as ä¸»å©¦, the author column a row of ðŸ. The file was correct UTF-8 all along, but a `.csv` carries no encoding declaration, so Excel falls back to the system's legacy codepage and decodes it wrongly; apps that assume UTF-8 — Numbers, Google Sheets, VS Code — showed the very same file correctly. The CSV now begins with a UTF-8 byte-order mark, the one in-band signal Excel honors on a double-click, so the text arrives as it was written. Markdown, TXT and JSON are unchanged. A CSV exported before this can be recovered without re-running: in Excel, `Data` → `From Text/CSV` with File Origin set to `65001: Unicode (UTF-8)`. (#131)

---

## [2.8.2] - 2026-08-30

### Changed

- **Toolbar icon redrawn to read on any background**: the clip in the mark was a single black stroke, so it disappeared against a dark toolbar and the extension shipped a second, near-white copy of every icon plus a runtime that watched your OS theme to pick between them. The clip is now drawn twice — a near-white casing under a black core — which stays legible on a light or a dark surface, and on a light one looks as it always has. One icon set now covers every case.

### Removed

- **The `offscreen` permission is no longer requested**: it existed only to open a hidden, page-less document that could read your system's light/dark setting, because a service worker cannot; that reading was used for nothing but choosing which toolbar icon to show. With one icon that suits both, the document and the permission are both gone.

### Fixed

- **Link cards now name the site they point to, not `t.co`**: a card whose image carries the headline — no separate detail block — was labelled `From t.co`, because the only link on it is X's shortener. The real domain is on the card all along, in the media link's accessibility label, so the card now reads `From kaggle.com` as the page does. Auto and Super drop the `www.` X sends there for the same reason. Cards that already showed the right domain are unchanged. (#126)
- **Auto and Super no longer repeat a link the card already shows**: a post ending in a link rendered the link *and* the card for it, one above the other with the same destination — X hides that link on the page for exactly that reason, and Manual followed suit, so the two engines disagreed. The link is now dropped when a card represents it; a link with no card still renders. (#126)
- **Auto and Super no longer prefix a threaded post with the author's own @mention**: continuing your own thread makes X put the replied-to account at the front of the post text, which the page renders as reply context rather than as words you wrote. Manual never showed it and Auto did, so the same thread read `@Google Learn more` on one engine and `Learn more` on the other. Auto and Super now follow the range X marks as the displayed text. (#126)
- **Card thumbnails now use the same image size on every engine**: Auto and Super saved a card's preview at the layout-specific size X serves it at while Manual saved the large variant, so the same post yielded two different image files. Both now request the large one. (#126)
- **Auto and Super now count reposts the way X displays them**: the `reposts:` value changed with the engine by far more than two runs minutes apart could explain — one post read 231 on Manual and 165 on Auto. X's own UI shows reposts and quote posts as a single number, which is what Manual reads off the page, while Auto and Super read only the repost half of the pair X sends separately. They now sum the two, so both engines report the number you see on the post (165 reposts + 66 quotes = the 231 Manual already showed). One difference remains and can't be closed from the page: X displays large counts rounded, so Manual still reports `1.6K` as `1600` where Auto has the exact `1617`. (#125)
- **Auto and Super now write the `@` in the `handle` frontmatter field**: the same post exported with different engines wrote a different handle — `handle: "@NotionHQ"` on Manual, `handle: "NotionHQ"` on Auto and Super — so a vault built from two runs held two spellings of the same author, and the Obsidian `author:` wikilink pointed at two different notes. Every path that turns a post into an export now goes through one conversion that writes the `@`, matching what Manual and single export have always produced; the filename and the tag template keep stripping it as before. Exports made with Auto or Super before this change keep the bare form. (#124)
- **Manual batch now saves videos as files, like Auto and Super**: with local saving on **Media**, a Manual batch wrote each post's video as its thumbnail and stopped there — the same posts run through Auto came out with an `.mp4` and a `▶ Video` link, so the engine you picked silently changed what you got. The batch orchestrator now resolves each post's video the way single export does and rebuilds that item's Markdown around the file. The worker tab still can't ask for it itself — that channel replays your X session and stays closed to page scripts — so the resolution happens in the background, where the batch already runs. (#118)
- **Auto and Super now keep a post embedded in an X Article**: a post quoted inside an X Article body reached the export on Manual but vanished on Auto and Super — the text ran straight from the paragraph before the embed to the one after, and the embedded post's video thumbnail never made it into the media folder either. X names an embedded post by id and sends none of its content with the article, so Auto and Super now fetch each one and place the full post exactly where Manual does. If a post can't be fetched the export keeps a link to it rather than leaving a hole; when X's rate limit is what got in the way, the article is filed under `_incomplete_rerun_to_complete/` and left unmarked, so the next run replaces the link with the real post. (#123)
- **Article videos now survive a Manual or single export too**: a video in an X Article body reached the export only when the page happened to have its player mounted *and* silent. Otherwise it left as a paragraph reading the video's length — `18:48` — or vanished with no trace, the text running straight from the paragraph before it to the paragraph after. The player is now recognised in every state it renders in, so Manual and single exports keep the video where Auto and Super already did, thumbnail in place and saved as an `.mp4` when local saving is on **Media**. An article video XClipper genuinely can't read now fails the export loudly instead of quietly leaving a hole in it. (#118)

---

## [2.8.1] - 2026-08-29

### Fixed

- **Off · Images · Media no longer loses its last option in translation**: in locales whose words run longer — Spanish's *Desactivado · Imágenes · Multimedia*, French's *Médias*, German's *Medien* — the setting's label crowded the three-way control and its last position was clipped away by the control's own overflow, so **Media** could be neither seen nor clicked. The control now keeps its full width and moves to its own line beneath the label when the row is too narrow for both; English, Japanese and Chinese keep the single-line row they had.

---

## [2.8.0] - 2026-08-28

### Added

- **Videos and GIFs now save as files in Auto and Super**: the local-saving control in Export settings is now **Off · Images · Media**, and the new **Media** position saves each post's video or animated GIF as an `.mp4` next to the Markdown alongside the images, with a `▶ Video` link in the Markdown pointing at the local file. Quoted posts' videos come down too. Video is saved at up to 720p — X offers rungs as high as 4K, where one long post alone can run to several hundred megabytes. Auto and Super only, and only with **Markdown** format and **Separate** output; the handful of posts X serves as a stream with no downloadable file keep their thumbnail as before, unchanged. Videos are orders of magnitude larger than images, so **Media** is its own position rather than something folded into image saving — if you already had local images on you're on **Images**, and nothing changes until you choose **Media** yourself. (#95)
- **Single exports can now be packed into one .zip**: the **Zip files** option is no longer batch-only — it now sits above the batch settings and applies to a single post too. With local saving on, a post lands as one archive holding the Markdown and its media instead of a Markdown file plus a sibling media folder you have to keep together by hand, which makes it one file to drop into a note, an archive, or an AI chat. Batch keeps its existing rule: Zip and local media stay mutually exclusive there, because a thousand posts' media won't fit through the archive's delivery path. If a media file can't be fetched, it's left out and the rest of the export still lands. (thanks @santhonys for raising it, #115)
- **Single exports can now save videos too**: choosing **Media** in Export settings previously did nothing beyond images outside Auto and Super, because a page only ever exposes a video's thumbnail. Picking Media now asks for the same optional permission the Auto and Super engines use, resolves the post's video through your own X session, and saves it as an `.mp4` with a `▶ Video` link pointing at the file. Decline the permission and nothing breaks — Media still saves images and videos stay as links, exactly as before.

### Fixed

- **Videos inside X Articles no longer vanish from Auto and Super exports**: a video placed in the body of an X Article was dropped from the export entirely — the text ran straight from the paragraph before it to the paragraph after, with no thumbnail and nothing to show something had been there. The video's thumbnail now appears in its proper place, whichever local-saving position you're on. (#95)
- **Videos in an X Article body are now recognised as videos**: an article-body video was extracted as a plain image of its thumbnail, so it could never be saved as a file the way the same video in a post already was. It is now treated as a video on both paths, which also means its thumbnail is labelled `🎥 Video` rather than `Image` in the Markdown.
- **X Article headings no longer disappear in a narrow window**: X renders an article's blocks with a `-narrow` class variant when the reading column is narrow, and XClipper only recognised the standard names — so exporting an article from a narrow window silently flattened every heading into an ordinary paragraph, losing the whole document structure. Both variants are now recognised, for headings and bulleted lists alike. Caught by a new article fixture whose capture happened to be narrow.
- **PDF exports no longer print the day before**: a post exported to PDF showed its date in your computer's time zone, so anywhere west of UTC a late-evening post could print the previous day — disagreeing with the date in the same post's file name and Markdown frontmatter, which have always been UTC. All three now agree. Markdown and Obsidian exports were never affected. (#113)

---

## [2.7.4] - 2026-08-21

### Changed

- **Fast Batch no longer logs each captured request**: the background console wrote a line every time a bookmarks, likes or profile page fetched another batch of posts while you scrolled. It was a debugging aid left over from the 2.7.3 profile fix; nothing else changes.

---

## [2.7.3] - 2026-08-20

### Fixed

- **Profile export works again in Auto and Super**: the **Profile** tab's first step light stayed red however often you reloaded the profile page, so a profile export could never start — X renamed the request that loads a profile's posts, and XClipper was still watching for the old name. Both names are now recognized, so the light turns green the way it always did for Bookmarks and Likes. Bookmarks and Likes were never affected. (#107)

---

## [2.7.2] - 2026-08-15

### Added

- **Open Likes button jumps straight to your liked posts**: the batch export **Likes** tab used to grey its button out whenever you weren't already on a Likes page, leaving you to go find the page yourself — it had no fixed address to send you to. Your own likes now sit at a fixed address under X's History hub, so the tab offers a working **Open Likes** button, the way Bookmarks and Timeline already did. The label is English for now in every language, until it's translated.

### Changed

- **Auto and Super no longer wash the popup in red**: choosing one of the session-based engines used to turn the engine segment *and* the active source icon solid red, which read as an alarm rather than a mode. Both now use the same blue as every other selected control, and the "this runs through your logged-in X session" signal moved to the small ⓘ beside the explanation — red, and shown only for Auto and Super.

### Fixed

- **Bookmarks and Likes batch export follow X's new History address**: X is moving Bookmarks and Likes under a single History hub — `x.com/i/history` and `x.com/i/history/likes` — and batch export didn't recognize either page, so the Bookmarks and Likes tabs found nothing to collect and **Open Bookmarks** led to the old address. Both new addresses now work, alongside the old `/i/bookmarks` and `/<handle>/likes` for accounts the rollout hasn't reached.

---

## [2.7.1] - 2026-08-02

### Added

- **Filename template placeholders now autocomplete as you type**: typing `{` in Settings → Filename template opens a filtered list of the available placeholders (`{date}`, `{datetime}`, `{handle}`, `{author}`, `{id}`, `{slug}`, `{type}`) — Arrow keys move, Enter, Tab or a click inserts the full `{name}`. Same typeahead the Obsidian **Tags** field already had. (#55)

### Fixed

- **Tables in X Articles now export as tables**: an article table used to collapse into one unreadable run of concatenated cells (`LoopYou hand offUse it when…`). It now exports as a proper Markdown table — header row, columns and all — and as a real bordered table in PDF. Cells keep their bold, italic and links; a literal `|` is escaped and a line break inside a cell becomes a space so the row survives.
- **Fast Batch no longer drops code blocks and tables from articles**: in Auto and Super mode, every code block and table in an X Article was silently missing from the export — X sends those two as raw markdown rather than as structured content, and they were skipped. Both now come through, matching a normal export.
- **Bold and italic no longer break when the author styled a trailing space**: X Article authors routinely bold a label together with the space after it, which produced `**Best used for: **Shorter tasks` — markdown ignores a closing `**` that follows whitespace, so the asterisks showed up literally instead of rendering bold. The space now moves outside the markers (`**Best used for:** Shorter tasks`). Same fix for italic, for both the normal and Fast Batch export paths. (Originally fixed in 1.2.0 and lost in the Content AST rewrite.)
- **Fast Batch headings no longer come out bold**: X's article editor marks every heading's text bold, so Auto and Super exported `## **Getting started**` — asterisks around a line the `##` already makes a heading. The wrapper is dropped; bold on *part* of a heading is the author's own emphasis and stays.
- **Fast Batch image links now match a normal export**: Auto and Super wrote the canonical image URL (`…/HMkRVmsaEAA3Dl5.jpg`) while a normal export wrote the sized variant (`…?format=jpg&name=large`), so the same post exported two ways produced two different files. Both now use the sized form.
- **Stray asterisks from empty bold runs removed**: X ends some article paragraphs with a bold zero-width joiner, which exported as a bare `****` — four asterisks with nothing visible between them. Emphasis that contains nothing but invisible characters now renders without the markers.

---

## [2.7.0] - 2026-07-14

### Added

- **Zip files option packs a batch into a single download**: a new toggle next to the batch Output selector packs every per-post file into one `.zip` — one entry on Chrome's downloads shelf instead of one per post, which matters when Auto/Super saves thousands at once. Works with Separate and Both output for every format (the combined file and `data.json` stay separate downloads); rate-limited stubs keep their `_incomplete_rerun_to_complete/` folder inside the archive. The toggle greys out with Combined output, and while **Save images locally** is on — image bytes can't be fetched into the archive, so loose files remain the way to get local images.
- **Download-flood warning under the batch engine selector**: with Auto or Super selected while the export would still write loose per-post files (Zip off and Output not Combined), a highlighted hint now appears below the Manual · Auto · Super selector recommending the Zip toggle or Combined output, so a thousands-of-download-popups run doesn't come as a surprise. It disappears as soon as either is active.

### Fixed

- **Super mode's Expanding step no longer dimmed**: the step light was greyed out on the assumption that Super skips the whole expansion phase, but Super still fetches full X Article bodies (and completes earlier rate-limited items) — only threads are skipped. The step now stays live, and the run's phase text says "Expanding articles…" in Super instead of Auto's "Expanding threads & articles…".

---

## [2.6.1] - 2026-07-13

### Changed

- **Store listing reworded to satisfy Chrome Web Store metadata policy**: the one-line extension summary no longer repeats the formats already named in the title and now leads with likes, profiles, and long-form articles; no functional changes.

---

## [2.6.0] - 2026-07-12

### Added

- **Super Fast mode exports a whole feed in one or two runs**: an opt-in Fast Batch toggle that skips per-post thread expansion — the step that trips X's rate limit and caps a normal run at ~150 posts — raising the per-run budget to ~3000 posts. Threads export as their first post only; quotes, media, polls and long-post text still come through, and X Articles are still fetched in full. Posts exported this way count as done, so use **Reset history** to re-export them with full threads later.
- **Fast Batch fetch modes — Recent / Resume / Date range**: a mode switch for Fast Batch. *Recent* starts from the top of your feed (newly-added items). *Resume* continues from where the last Resume run stopped, so a large feed (thousands of bookmarks) is backfilled across sessions instead of re-scanning already-exported items from the top each run — and switching to Resume after several Recent rounds pages straight past everything Recent already exported to reach fresh posts in one run. *Date range* (its inputs appear only when selected) exports only posts tweeted within a chosen window; it scans deep from the top and **continues across runs** on its own cursor (so even a very large feed is covered in a few runs), skipping what you've already exported but deliberately **not** moving the Resume position — so you can grab a specific month mid-backfill without losing your place. All three share one export history; **Reset history** clears it and both cursors.

### Changed

- **Single export unified into a format picker with Download and Copy**: instead of a Markdown-only Download/Copy pair plus a separate download-only row for the other formats, single export now has one picker — `.md` in the center with `.html`, `.json`, `.txt` and `.csv` around it — and a Download and a Copy button that act on whichever format is selected. Copy now works for every format (previously Markdown only), and your selected format is remembered between sessions. Export .pdf and Add to Obsidian are unchanged.
- **Batch engine picked with one Manual · Auto · Super selector**: the export engine is now chosen from a single segmented control with an always-on caption explaining each — instead of separate Fast Batch and Super Fast on/off toggles. *Manual* is the standard page-scroll export (works on every source). *Auto* and *Super* fetch through your logged-in X session (no API key, nothing leaves your browser) and cover Bookmarks / Profile / Likes; picking one greys the tabs it can't do. *Super* trades full threads for volume. The caption spells out the scroll-mode and quality trade-off, so the old info tooltips are gone.
- **Super Fast streams downloads while it fetches**: in Super Fast mode (separate-files output), each post is now saved the moment the feed returns it, overlapping its download with the rest of the crawl, instead of collecting the whole feed and then firing every download in one burst at the end. The download load spreads across the run — so Chrome's downloads bar trickles rather than machine-gunning a few thousand files at once — and the export finishes a little sooner. Runs with thread expansion, articles, or combined output are unchanged.
- **Fast Batch progress drops the fill bar for a live count**: Fast and Super Fast runs no longer show a progress bar — it could only fake a fraction, since collection is open-ended and Super Fast streams writes in parallel with no known total. The running count (posts fetched / skipped, then files written), the step lights, and the Stop button stay. Standard Batch keeps its bar, where the total is known upfront and writes are sequential.
- **Fast Batch completes earlier items by ID**: posts a previous rate-limited run left incomplete are now finished with a direct fetch by their id at the start of the next run — independent of where the feed is paginated — so they complete in either Recent or Resume mode instead of relying on re-encountering them in the feed.
- **Fast Batch runs sized to the expansion budget**: a Fast Batch run now collects 150 posts (down from 200) to match how many thread/article expansions X allows before rate-limiting — so a run finishes everything it collects instead of leaving ~50 behind each time, which otherwise piled up run after run. Standard Batch is unchanged.

### Fixed

- **Export settings remembers whether you folded it, per mode**: the Export settings group now stays collapsed or expanded the way you last left it in Single and in Batch, instead of snapping back to expanded-in-Single / collapsed-in-Batch every time you switch modes or reopen the popup. Those remain the defaults on a fresh install; your own fold just sticks now.
- **Chrome stays responsive while a batch writes thousands of files**: batch downloads were all fired at once, so a large export (e.g. a Super Fast run) janked the whole browser — downloads UI, history and disk writes all landed together — until the queue drained. Writes now keep at most 8 downloads in flight so disk speed sets the pace: the write phase takes a little longer, but Chrome stays usable and the progress bar tracks files actually written.
- **Reset buttons no longer flicker after a large export**: the popup refreshed the Reset queue / Reset history buttons by greying them first and re-enabling after an async storage read; right after a big export — while Chrome is still writing hundreds of downloaded files — that read is slow enough for the greyed state to paint every second, so the buttons blinked until the writes drained. Each refresh now assigns the buttons their final state exactly once.
- **Fast Batch no longer re-exports edited or re-rooted posts every run**: some posts (edited tweets, and thread replies that re-root to the thread's first tweet on expansion) end up with a different canonical id than the one the bookmarks feed lists, so the dedup history — which only stored the canonical id — never matched them again and they re-exported on every run. Fast Batch now remembers both ids, so these posts are correctly skipped once exported.

---

## [2.5.1] - 2026-07-11

### Fixed

- **Fast Batch separates incomplete exports**: when X rate-limits a run mid-expansion, posts whose thread or article couldn't be fully fetched are now saved into an `_incomplete_rerun_to_complete/` subfolder — and kept out of the combined file and `data.json` — instead of sitting alongside complete exports where you couldn't tell them apart. They stay un-tracked so re-running Fast Batch a few minutes later completes them.
- **Fast Batch retries incomplete posts first**: the next run now expands the posts a previous rate-limited run left incomplete before any fresh ones, so the stable bookmark order can't keep postponing the same tail of posts run after run.

---

## [2.5.0] - 2026-06-17

### Added

- **Firefox extension build**: added a Firefox MV3 build target and package command (`npm run build:firefox`, `npm run package:firefox`) that emits `dist-firefox/` with a Gecko-compatible manifest, background script fallback, and native toolbar theme icons.

---

## [2.4.0] - 2026-06-15

### Added

- **Fast Batch step lights**: a small Page → Tweet → Fetch → Expand indicator shows, before you export, whether the page's feed and a tweet have been captured (green/red), then lights up the live phase during a run — so you know what (if anything) to do first.
- **Include reposts toggle**: by default a profile batch exports only the owner's own posts (both Standard and Fast); turn this on to include their reposts too.
- **Date-range filter for Fast Batch**: limit an export to posts within a date range (e.g. a single month). Out-of-range posts are skipped without being fetched in full, so you spend X's per-session quota only on the posts you want and can reach older ones without getting rate-limited.
- **Fast Batch now works on Profiles and Likes**: not just Bookmarks — export a profile's own posts (reposts skipped) or your liked posts through your X session at the same ~10× speed. Selection stays Standard-only (its tab is disabled while Fast is on).
- **Reset queue**: empties the posts gathered so far and restarts collecting from wherever you've scrolled to, so you can begin a batch at a specific post instead of always from the top.
- **Timeline batch source**: a new **Timeline** tab exports the posts loaded in your home feed (`x.com/home`), the same way Bookmarks/Profile/Likes do. Standard only — its tab is disabled while Fast is on (the home feed isn't paginated the way Fast needs).
- **More right-click export formats**: the X right-click menu can now export a single post directly as **txt**, **HTML**, **JSON**, or **CSV** (download), plus **Copy tweet as txt** to put plain text on the clipboard — the same formats as the popup, without opening it.

### Changed

- **Right-click menu reorganized**: three groups — PDF / Obsidian, the Markdown actions, then the other file formats — and renamed **Save tweet as PDF → Export tweet as PDF** and **Save tweet as Markdown → Download tweet as Markdown**.
- **Open Bookmarks / Timeline from their tab when off-page**: When you're not on the right page, the **Bookmarks** and **Timeline** tabs now show an **Open Bookmarks / Open Timeline** button that takes you there (instead of a disabled button) — then scroll and export.

---

## [2.3.0] - 2026-06-14

### Added

- **Fast Batch (beta)**: an opt-in second batch mode that exports your **bookmarks** far faster by fetching them directly through your already-logged-in X session instead of opening and rendering each post in a tab. It expands self-threads and full X Articles, and is careful with your account: it spreads requests out and **stops politely if X rate-limits you** (re-run a few minutes later and it picks up only what's left). Standard Batch stays the default and is unchanged — Fast Batch is off until you flip the red toggle, which asks for a one-time, X.com-only permission. Nothing leaves your browser: no API keys, no server, no password. (Bookmarks only for now.)

### Changed

- **Faster batch export**: the politeness gap between posts dropped from 2–4 s to ~0.6–1.2 s, and the per-post thread/media hydration now settles adaptively — it proceeds the instant content mounts instead of always waiting a fixed delay, while keeping the same upper bound so slow-loading threads are never truncated. Together these noticeably cut batch wall-clock. To keep the tighter pace safe, a batch now **auto-pauses** when it hits a login or rate-limit wall, or after several failures in a row — the popup shows why, and Resume picks up where it left off.

---

## [2.2.0] - 2026-06-13

### Added

- **Likes as a batch source**: export the posts you've liked from your Likes page — the fourth batch source alongside Bookmarks, Profile, and Selection.
- **Batch export formats**: batch jobs can now be saved as **Markdown**, **HTML**, **JSON**, **TXT**, or **CSV** (PDF isn't batchable), chosen from a **Format** dropdown in the batch Export settings.
- **More single-export formats** (issue #54): alongside Markdown and PDF, a single post can now be saved as **HTML** (a styled, self-contained file), **JSON** (the raw structured document), **TXT** (plain text, markup stripped), or **CSV** (your selected Default/Obsidian frontmatter fields as columns, plus a `text` column with the post body). The buttons live under a collapsible **More formats** row in the popup.
- **Web Store review prompt**: after 30 exports (files, not Copy), the popup shows a one-time, dismissible banner inviting a Chrome Web Store review. "Maybe later" snoozes it once; "Rate" or dismissing it never shows it again.

### Changed

- **Batch output — Separate / Both / Combined**: a tri-state control replaces the old "Export also as one file" toggle — write per-post files, a single combined file, or both. CSV is always one combined file (one row per post).
- **Batch source tabs are now icons**: Bookmarks, Profile, Likes, and Selection each show their icon (name on hover) so all four fit the strip cleanly.
- **Batch export marked Beta** in the popup while it's still being tuned.
- **Settings adapt to the chosen batch format**: in Batch mode, options a format can't use are greyed out (Save images / engagement stats for CSV/TXT/JSON). And **CSV now honors Include metadata** — with it off, CSV keeps only the `date`, source URL, and post `text` columns (mirroring the Markdown footer), instead of always emitting the full frontmatter columns.

### Fixed

- **Toolbar icon in dark mode**: the toolbar icon now switches to a light-slash variant when the OS is in dark mode, so it no longer disappears against a dark Chrome toolbar.

---

## [2.1.0] - 2026-06-12

### Added

- **Batch export**: Export many posts at once from three sources, picked via a **Bookmarks | Profile | Selection** tab strip in the popup — your Bookmarks page, a profile's own posts (reposts skipped), or a manual **Selection** of individual tweets ticked with checkboxes on any x.com timeline. The job runs in the background, one at a time, so the popup can be closed and reopened without losing progress; a live progress bar offers **pause / resume / stop**. A dedup ledger remembers what was already exported, so re-running a batch only grabs new items — **Reset dedup** clears that memory. An optional **Export also as one file** digest additionally writes every exported post into a single `x-compilation-<date>` file in the batch folder.
- **Add to a running batch**: While a job runs, scrolling the page in more posts now lets you append them to that job's queue (same source only) instead of waiting for it to finish or stopping and restarting.

### Changed

- **Popup split into Single / Batch tabs**: Reorganized into a **Single export | Batch export** tabbed layout, with player-style batch controls (pause/resume/stop in front of the progress bar) and a clearer Export settings panel.
- **Selection bar made easier to spot**: Larger and easier to spot, with a slide-up entrance and a "Tap tweets to select" hint.

---

## [2.0.4] - 2026-06-11

### Changed

- **Relicensed to PolyForm Noncommercial**: Relicensed from MIT to the [PolyForm Noncommercial License 1.0.0](LICENSE) — free for noncommercial use, paid license required for commercial use; contributor terms updated to match. Forward-only: prior releases remain under MIT.
- **Internal restructuring (no behavior change)**: Consolidated the user-settings shape into a single shared module so the popup, content script, and PDF flow can no longer drift apart, split the popup script into focused modules (DOM references, settings view, export actions, reusable widgets), and split the DOM→AST extractor into per-concern modules (inline, cards, media, poll, quote, tweet, article). Reduces the chance of regressions when adding a setting or an export target. Also enabled stricter TypeScript checks (`noUnusedLocals` / `noUnusedParameters`).

### Fixed

- **Frontmatter field selection in inline-button, context-menu, and PDF exports**: These flows now apply the same default-merged frontmatter field map as the popup, so a partial field selection saved by an older version no longer drops newly-added fields. Default selections are unaffected.

---

## [2.0.3] - 2026-06-07

### Added

- **Date in Article PDF exports**: Formatted publication date next to the author handle in the article byline.

### Changed

- **PDF action renamed to "Export .pdf"**: Rename the popup action from **Download .pdf** to **Export .pdf** and add a tooltip that describes the generated PDF export flow.

### Fixed

- **Article PDF engagement stats overwrite fixed**:
  - Forward PDF rendering options to the article layout renderer and conditionally render engagement metrics below the title/banner when enabled.
  - Fix an issue where the redundant `options.includeMetadata` override in `extract()` caused engagement stats to be overwritten with `undefined`.
  - Add test coverage for the article engagement rendering toggle.
- **Captioned X Article images restored after AST refactor**: Restore Markdown image extraction for X Article media blocks that include captions, preventing `/article/.../media/...` links from replacing the underlying `pbs.twimg.com` image URLs.
- **Embedded tweets in X Articles preserved**: Preserve `simpleTweet` embeds as quoted tweet cards with author, text, and media instead of collapsing them to avatar images. (#50)

---

## [2.0.2] - 2026-06-06

### Fixed

- **PDF Export respect Engagement toggle** (#46): Engagement metrics are now stripped from the PDF export when the *Engagement* toggle is turned off.
- **Thread engagement stats repositioned** (#47): For threads, the engagement stats line in Markdown is now placed right after the first tweet (before the separator) instead of after the last tweet.

---

## [2.0.1] - 2026-06-05

### Fixed

- **Tooltip opacity on disabled options** (#38): Decoupled the opacity styles so that tooltips on disabled / greyed-out options (like *Inline button copies instead*) remain fully opaque and readable.

---

## [2.0.0] - 2026-06-05

### Changed

- **Rebrand to XClipper**: The extension is renamed from *tweet2md* to *XClipper* across the toolbar icon, popup wordmark, context-menu label, and Chrome Web Store listing. The new icon — a paperclip with a stylized X — replaces the markdown-arrow logo. Chrome Web Store titles across all 12 locales now lead with "X / Twitter Web Clipper" plus each locale's natural save verb, the PDF format, and a "Free, no API" trust signal.
- **Inline button defaults to off for new installs**: New installs no longer inject the per-tweet action-bar download button by default, reducing the chance of layout conflicts with other X extensions. Existing v1.9.0 users keep their stored choice; flip it in Settings → *Show inline button on tweets*.

### Changed

- **Settings carry over automatically from v1.9.0**: Preferences saved under the previous `tweet2md_settings` storage key are copied to the new `xclipper_settings` key on first run after the update. Subfolder, filename template, Obsidian vault, frontmatter selections, and every toggle state come across transparently — no reconfiguration needed.

---

## [1.9.0] - 2026-06-04

### Added

- **Content AST Architecture**: Refactored the core extraction pipeline from a direct DOM-to-Markdown translation (via Turndown) to a typed, JSON-serializable Content AST (Abstract Syntax Tree) as the single source of truth (`DOM → AST → MD/PDF`). This decouples content parsing from rendering, enabling clean support for multiple formats (Markdown, PDF) and preserving complex, platform-specific semantics like nested quote-tweets, polls, link cards, and threads.
- **PDF export**: New **Download .pdf** button next to **Add to Obsidian**. Opens a print-preview tab where you save the tweet / thread / article as a PDF via the browser's native print dialog. Text is selectable, links are clickable, and emoji and non-ASCII glyphs render correctly.
- **X Article quote cards**: Tweets that quote one of X's long-form Articles now appear as `📝` card blocks (banner + title + description) in Markdown and PDF.

### Changed

- **Popup: PDF + Obsidian share a row**: **Download .pdf** and **Add to Obsidian** share one row at full label width across all locales.

### Fixed

- **Thread engagement stats from the wrong tweet** (#40): Stats now correctly reflect the first tweet of the thread.
- **Frontmatter field picker in RTL locales**: YAML keys (`author`, `created`, …) are code identifiers — they now stay LTR for readability. Toggle on/off direction is also unified everywhere (ON = right) regardless of text direction.

---

## [1.8.0] - 2026-06-02

### Added

- **Customizable tags in Obsidian-friendly frontmatter**: New **Tags** field in Settings → Obsidian (comma-separated, supports the same placeholders as the filename template). Type `{` to open a placeholder autocomplete; a **Reset** button restores the default `clippings, x, {type}`. The field greys out when Obsidian-friendly frontmatter or the `tags` YAML entry is disabled. (#35)

### Changed

- **Obsidian row redesign**: The *Add to Obsidian* button no longer shares its row with a hint paragraph that clipped its label in some locales (e.g. German, Russian). The button is centered at ~62.5% width and the hint moved into a ⓘ tooltip on the right. The tooltip now also nudges toward Settings: *Configure vault, subfolder, and frontmatter fields in Settings. Use the 'Download .md' button for long threads or images.* Translated across all 12 locales. (#33)
- **"Download .md" hint wording**: The reference to the Download button is now wrapped in quotes — single quotes for most languages, 「…」 for ja and zh_CN — so it's unambiguously read as a button label, not a separate tool. pt_BR / hi / ja hints also realigned to match their actual button labels. (#33)
- **"Activate all" button no longer wraps**: More horizontal padding and `nowrap` so the label has room and never wraps in long-translation locales. (#33)

### Fixed

- **Right-to-left layout (Arabic, Persian)**: The popup now sets `<html dir>` and `<html lang>` from the active UI locale, so bidi text (e.g. *Markdown* in an Arabic sentence) flows in the correct position. Layout, gear icon, footer version, tooltips, and toggle knobs all mirror via CSS logical properties. (#34)

## [1.7.0] - 2026-05-30

### Added

- **Single-Tweet Export**: New **Copy just this tweet (no thread)** context-menu item, plus Shift- or Alt-clicking the inline button, exports only the focused tweet instead of the whole thread. Default behaviour is unchanged.
- **Three new UI languages**: Hindi, Italian, and Russian — bringing the popup UI to 12 supported locales.
- **Footer version link**: The popup footer version (e.g. `v1.7.0`) now links to this changelog on GitHub.

### Fixed

- **Polls now captured**: Tweet polls are now captured — choices, result percentages once voted, and the vote total/status line. Previously they were dropped entirely. (#28)
- **Translation gaps filled**: Corrected a stale tooltip in 7 locales (the **Close the tab after export** option still described old behaviour), filled in 5 Frontmatter fields strings missing since 1.6.1 across the existing non-English locales, and polished hi/it/ru/fr wording per native review.
- **Thread completeness on deep-link permalinks**: Opening a mid-thread reply (e.g. the 10th tweet in a chain) now walks up to the thread root before exporting, so all parent tweets are captured. Tombstone articles (deleted or hidden parents) are skipped instead of terminating the walk. (#22)

## [1.6.1] - 2026-05-21

### Added

- **Filename Template**: New **Downloads** setting with placeholders (`{date}`, `{datetime}`, `{handle}`, `{author}`, `{id}`, `{slug}`, `{type}`) and a live preview in Settings. Filesystem-invalid characters are stripped; capped at 120 chars. Leave blank to keep the previous defaults. (#24)
- **Frontmatter Field Picker**: New **Frontmatter fields** section in Settings — per-field toggles to include/omit each YAML entry. Selections are saved separately for the default and Obsidian-friendly schemas, with an **Activate all** button per mode. The picker greys out when **Include metadata** is off, and the two toggles auto-keep each other in sync. (#25)
- **Version in Footer**: Popup footer shows the installed extension version (e.g. `v1.6.1`) so it's obvious what build is running.

### Changed

- **Collapsible Settings Sections**: The four Settings groups are now each collapsible, with Downloads + Obsidian open by default and a cap of two expanded at once. Opening Frontmatter fields auto-opens Obsidian (whose toggle picks the Frontmatter mode); the last layout is persisted.
- **Settings hint moved to a tooltip**: The "Hover over labels for more info" hint moved to a small ⓘ tooltip icon top-right so long translations don't crowd the topbar. The popup footer is hidden in the Settings view.
- **Instant CSS Tooltips**: All label/button tooltips migrated from native `title=` to a unified CSS pattern that stays inside the popup window, with consistent 500ms-delay behaviour.
- **Toolbar icon background made transparent**: Icons (16/32/48/128) now have a transparent background — no white square frame in dark mode. Rim cleaned via color-to-alpha so there's no antialiasing halo either.

## [1.6.0] - 2026-05-18

### Added

- **Downloads Subfolder**: New **Downloads** setting that places exported Markdown and images inside a subfolder of your Downloads folder. Leave blank for the previous behaviour. (#17)
- **Obsidian Vault Subfolder**: New **Obsidian** setting that creates the note inside a vault subfolder (e.g. `Tweets` or `Inbox/Tweets`). Leave blank to keep notes at the vault root. (#18)

### Changed

- **Extension renamed for Web Store search**: Renamed to *X Threads Articles to Markdown or Obsidian* across all 9 locales for better Chrome Web Store search match. `short_name` remains `tweet2md`.

### Fixed

- **Obsidian handoff vs. close-after-export**: The new-tab auto-close used to fire before Chrome's "Open Obsidian.app?" prompt and dropped the handoff. The auto-close now skips the Obsidian action; download/copy still respect it. (#16)

## [1.5.1] - 2026-05-16

### Security

- **Hostname Sanitization**: Replaced substring-based host checks with a `hostMatches` helper that compares parsed hostnames exactly. Closes 9 CodeQL `js/incomplete-url-substring-sanitization` alerts and tightens the popup's x.com gate.

### Changed

- **Extension description now mentions Obsidian**: The Web Store description now mentions the Obsidian handoff. Updated across all 9 locales.

## [1.5.0] - 2026-05-15

### Added

- **Add to Obsidian**: One-click handoff via the `obsidian://new` URI scheme with the rendered Markdown prefilled. Local — no network call. Forces Obsidian-friendly frontmatter; images stay as remote URLs.
- **Obsidian-friendly Frontmatter**: Optional export schema with wikilinked author handles (`[[@username]]`), synthesized title, `published`/`created` dates, prose `description`, and `tags: [clippings, x, <type>]`. Toggle off = identical to the previous schema.
- **Obsidian Vault Setting**: Optional vault name in Settings; included in the deeplink so notes land in a specific vault. Blank = Obsidian picks the last-used vault.
- **Link cards now captured**: External link previews in tweets are now captured (title, source domain, Open Graph image — kept as a remote URL).
- **Multi-View Popup**: A gear icon at the top-right slides over to a dedicated settings view, separating per-export controls from set-once configuration.

### Changed

- **Grouped Settings**: Inline-button / context-menu toggles and Obsidian settings moved into the settings view; the main view focuses on Download / Copy / Add to Obsidian and per-export toggles.
- **Popup layout reorganized**: Download/Copy split into a half-width grid on top, Export options card below, and a half-width Obsidian button paired with its hint paragraph.

## [1.4.1] - 2026-05-12

### Added

- **Promoted Tweet Skipping**: Thread extraction recognises locale-aware "Ad" / "Promoted" labels and skips them, so a mid-thread ad no longer cuts collection short. (thanks @BigCactusLabs, #7)
- **K/M/B Engagement Counts**: Compact metrics like `1.5K likes` or `2M views` are now parsed instead of dropped. (thanks @BigCactusLabs, #7)

### Changed

- **Quoted-Tweet Media Order**: A tweet's own media now renders before the quoted block, matching X's visual order. Quoted media stays nested inside the blockquote.

### Fixed

- **Duplicate Video Poster**: Deduplicated cases where X hydrated both a poster `<img>` and a `<video>` for the same clip. (thanks @BigCactusLabs, #7)

### Changed

- **Contributing Guide**: Added `CONTRIBUTING.md` covering snapshot-test discipline and fixture capture.
- **CI Pipeline**: GitHub Actions CI for tests and build. (thanks @BigCactusLabs, #8)

## [1.4.0] - 2026-05-11

### Added

- **In-Place Extraction**: Triggering the inline button or context menu on a tweet's permalink page now extracts in the current tab instead of opening a duplicate. The auto-close toggle never closes your active tab.
- **In-Page Toast**: Brief top-center *Copied!* / *Downloaded!* confirmation for in-place extractions, localized in all 9 languages.
- **Show Inline Button toggle**: Hide the inline icon if it conflicts visually with another extension. Takes effect live, no reload.
- **Show Engagement Stats Inline toggle**: Optional X-style stats row in the Markdown (`💬 284 · 🔁 1.5K · ❤️ 8K · 🔖 253 · 👁 100K`), independent of YAML frontmatter.
- **Grouped Settings**: Popup options split into *Export* and *Inline button & context menu* sections so 6 toggles stay scannable.

### Security

- **Download Sender Validation**: Background download handler now validates message sender — only x.com content scripts and trusted extension pages can trigger downloads. (contributed by [@BigCactusLabs], #6)
- **Image Host Allowlist**: Local image downloads restricted to known X media hosts; everything else stays as remote Markdown links.
- **Path Sanitization**: Filename/path sanitization strengthened — drops `..` and absolute paths, normalizes unicode before download.

### Changed

- **Inline Button Visual Match**: Icon redesigned with X's solid-fill style and now mirrors the sibling action-bar icon's exact size and color across every X surface (timeline, focused tweet, light, dark).
- **Cleaner Context Menu**: Save / Copy items nest under an explicit "tweet2md" parent label instead of Chrome's auto-grouped full extension name.
- **Toast Position**: Top-center with a 2-second hold so it's harder to miss.
- **"Close tab" wording clarified**: "Close tab after export" → "Close the new tab after export" — clearer that only the tweet2md-opened tab closes.
- **Internal Refactor**: `content.ts` split into focused modules; the "copy never downloads images" rule consolidated into one helper. No behavior change.

### Fixed

- **SVG glyphs rendered as full images**: All `.svg` images on X (incl. the Iran flag) are now treated as glyphs and resolve to their alt-text character.
- **Tests on Fresh Checkouts**: Suite runs cleanly without any local HTML/MD fixtures captured yet.

## [1.3.0] - 2026-05-09

### Added

- **Inline Save Button**: Download icon next to share on every tweet's action bar — one click opens the permalink in a new tab and exports automatically. Long-form articles get one at the top.
- **Right-Click Context Menu**: Right-click any tweet (body, image, or timestamp) and pick **Save tweet as Markdown** or **Copy tweet as Markdown**. Works on timeline, profile, and search pages.
- **Two New Toggles**: *Close tab after export* and *Inline button copies instead*.
- **Author Attribution on Quoted Tweets**: Quoted blocks now lead with the original author's name and handle.
- **Automated Test Suite**: Vitest + JSDOM snapshot tests against saved HTML fixtures (article, tweet, quoted, thread) lock the extractor against regressions.

### Fixed

- **Article Image Extraction**: Body images extract reliably even from inline-button / context-menu triggers where hydration used to race the extractor.
- **Right-Click on Permalink Pages**: Fixed cases where right-clicking an article containing a quoted tweet opened the *quoted* tweet instead of the page's main one.
- **Article List Continuation**: Following paragraphs no longer get folded into the previous list item.
- **Copy vs. Save Image Settings**: Copy-to-clipboard always emits absolute image URLs, even when "Save images locally" is on.
- **Orphaned Script Errors**: Inline-button injector now disconnects cleanly when the extension reloads — no more "Extension context invalidated" console noise.

### Changed

- **contextMenus permission added**: New `contextMenus` permission for the right-click menu. No data collection, telemetry, or network calls — see [PRIVACY.md](PRIVACY.md).
- **Localization for new settings & menu**: Translations for the new settings and context-menu items added across all 9 languages.

## [1.2.1] - 2026-04-19

### Added

- **Web Store Assets**: Added promotional web store assets to the project repository.

### Changed

- **Popup hint relocated to header**: Relocated the instruction hint to the header and updated the footer to include a direct link to the GitHub repository for issues and suggestions.
- **Localization polished across 9 languages**: Polished translations across 9 supported languages to ensure better native phrasing.
- **Manifest metadata updated**: Updated extension metadata and localized descriptions for Web Store consistency.

## [1.2.0] - 2026-04-01

### Added

- **Copy to Clipboard**: Added a "Copy .md" button to the popup to copy generated markdown directly to your clipboard instead of downloading.
- **Multi-Language UI**: Popup interface now available in 9 languages — English, Spanish, German, French, Japanese, Portuguese (Brazil), Chinese (Simplified), Arabic, and Persian. The UI automatically matches your browser's language. Content extraction works on any language regardless of UI translation.
- **Dynamic Theming**: Added light and dark mode support to the popup UI, automatically respecting your system preferences.

### Fixed

- **Markdown bold/italic whitespace fix**: Fixed a bug causing improper bold and italic rendering when text nodes contained trailing or leading whitespaces.

## [1.1.0] - 2026-03-22

### Added

- **Local Image Downloads**: Added a popup option to download all attached images locally into a subfolder next to the markdown file. The generated markdown automatically updates `![alt]` tags to reference the new local paths.
- **Tweet Metadata**: Added a toggle to include engagement metrics (likes, reposts, replies, bookmarks, views) as YAML frontmatter at the top of the generated markdown file.
- **Settings Persistence**: Popup toggles now remember your preferences between sessions.

### Changed

- **Quote Tweet Extraction**: Refined extraction logic to accurately differentiate between main tweet text and quoted tweet text, preventing messy or duplicated text in the output.
- **Popup toggle switches**: Replaced basic checkboxes with modern, animated toggle switches with SVGs.
- **Path Sanitization**: Better handling of invalid characters in generated markdown and image filenames.

## [1.0.0] - 2026-02-15

### Added

- **Core Extraction**: Tweets, threads, and X Articles/Notes.
- **DOM Cleaning**: Strips follow buttons, engagement bars, and unwanted navigation automatically.
- **Markdown Conversion**: Turndown.js integration with custom rules for inline links, emojis, and @mentions.
