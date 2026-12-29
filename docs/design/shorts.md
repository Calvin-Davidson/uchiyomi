# Uchiyomi Shorts: design proposal

Written 2026-12-29 against v0.116.1. **Step 1, collecting, is built** (`bff/src/lib/shorts/`, `bff/src/routes/shorts.ts`);
steps 2 to 4 are not. The four decisions at the end are made.

## The approach

- **A short is an ordinary series in a managed library called `shorts`.** Its files live under `<downloads>/.shorts/`.
  Downloading, indexing, page images, removing files and moving between libraries already work on series, so Shorts uses
  them as they are.
- **One clause in `visible()` keeps that library out of every existing screen**: Home, Library, search, Updates, OPDS,
  the Komga API, Health, the update sweep and the nightly repair all go through it.
- **New tables hold only what is new**: the catalogue of discovered titles, groups, each person's interactions, and how
  far discovery has got. Who read what is recorded there and nowhere else, so no statistic, tracker or cleanup job ever
  meets a short, and removing its files takes nobody's history along.
- **Discovery stores facts, groups are filters over them.** Chapters, pages, tags and language are measured once per
  title. Changing a group re-evaluates in SQL and asks no site again.
- **Collecting follows reading.** A group downloads only while its unread stock is below its buffer, and stops when
  nobody has opened it for two weeks.
- **`SHORTS=on` turns the feature on.** Without it there are no routes, no worker and no menu entry.

## What is reused

| Need | Existing piece |
|---|---|
| Content rows | `lib_series`, `lib_books`, `libraries` |
| Downloading | `downloadChapter` in `lib/downloader.ts`: per-source gate, pacing, 429 handling, free-space floor, atomic writes |
| Failing sources | `source_health`, `blockedNow`, `standingsOf`: a cooling or switched-off source is skipped, the others go on |
| Background worker | The shape of `lib/archive.ts`: one tick, a slot per source, stands aside for sweeps and repairs |
| Indexing | `persistScan(folder)`, several folders per pass. Full scans never enter `.shorts`, because `SKIP_DIR` skips dot folders |
| "Do we have this already?" | The library's own source and series id. Not `heldFor`: it also goes by name, and one-shots share names |
| Page images | `serveLibBookPage` with `?fit=`, and the disk image cache |
| Removing files | Remove, Delete files and Forget (`lib/libraryAdmin.ts`), as an admin would by hand |
| Add to library | `resolveAddScope`, `renameSeriesFolder` |
| 18+ and age limits | `sourceAllowedFor`, `sourceBrowsableFor`, `adultGenreSql` |
| Who may use Shorts | Library grants (`user_libraries`): a member limited to certain libraries needs the `shorts` one too |
| Gestures, page sizing, retry | `readerGesture.ts`, `readerFit.ts`, `readerAuto.ts`, `ReaderImg` |

## What stands in the way

1. **MangaDex one-shots were dropped** (fixed in step 1). `feedFor` skipped every chapter without a number, and most
   one-shots have none: of 18 much-followed English ones, 11 listed nothing. A list with no number anywhere is now one
   chapter. It also makes them addable from Discover. MangaDex has 11,903 English titles tagged Oneshot (safe and
   suggestive ratings).
2. **Only MangaDex reports page counts up front.** Extensions know a count once the chapter's page list has been fetched,
   and sites added by URL never state one. For those, measuring means opening each chapter's page list.
3. **No source can filter by tag or length.** `latest` and `popular` are the only listings. Step 1 adds one optional
   adapter method, `oneshots(order, page)`, which MangaDex has. A webtoon site has almost nothing that qualifies: a group
   on one opens 60 titles, finds nothing, and says `barren`. The editor should say so up front.
4. **Some queries skip the visibility rule.** They name the `shorts` library themselves: page hashing, KOReader hashes,
   leading-zero renames, Verify chapter files, the removed-series list, the library lists, and the routes that file a
   series in a library or change one. The admin routes also refuse the id of a short's series outright
   (`lib/privateAdmin.ts`). The add path still has to learn to promote a short instead of downloading it again (step 4).
