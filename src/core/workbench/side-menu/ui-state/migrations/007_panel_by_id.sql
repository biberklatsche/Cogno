-- A panel is kept by its id. Its title is only ever shown and may change, as
-- it did for Remote Machines. The rows kept by title are set aside; the app
-- carries them over at its next start, when it knows which id has which title,
-- and empties the old table then.
ALTER TABLE side_menu_panel RENAME TO side_menu_panel_by_title;
CREATE TABLE side_menu_panel (
    panel_id      TEXT PRIMARY KEY,
    is_pinned     INTEGER NOT NULL DEFAULT 0,
    is_expanded   INTEGER NOT NULL DEFAULT 0,
    width_pixels  INTEGER,
    is_open       INTEGER NOT NULL DEFAULT 0,
    position      INTEGER
);
