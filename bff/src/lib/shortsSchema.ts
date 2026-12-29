/**
 * Shorts (docs/design/shorts.md): what it discovered, the groups that filter it, and each person's own marks.
 *
 * Additive, and empty until SHORTS is on: the release before boots on this schema and never names any of it. The
 * library its files belong to is not made here but when the feature starts (lib/shorts/store.ts ensureShortsLibrary),
 * so a server that never turns Shorts on never has one.
 */
export const SHORTS_DDL = `
-- A Short Group: the sources it collects from, what it lets in, and how much it keeps.
--   owner_user_id   who made it. NULL is the server's own: a public group whose maker's account is gone
--                   (lib/contentScope.ts deleteAccountPreservingPrivate hands it over). Everything else an account
--                   made goes with it, which is why this cascades: a private group may never outlive its owner.
--   enabled         off: in no feed, and nothing is collected. collect off: it only stops collecting.
--   langs, tags_*   empty means any. Compared without case (lib/shorts/match.ts).
--   buffer          the unread shorts it keeps ready. max_items, max_bytes, keep_days and drop_read_days bound what it
--                   holds; NULL is no bound of its own (lib/shorts/storage.ts).
--   opened_at       when somebody last read from it, edited it or refreshed it. A group nobody opens stops collecting.
CREATE TABLE IF NOT EXISTS short_groups (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id  uuid REFERENCES users(id) ON DELETE CASCADE,
  name           text NOT NULL,
  description    text,
  visibility     text NOT NULL DEFAULT 'private' CHECK (visibility IN ('public', 'private', 'shared')),
  enabled        boolean NOT NULL DEFAULT true,
  collect        boolean NOT NULL DEFAULT true,
  min_pages      int NOT NULL DEFAULT 1,
  max_pages      int NOT NULL DEFAULT 60,
  max_chapters   int NOT NULL DEFAULT 1,
  langs          text[] NOT NULL DEFAULT '{}',
  tags_any       text[] NOT NULL DEFAULT '{}',
  tags_none      text[] NOT NULL DEFAULT '{}',
  allow_adult    boolean NOT NULL DEFAULT false,
  sort           text NOT NULL DEFAULT 'random' CHECK (sort IN ('random', 'newest', 'oldest', 'shortest', 'longest')),
  refresh_hours  int NOT NULL DEFAULT 12,
  buffer         int NOT NULL DEFAULT 30,
  max_items      int NOT NULL DEFAULT 300,
  max_bytes      bigint,
  keep_days      int,
  drop_read_days int,
  opened_at      timestamptz NOT NULL DEFAULT now(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (owner_user_id IS NOT NULL OR visibility = 'public')
);
CREATE INDEX IF NOT EXISTS short_groups_owner ON short_groups (owner_user_id);

CREATE TABLE IF NOT EXISTS short_group_sources (
  group_id  uuid NOT NULL REFERENCES short_groups(id) ON DELETE CASCADE,
  source_id text NOT NULL,
  -- When its listings were last as fresh as this group asks. The times in short_walks are for nobody to see: they say
  -- when a source was read for anybody's group.
  read_at   timestamptz,
  PRIMARY KEY (group_id, source_id)
);
CREATE INDEX IF NOT EXISTS short_group_sources_source ON short_group_sources (source_id);
--   opened       titles opened there while this group was short of some and might have wanted them, and
--   fitted       how many of those it could take: what its filters find on that source. From nought when they change.
ALTER TABLE short_group_sources ADD COLUMN IF NOT EXISTS opened int NOT NULL DEFAULT 0;
ALTER TABLE short_group_sources ADD COLUMN IF NOT EXISTS fitted int NOT NULL DEFAULT 0;

-- The cover somebody gave a group; one without shows the covers of its newest shorts. In a row and not in a file, so it
-- goes with its group, whatever takes that away, and into every backup.
CREATE TABLE IF NOT EXISTS short_group_covers (
  group_id   uuid PRIMARY KEY REFERENCES short_groups(id) ON DELETE CASCADE,
  webp       bytea NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);

-- One row per title on a source, however many groups hold it: the catalogue, which can reach hundreds of thousands.
--   state           found      listed, never looked at
--                   measured   its chapters and pages were counted, as far as any group could use it
--                   queued     a group asked for it and its files are to come
--                   ready      readable
--                   cleaned    was ready; its files went to make room, and may come again
--                   failed     gave up after several tries, until somebody refreshes a group on its source
--                   unfit      nothing to read there
--   chapters, pages, pages_exact
--                   counting stops once a title is longer than every group on its source allows. pages is then how far
--                   it got, or NULL when its chapter count alone ruled it out, and pages_exact stays false.
--   chapter_list    the chapters it would download, chosen when it was counted
--   details         its summary, status and reading direction, read from its page once a group could use the title
--   published_at    when its newest chapter came out, or when it was found where the source does not say
--   series_id       its files in the library tables. linked: that series is the library's own, nothing was downloaded,
--                   and the library's rules decide who may open it.
--   lease_until     somebody is working on it; past that moment they are taken to have died
CREATE TABLE IF NOT EXISTS shorts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id        text NOT NULL,
  source_series_id text NOT NULL,
  title            text NOT NULL,
  name_key         text NOT NULL DEFAULT '',
  author           text,
  genres           text[] NOT NULL DEFAULT '{}',
  lang             text,
  cover_url        text,
  url              text,
  age_rating       int,
  chapters         int,
  pages            int,
  pages_exact      boolean NOT NULL DEFAULT false,
  chapter_list     jsonb,
  details          jsonb,
  strip            boolean,
  published_at     timestamptz,
  state            text NOT NULL DEFAULT 'found'
                   CHECK (state IN ('found', 'measured', 'queued', 'ready', 'cleaned', 'failed', 'unfit')),
  series_id        text REFERENCES lib_series(id) ON DELETE SET NULL,
  linked           boolean NOT NULL DEFAULT false,
  bytes            bigint,
  ready_at         timestamptz,
  rand             double precision NOT NULL DEFAULT random(),
  attempts         int NOT NULL DEFAULT 0,
  retry_at         timestamptz,
  lease_until      timestamptz,
  error            text,
  measured_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_id, source_series_id)
);
CREATE INDEX IF NOT EXISTS shorts_to_measure ON shorts (source_id, rand) WHERE state IN ('found', 'measured') AND NOT pages_exact;
-- The counted titles of a source in each order a group can take them in (lib/shorts/pick.ts ORDER).
CREATE INDEX IF NOT EXISTS shorts_by_chance  ON shorts (source_id, rand) WHERE pages_exact;
CREATE INDEX IF NOT EXISTS shorts_by_date    ON shorts (source_id, published_at) WHERE pages_exact;
CREATE INDEX IF NOT EXISTS shorts_by_pages   ON shorts (source_id, pages) WHERE pages_exact;
CREATE INDEX IF NOT EXISTS shorts_queued     ON shorts (source_id) WHERE state = 'queued';
CREATE INDEX IF NOT EXISTS shorts_measured   ON shorts (source_id, measured_at DESC) WHERE measured_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS shorts_ready      ON shorts (ready_at DESC, id) WHERE ready_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS shorts_series     ON shorts (series_id) WHERE series_id IS NOT NULL;

-- Which group holds which title. released_at: the group's own limits let it go, and it is not picked again by itself.
-- kept: somebody marked it to stay, whatever the limits say.
CREATE TABLE IF NOT EXISTS short_group_items (
  group_id    uuid NOT NULL REFERENCES short_groups(id) ON DELETE CASCADE,
  short_id    uuid NOT NULL REFERENCES shorts(id) ON DELETE CASCADE,
  added_at    timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  kept        boolean NOT NULL DEFAULT false,
  PRIMARY KEY (group_id, short_id)
);
CREATE INDEX IF NOT EXISTS short_group_items_short ON short_group_items (short_id) WHERE released_at IS NULL;
--   failed       it was given up on, and why. Let go of then, and forgotten when somebody refreshes the group.
ALTER TABLE short_group_items ADD COLUMN IF NOT EXISTS failed text;

-- A favourited group.
CREATE TABLE IF NOT EXISTS short_follows (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  group_id   uuid NOT NULL REFERENCES short_groups(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, group_id)
);

-- One person and one short. The only record of who read what in Shorts: nothing goes to read_progress, reading_events
-- or the trackers, so a short whose files are cleaned up keeps its history and takes nobody's reading with it.
--   first_at     when it was first really looked at, not preloaded or swiped past. NULL: only marked, or passed by.
--   history_at   NULL: not in their history (they removed it, or read it in Incognito)
--   page         counted over the whole short, all its chapters in order
CREATE TABLE IF NOT EXISTS short_views (
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  short_id     uuid NOT NULL REFERENCES shorts(id) ON DELETE CASCADE,
  first_at     timestamptz,
  last_at      timestamptz,
  history_at   timestamptz,
  views        int NOT NULL DEFAULT 0,
  page         int NOT NULL DEFAULT 0,
  max_page     int NOT NULL DEFAULT 0,
  time_ms      bigint NOT NULL DEFAULT 0,
  completed_at timestamptz,
  favorited_at timestamptz,
  hidden_at    timestamptz,
  disliked_at  timestamptz,
  PRIMARY KEY (user_id, short_id)
);
CREATE INDEX IF NOT EXISTS short_views_short ON short_views (short_id, user_id);
--   shown        pages that were on screen long enough to be read, added up over visits. With max_page and time_ms it
--                decides whether a short was read (lib/shorts/views.ts).
--   passed_at    they last swiped past it, which is no view: it only stays out of their feeds for a few days.
ALTER TABLE short_views ADD COLUMN IF NOT EXISTS shown     int NOT NULL DEFAULT 0;
ALTER TABLE short_views ADD COLUMN IF NOT EXISTS passed_at timestamptz;
CREATE INDEX IF NOT EXISTS short_views_history   ON short_views (user_id, last_at DESC, short_id DESC) WHERE history_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS short_views_favorites ON short_views (user_id, favorited_at DESC, short_id DESC) WHERE favorited_at IS NOT NULL;

-- A feed somebody is reading: the shorts it has dealt them, in order (lib/shorts/feed.ts). What lands meanwhile only
-- joins what is dealt next, so nothing moves under a thumb and going back finds what was there. Gone two days after its
-- last use. Favourites, history and what somebody hid need none: they are in the order of their own dates.
CREATE TABLE IF NOT EXISTS short_feeds (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('forYou', 'following', 'discover', 'group')),
  group_id   uuid REFERENCES short_groups(id) ON DELETE CASCADE,
  items      uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'group') = (group_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS short_feeds_used ON short_feeds (used_at);

-- How far each listing of a source has been read, so a restart goes on where it was (lib/shorts/discover.ts).
--   next_page   the next page further in. head_at: when page one was last read for what is new.
--   dry         pages in a row that held nothing new; done_at: the end, or as good as
CREATE TABLE IF NOT EXISTS short_walks (
  source_id   text NOT NULL,
  listing     text NOT NULL CHECK (listing IN ('newest', 'popular')),
  next_page   int NOT NULL DEFAULT 1,
  dry         int NOT NULL DEFAULT 0,
  head_at     timestamptz,
  ok_at       timestamptz,
  done_at     timestamptz,
  retry_at    timestamptz,
  lease_until timestamptz,
  fails       int NOT NULL DEFAULT 0,
  error       text,
  PRIMARY KEY (source_id, listing)
);

-- The admin's limits (PATCH /api/admin/shorts). removing: Remove all shorts was asked for and files are still going.
ALTER TABLE server_settings ADD COLUMN IF NOT EXISTS shorts_paused        boolean NOT NULL DEFAULT false;
ALTER TABLE server_settings ADD COLUMN IF NOT EXISTS shorts_removing      boolean NOT NULL DEFAULT false;
ALTER TABLE server_settings ADD COLUMN IF NOT EXISTS shorts_max_gb        int NOT NULL DEFAULT 20;
ALTER TABLE server_settings ADD COLUMN IF NOT EXISTS shorts_member_gb     int NOT NULL DEFAULT 5;
ALTER TABLE server_settings ADD COLUMN IF NOT EXISTS shorts_member_groups int NOT NULL DEFAULT 5;
ALTER TABLE server_settings ADD COLUMN IF NOT EXISTS shorts_per_day       int NOT NULL DEFAULT 300;
`;