5. **Preloading cannot rely on the HTTP cache.** An account with any private library content gets `no-store` on every
   response, and the service worker keeps 1,000 images, which Shorts would push the library's covers out of. Upcoming
   pages are therefore mounted off screen, and `/img/shorts/` and `/api/shorts` bypass the service worker.
6. **The iPhone app's native menu has a fixed list of destinations** and rejects the whole menu if it meets another.
   Shorts has to stay out of that message until an app release knows it. Until then it opens from Home there.
7. **Downgrading would expose shorts.** A build from before this feature does not know the `shorts` library is special and
   would list it, private groups' content included. `DELETE /api/admin/shorts` removes everything, the library too, and
   the release notes have to say to run it before going back.
8. **Umbrel has no place to set a variable**, so `SHORTS` cannot be turned on there. The other compose files and
   templates forward it.
9. **Existing repo checks apply.** Every route must be in `bff/openapi.yaml` and `docs/api.md`, and every string in the
   eight locale files. No new tests unless you ask.

## Data model

The tables, with every column explained, are in `bff/src/lib/shortsSchema.ts`. Everything is additive.

| Table | One row per | Holds |
|---|---|---|
| `short_groups`, `short_group_sources` | group | its settings and sources |
| `shorts` | title on a source | the catalogue: length, tags, language, state, and its library series while its files are here |
| `short_group_items` | group and title | what a group holds, or once let go (`released_at`), or keeps for good (`kept`) |
| `short_follows` | person and group | a favourited group |
| `short_views` | person and short | place, time, finished, favourite, hidden, disliked. The page is counted over the whole short |
| `short_walks` | source and listing | how far `newest` and `popular` have been read |

The limits are columns on `server_settings`. The `shorts` row in `libraries` is made when the feature starts, not by the
migration: a server that never turns Shorts on has nothing for an older release to trip over. Step 2 adds `short_feeds`,
step 3 a group's cover.

Timed with 300,000 titles, 20,000 of them downloaded, 200 groups and 60 readers with 4,000 shorts read each:

| Query | Time |
|---|---|
| How all 200 groups stand | 330 ms |
| One group picks a title | 5 ms; 70 ms when its tags match nothing on the source |
| Find the next title to open | 4 ms |
| A member's list of groups | 60 ms |

These run without Postgres' JIT (`store.ts` `quick`): it is on in the official images, and spent 2.4 s compiling a query
that takes 2 ms. The feed queries of step 2 will need the same.

## Discovery and downloading

One worker (`worker.ts`) looks once a minute, and again after every step. It works out how each group stands, lets it
take titles already known to fit, and gives each source that owes somebody something **one** step: the first of these that
finds work.

1. **Download** a title a group is waiting for, emptiest group first.
2. **Count** a title nobody has opened, stopping once it is longer than any group on that source allows. Raising a limit
   makes those worth opening again; nothing else does.
3. **Read a listing page**: page one of *newest* when the refresh interval has passed, further pages only while a group is
   short. Five pages in a row with nothing new ends a listing until its next refresh.

- **Stock** is the group's unread shorts: the owner's for a private group, and for a public one those of whoever of its
  readers of the last two weeks has the fewest left. At its buffer nothing is asked for.
- **Even shares.** Each source that can still give owes the group an equal part of its buffer. Otherwise whatever is
  known already fills a new group by itself, and a source it was made for is never asked.

| Source | Listing | Tags | Page count | Requests per title |
|---|---|---|---|---|
| MangaDex | One-shots by followers and by last upload | In the listing | In the chapter list | 1, plus 1 for one that is downloaded |
| Mihon extensions | Newest and popular | Sometimes, else one more request | Page list of each chapter | 2 to 3, plus 1 per extra chapter |
| Sites added by URL | Newest and popular | Detail page only | Page list of each chapter | 2 to 4, often through the Cloudflare solver |
| Source packs | Whichever of the three they have | Varies | Varies | Varies |

- **Unsupported filters.** A title whose source gives no tags never matches an included tag, and is not removed by an
  excluded one. The editor says which of the chosen sources cannot answer which filter.
- **Duplicates.** One row per title and source, however many groups hold it. A title the shared library already has is
  that series, and nothing is downloaded, unless some member may not open the library it is in. A group does not take a
  second title of the same name and about the same length, which is how one story from two sources looks.
