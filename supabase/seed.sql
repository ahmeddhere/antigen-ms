-- Local development seed: an empty system with one place and no accounts.
-- The first administrator is made by hand (README, "First sign-in"); everything else
-- (DCCs, facilities, items, users) is entered in the Admin screens.

-- the region: top of the place tree
insert into public.locations (name, level) values ('Banadir Region', 'REGION');
