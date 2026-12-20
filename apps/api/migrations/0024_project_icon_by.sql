-- Who chose the project's icon (`IconSource`): agent (`dream status --icon`) or person (`SetProjectIcon`). Written by
-- the project's DO with the rest of its row; null with no icon, and for rows it hasn't written since.
ALTER TABLE projects ADD COLUMN icon_by TEXT;