- **Retries.** After 15 minutes, 1, 4 and 16 hours, then only when somebody refreshes a group. A refusal by the source
  (429, 403, down) is recorded where every job looks and is not charged to the title.
- **Bounds.** 500 titles opened per source and day; after 60 in a row that no group could use, 60 per half day. After five
  in a row that could not be counted, or not be downloaded, the source rests for an hour and its groups read `failing`.
- **Restarts and overlap.** All state is in the database. Work is claimed with `FOR UPDATE SKIP LOCKED` and a lease that
  expires, so two workers never take one title and a crash loses nothing.
- **Manners.** It waits for sweeps, repairs and the daily source check, and starts nothing on a source somebody else is
  downloading from.

## Feeds and recommendations

- **Paging.** For You, Discover and random groups are dealt in batches into `short_feeds`, and the cursor is that feed's
  id and position. New shorts only join later batches, so the order never shifts and going back always works.
  Favorites, History and dated orders page by their own date.
- **Candidates.** The newest 200 and a random 200 unseen, ready shorts the person may open, from the partial indexes
  above. No collection is loaded whole.
- **Score.** Freshness, plus the person's taste in tags, authors, sources and groups, plus a little chance. Taste is
  worked out from their last 500 interactions, so there is nothing to keep in step, and *Reset recommendations* only
  moves the date it counts from.
- **Signals.** Favorite and add to library weigh most, then finishing, then hide and dislike against. Leaving after three
  seconds with little read is a weak signal. Leaving sooner counts for nothing.
- **Variety.** Never two in a row by one author, at most three of any ten from one source when there are others, and one
  in six from outside the person's usual taste.
- **Seen is per short, not per group**, so a short read in one group does not come back through another. When nothing
  unseen is left, the ones seen longest ago return.
- **Read** means the last page was reached, most pages were shown, and enough time was spent for the page count.
  Preloading never counts.

Candidates, scoring and dealing are three modules; the scoring one is pure and can be replaced on its own.

## Privacy and permissions

Two questions decide whether someone may open a short, and both live in `access.ts`. Is it in a public group, one of their
own, or (decision 2) their favorites? And may they open the short itself: their age limit, and for one that is the
library's own series, the library's rules? The second is written; step 2 adds the first. Anything else is a 404, never a
403.

- **A private group never steers another.** What it has fetched is offered to other groups exactly as if it were not
  here. Put first for being free, it would fill the household's open groups with whatever one member had just collected.
- **Nor does it show in one.** A listing is read once for every group on its source, so when that happened, and what went
  wrong, would tell anyone who picks a source that somebody already collects from it. A group therefore has a time of its
  own (`short_group_sources.read_at`), and one that is not collecting reads neither error nor `idle`. One trace is left:
  a title that another group already had is readable the moment a group picks it, not a minute later. That is the price
  of downloading it only once.
- It covers feeds, groups, search, covers, pages, favorites and history alike.
- A linked library series always follows the library's own rules, so a public group cannot open a restricted library.
- Admins see a member's private groups as a count and a size, never by name. Collecting is not listed in the Downloads
  view nor written to its log, and only public groups reach the audit log.
- An account with an age limit below 18 is not told of a public group that takes 18+ titles.
- When an account is removed its private groups go with it; its public ones become the server's own.
- `shared` is accepted by the schema and refused by the routes until there is a screen to choose people.

## Storage

- Limits: total size, size and number per group, age, and days after reading. The existing free-space floor still holds.
- A group over its limit *releases* its oldest read shorts first. Files are deleted only when no group still holds the
  short and nobody has favorited it, added it to the library or marked it to keep.
- Deleting files leaves the title, its cover's address and everybody's history, and the short can be downloaded again.
- Deleting a group removes its associations only.

## Adding a short to the library

- **To a shared library**, the folder moves out of `.shorts` and the series changes library, taking its source and id from
  the `shorts` row. Everybody's place in it is written to `read_progress` from `short_views`, page by page into chapters.
  Cleanup no longer applies: the short is `linked` from then on.
- **To a private library**, it is copied (hard-linked where the disk allows), because the groups holding it still need
  the original.
- Adding a title from Discover that Shorts already holds does the same instead of downloading it twice.

## Screens

`/shorts/` is full screen, like the reader.

