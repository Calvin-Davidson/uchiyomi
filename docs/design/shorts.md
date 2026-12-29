# Uchiyomi Shorts: design proposal

Written 2026-12-29 against v0.116.1. **Steps 1 to 3, collecting, reading and managing, are built** (`bff/src/lib/shorts/`,
`bff/src/routes/shorts.ts`, `web/app/shorts/`, `web/components/Short*.tsx`); step 4 is not. The four decisions at the end
are made.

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
   on one opens 60 titles, finds nothing, and says `barren`. The editor says so beforehand, and the group's page afterwards:
   how many titles were opened on each source, and how many of them fit.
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
| `short_groups`, `short_group_sources` | group | its settings and sources, and how many titles were opened for it on each |
| `short_group_covers` | group with a cover of its own | the picture. A group without one shows its newest shorts |
| `shorts` | title on a source | the catalogue: length, tags, language, state, and its library series while its files are here |
| `short_group_items` | group and title | what a group holds, or once let go (`released_at`), keeps for good (`kept`), or could not get (`failed`) |
| `short_follows` | person and group | a favourited group |
| `short_views` | person and short | place, time, finished, favourite, hidden, disliked, swiped past. The page is counted over the whole short |
| `short_feeds` | feed somebody has open | the ids dealt so far. Deleted two days after its last use |
| `short_walks` | source and listing | how far `newest` and `popular` have been read |

The limits are columns on `server_settings`. The `shorts` row in `libraries` is made when the feature starts, not by the
migration: a server that never turns Shorts on has nothing for an older release to trip over.

Timed with 300,000 titles, 20,000 of them downloaded, 200 groups and 60 readers with 4,000 shorts read each:

| Query | Time |
|---|---|
| How all 200 groups stand | 330 to 400 ms |
| One group picks a title | 5 ms; 70 ms when its tags match nothing on the source |
| Find the next title to open | 4 ms |
| A member's list of groups, 24 of them | 90 ms |
| What became of a group's titles, a page | 20 ms; 45 ms when it holds 5,000 |
| Open For You, 5,000 titles within reach | 160 to 250 ms |
| Its next page | 110 to 170 ms when a batch is dealt, else 10 ms |
| A page of history or favorites | 10 to 65 ms |
| May this person open this page | 2 to 4 ms |

These run without Postgres' JIT (`store.ts` `quick`): it is on in the official images, and spent 2.4 s compiling a query
that takes 2 ms.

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
  excluded one. The preview says which of the chosen sources name no tags in their list.
- **Duplicates.** One row per title and source, however many groups hold it. A title the shared library already has is
  that series, and nothing is downloaded, unless some member may not open the library it is in. A group does not take a
  second title of the same name and about the same length, which is how one story from two sources looks.
- **Retries.** After 15 minutes, 1, 4 and 16 hours, then only when somebody refreshes a group; until then the group's
  activity says what went wrong. A refusal by the source (429, 403, down) is recorded where every job looks and is not
  charged to the title.
- **Bounds.** 500 titles opened per source and day; after 60 in a row that no group could use, 60 per half day. After five
  in a row that could not be counted, or not be downloaded, the source rests for an hour and its groups read `failing`.
- **Restarts and overlap.** All state is in the database. Work is claimed with `FOR UPDATE SKIP LOCKED` and a lease that
  expires, so two workers never take one title and a crash loses nothing.
- **Manners.** It waits for sweeps, repairs and the daily source check, and starts nothing on a source somebody else is
  downloading from.

## Feeds and recommendations

- **Paging.** For You, Following, Discover and groups are dealt 16 at a time into `short_feeds`, and the cursor is that
  feed's id and position. New shorts only join later batches, so the order never shifts and going back always works.
  Favorites, History and Hidden page by their own date.
- **A dealt id is no permission.** Every card is looked up again as it leaves the server, and every page and cover again
  when it is asked for. A short that stopped being theirs in between is not in the page.
- **Candidates.** The newest 200 and a random 200 unseen, ready shorts the person may open, from the partial indexes
  above. No collection is loaded whole.
- **Score.** Freshness, plus the person's taste in tags, authors, sources and groups, plus a little chance. Taste is
  worked out from their last 500 interactions, so there is nothing to keep in step, and *Reset recommendations* only
  moves the date it counts from.
- **Signals.** Favorite weighs most, then finishing, then hide and dislike against. Leaving after three seconds with little
  read is a weak signal. Leaving sooner says nothing about it: it is kept as *swiped past* (`passed_at`), which only keeps
  the short away for three days. Otherwise a feed opened again would begin with the same ones.
- **Variety.** Never two in a row by one author, at most three of any ten from one source when there are others, and one
  in six from outside the person's usual taste.
- **Seen is per short, not per group**, so a short read in one group does not come back through another. When nothing
  unseen is left, the ones seen longest ago return.
- **Read** means the last page was reached, six in ten pages were shown, and a second was spent per page (four for a tall
  one). The app reports what was on screen and the server decides (`views.ts`), so preloading never counts.
