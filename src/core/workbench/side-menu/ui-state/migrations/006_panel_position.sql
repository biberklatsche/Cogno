-- Where the user dragged the panel among the others; NULL until one was dragged,
-- the panels stand in the rail's order then.
ALTER TABLE side_menu_panel ADD COLUMN position INTEGER;
