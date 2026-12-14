-- A tab's system title is what its focused pane says: the title of the
-- program running there, else its folder. It is derived when the workspace
-- is restored, never stored: a program does not survive a restart.

ALTER TABLE workspace_tab DROP COLUMN system_title;