- **18+.** Show 18+ decides what feeds and lists offer, as in the Library, and a feed that leaves some out says so. An age
  limit hides them everywhere, a link included.

Candidates (`feed.ts`), scoring (`taste.ts`) and dealing (`deal.ts`) are three modules. The last two are pure, and either can be
replaced on its own.

## Privacy and permissions

Two questions decide whether someone may open a short, and both live in `access.ts`. Is it in a public group, one of their
own, or (decision 2) their favorites? And may they open the short itself: their age limit, and for one that is the
library's own series, the library's rules? Anything else is a 404, never a 403.

- **A private group never steers another.** What it has fetched is offered to other groups exactly as if it were not
  here. Put first for being free, it would fill the household's open groups with whatever one member had just collected.
- **Nor does it show in one.** A listing is read once for every group on its source, so when that happened, and what went
  wrong, would tell anyone who picks a source that somebody already collects from it. A group therefore has a time of its
  own (`short_group_sources.read_at`), and one that is not collecting reads neither error nor `idle`. One trace is left:
  a title that another group already had is readable the moment a group picks it, not a minute later. That is the price
  of downloading it only once.
- **Nor is a preview allowed to.** Answered from the catalogue, it would come at once, and with lengths, exactly where
  another member collects. So it always asks the sites themselves, remembers what they said for ten minutes and for that
  person alone, and leaves lengths to a press of their own. For the same reason *Titles opened* counts what was opened for
  that group and what it took ready measured, which looks the same; and a title that already failed for somebody else is
  *waiting* to the group that has just picked it.
- All of this holds for feeds, groups, search, covers, pages, favorites and history alike.
- **History keeps the name of what they read**, also once they may not open it. It then says *No longer here* whatever the
  reason, and carries nothing that its files tell (pages, direction), so a cleaned-up short and one whose group turned
  private look the same.
- The pages of a short that only their own group or their favorites hold are sent `no-store`, as a private library's are.
  Those of a public group may stay in the browser's cache.
- A linked library series always follows the library's own rules, so a public group cannot open a restricted library.
- Admins see a member's private groups as a count and a size, never by name. Collecting is not listed in the Downloads
  view nor written to its log, and only public groups reach the audit log.
- An account with an age limit below 18 is not told of a public group that takes 18+ titles, nor of the 18+ titles a group
  of its own took before it had the limit.
- **Who may use Shorts stays as it was set** while its library is away: *Remove all shorts* takes the library's row along,
  and the members limited to it keep their grant (`memberDefaults.ts` `grantableSql`), so none of them ends up with no
  grant at all, which would mean every library.
- When an account is removed its private groups go with it; its public ones become the server's own.
- `shared` is accepted by the schema and refused by the routes until there is a screen to choose people.

## Storage

- Limits: total size, size and number per group, age, and days after reading. The existing free-space floor still holds.
- A group over its limit *releases* its oldest read shorts first. Files are deleted only when no group still holds the
  short and nobody has favorited it, added it to the library or marked it to keep.
- Deleting files leaves the title, its cover's address and everybody's history, and the short can be downloaded again:
  a favorite always is, which is what *Get it again* on a shelf does.
- A file that is missing when somebody opens it (a restored backup, a folder tidied by hand) is downloaded again by itself,
  unless the whole folder is missing: a disk that is not mounted has lost nothing.
- Deleting a group removes its associations only.

## Adding a short to the library

- **To a shared library**, the folder moves out of `.shorts` and the series changes library, taking its source and id from
  the `shorts` row. Everybody's place in it is written to `read_progress` from `short_views`, page by page into chapters.
  Cleanup no longer applies: the short is `linked` from then on.
- **To a private library**, it is copied (hard-linked where the disk allows), because the groups holding it still need
  the original.
- Adding a title from Discover that Shorts already holds does the same instead of downloading it twice.

## Screens

`/shorts/` is full screen, like the reader. *Add to library* comes with step 4; the rest is there.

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

There are two ways to read, under the names the library's reader has for them, and the choice is on the account
(`app_settings` `shorts.mode`). **Paged (swipe)** is what it starts with:

| | Next / previous short | Next / previous page | Show or hide controls |
|---|---|---|---|
| Touch | Swipe up / down | Swipe sideways, or tap an edge | Tap the middle |
| Keyboard | ↓ / ↑ | → / ←, Space | C |
| Mouse | Wheel, one short a notch | Shift and wheel, or click an edge | Click the middle |

Also on the keyboard: L for a favorite, F for full screen, Esc to zoom out and then to leave.

- **The next page is on the right**, whatever the series says of itself. Somebody can turn that round, or have it follow each
  series. It followed the series at first, and the next page on the left reads as going back to most people who tap.
