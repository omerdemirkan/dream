-- Who gave the project its title (`TitleSource`): dream (the placeholder cut from the idea), agent
-- (`dream status --title`) or person (`RenameProject`). Written by the project's DO with the rest of its row; null
-- for rows it hasn't written since.
ALTER TABLE projects ADD COLUMN title_by TEXT;