```
┌──────────────────────────────┐
│ ‹   For you ▾             ⋯  │   feed picker, more
│                              │
│                              │
│            page              │ ♥  favorite
│                              │ ＋ add to library
│                              │ ✓  mark read
│                              │ ⊘  hide
│                              │ ↗  share
│ Title                        │
│ Author · Source · Group      │   opens details
│ ▬▬▬▬▬▬▬────────────   7 / 18 │
└──────────────────────────────┘
```

| | Next / previous short | Next / previous page | Show or hide controls |
|---|---|---|---|
| Touch | Swipe up / down | Swipe sideways, or tap an edge | Tap the middle |
| Keyboard | ↓ / ↑ | → / ←, Space | C |
| Mouse | Wheel, one short a notch | Shift and wheel, or click an edge | Click the middle |

- Direction follows the series, or the person's own choice. Right to left turns the sideways keys and swipes round.
- Pinch or double-tap zooms. While zoomed, dragging pans and neither track moves.
- After the last page it waits for a swipe, or goes on by itself if the person turns that on.
- The previous, current and next shorts are mounted, with two pages either side of the current one. Requests for shorts
  scrolled past are aborted. Pages are asked for at the width the screen shows.

`/shorts/groups/` lists groups as cards: cover, name, visibility, sources, ready and unread counts, size, last refresh,
what is downloading, and any error. Each has edit, duplicate, delete, follow, pause, refresh, clear and activity. The
editor shows a preview of matching titles before anything is downloaded.

Opening Shorts with no groups shows one screen: languages, a few moods, and *Start*, which makes the first group.
Admin → Settings gets a Shorts page for limits and permissions.

## Routes

Built, and described in `docs/api.md`: the groups (list, make, read, change, delete, duplicate, refresh, clear, follow) and
the admin's limits, pause and Remove all. Still to come:

```
GET    /api/shorts/feed                    GET    /api/shorts/:id
PUT    /api/shorts/:id/view                PUT    /api/shorts/:id/mark
POST   /api/shorts/:id/library             DELETE /api/shorts/history
DELETE /api/shorts/history/:id             POST   /api/shorts/reset
GET    /api/shorts/groups/:id/activity     POST   /api/shorts/groups/preview
PUT    /api/shorts/groups/:id/cover
GET    /img/shorts/:id/page/:n             GET    /img/shorts/:id/cover
```

## Build order

1. **Collecting.** Built.
2. **Reading.** Feeds, view tracking, the `/shorts/` screen and the menu entry. To remember:
   - opening a feed moves `short_groups.opened_at`, or groups fall asleep after two weeks;
   - the image route takes a short out of use when its file is missing (a restored backup, a folder removed by hand),
     since Verify chapter files leaves shorts alone;
   - `/auth/me` tells the web whether to show the entry.
3. **Managing.** The groups screen, preview, activity, covers, first run, and the admin page, which also has to offer the
   `shorts` library when a member is limited to certain ones.
4. **Joining up.** Add to library, tuning of recommendations, documentation and translations.

## Defaults

- `SHORTS` is off unless set, so no upgrade starts downloading by itself.
- Members who may download can make private groups. Making one public needs an admin, or a permission an admin gives.
- 20 GB in total, 5 GB and 5 groups per member, 300 downloads a day.
- 18+ titles are left out of a group until its owner allows them.
- Shorts needs the built-in library; it is unavailable with `LIBRARY_BACKEND=komga`.

## Decided, 2026-12-29

1. **On a phone Shorts takes Search's place** in the bottom bar while `SHORTS` is on, with search moving to a key at the
   top of Home. The bar already has six entries; a seventh leaves about 45 px each on a 360 px phone, too little for
   labels like *Bibliothek* or *Обзор источников*. The Library has its own search box.
2. **A favorite outlives its group.** When a public group turns private or is deleted, the person who saved a short from
   it can still read that one short, and nothing else about the group stays visible.
3. **Reading shorts does not count as reading.** Thirty one-shots an evening would swamp streaks, Wrapped, badges and the
   household board. Shorts keeps its own history, and nothing goes to trackers.
4. **Long webtoon strips are allowed.** The page scrolls inside the short, and a swipe at its end moves on.