- After the last page it waits for a swipe, or goes on by itself if the person turns that on.
- The previous, current and next shorts are mounted, with two pages either side of the current one.
- Both tracks are the browser's own scrolling, snapped. Chrome lets three or four in ten short, quick flicks spring back;
  `useFlick.ts` looks just after the finger has left and sends those on. A mouse wheel moves one short a notch, a trackpad
  one per push however long it coasts (`lib/shorts.ts` `wheelStep`).
- Tall pages scroll inside their short, and a swipe from its end goes on.

**Webtoon (scroll)** is one column, as the library's reader has it for chapters: every page under the one before, and the
next short below the last page, announced by its name. The finger, the wheel, Space and ↓ scroll; → and ← go from short to
short, and so does a key beside the page, which a swipe up no longer does.

- Where a page lies is worked out from the sizes the server gave (`lib/shortsColumn.ts`) and never measured back; the
  arithmetic is the reader's (`lib/readerWindow.ts`), and so are its page gap and column width. Pages a screen behind and
  two and a half ahead are mounted, whichever short they belong to.
- The short being read is the one 40 % down the screen. Changing the mode, the zoom or the width leaves the page being
  read where it is.

In both:

- Pinch or double-tap zooms.
- The page in view is asked for first and by itself, the ones around it once it is there, and what somebody has gone past is
  called off: on a slow line nothing holds up the short they stopped at. Pages are asked for at the width the screen shows.
- A short's last page counts as reached when its end shows.
- On a wide screen the title and the progress stand in the margin beside an upright page, with nothing across it.
- Favorites, History and Hidden open as a shelf of covers, where an entry can be taken out, and a cover opens the feed there.
- On a phone a key at the top of Home opens Shorts, in the browser and in the iPhone app alike. The bottom bar keeps the
  tabs it had.

`/shorts/groups/` lists groups as cards, a person's own first: cover, name, visibility, sources, ready and unread counts,
size, last refresh, what it is doing, and whether a source has a problem. It is inside the app's own shell, unlike the feed:
this is looking after, not reading. The feed list has a *Manage* key, and Cmd-K finds the screen by name.

- **A group's page** says what it is doing and why, in a sentence: `doingText` has one for each of the seventeen states. Below
  it are its sources, each with what it gave; the titles on their way; and what became of the others. A title can be
  protected from cleanup or taken out there.
- **The editor** is one form with one Save, because the settings mean something together. Beside it (below it on a phone) is
  the preview: the first page of each source, how many titles could fit, and why the others do not. *Check their length*
  opens eight of them. Only what was changed is sent, and it warns when shorts will leave the group.
- **The cover** is the four newest shorts side by side, one of the group's shorts for good, or an uploaded picture.
- **The first time**, with no group to see, Shorts asks for a few moods and a language and makes a private group with *Start*.
  Only sources that list their short titles alone are offered there, so the first ones come within minutes. Somebody who
  may not make a group is told why.
- **Admin → Settings → Shorts** has the switch for collecting, the limits, the space each member's groups take, and *Remove
  all shorts*. A member's card has *Can publish Short Groups*, and Shorts among the libraries they can be limited to. The
  page and what search finds of it are not there while the server has no Shorts.

## Routes

Built, and described in `docs/api.md`: the feeds, a short, what was viewed and marked, history, reset, pages and covers; the
groups (list, make, read, change, delete, duplicate, refresh, clear, follow, cover, activity, one of its titles), what one
can be made of, and the preview; and the admin's limits, pause and Remove all. Still to come:
`POST /api/shorts/:id/library`.

## Build order

1. **Collecting.** Built.
2. **Reading.** Built.
3. **Managing.** Built.
4. **Joining up.** Add to library, tuning of recommendations, and the last of the documentation and translations.

## Defaults

- `SHORTS` is off unless set, so no upgrade starts downloading by itself.
- Members who may download can make private groups. Making one public needs an admin, or a permission an admin gives.
- 20 GB in total, 5 GB and 5 groups per member, 300 downloads a day.
- 18+ titles are left out of a group until its owner allows them.
- Shorts needs the built-in library; it is unavailable with `LIBRARY_BACKEND=komga`.

## Decided, 2026-12-29

1. **For now Shorts takes nothing out of the UI there is.** On a phone it opens from a key at the top of Home, and the
   bottom bar stays as it was, **Search** included. The bar already has six entries; a seventh leaves about 45 px each on
   a 360 px phone, too little for labels like *Bibliothek* or *Обзор источников*. (At first Shorts took Search's place in
   the bar; that was turned back the same day.)
2. **A favorite outlives its group.** When a public group turns private or is deleted, the person who saved a short from
   it can still read that one short, and nothing else about the group stays visible.
3. **Reading shorts does not count as reading.** Thirty one-shots an evening would swamp streaks, Wrapped, badges and the
   household board. Shorts keeps its own history, and nothing goes to trackers.
4. **Long webtoon strips are allowed.** The page scrolls inside the short, and a swipe at its end moves on.

After trying steps 1 to 3, the same day: the next page is on the right by default, and endless scroll is there to choose
(both under *Screens*). Step 4 waits.
