---
"okcms": minor
---

A pass over the whole editor:

- Leaving a page with unsaved changes asks first, and there is a **Discard** button. Text typed while a save is running is kept.
- Problems with a save are listed with links to the fields. Clearing an optional link no longer blocks saving, and a value that isn't one of a field's choices is shown instead of looking empty.
- `reference` fields are picked from a list, and list items can be moved.
- Text editor: buttons show the formatting at the cursor and switch it off again, links can be edited and removed, task lists can be ticked, and undo and redo have buttons. MDX with a syntax error opens as source instead of an empty editor.
- Translations can be marked as up to date without editing them. The entry list shows which languages are missing.
- Content model: renaming a field or collection can no longer overwrite another one.
- Works on narrow screens and with the keyboard. Clearer loading, error and empty states.
- Text fields are set in the reading font at reading size, number, date and choice fields are as wide as their values need, and spacing and alignment are the same on every screen.
- Hosted: roles can be changed under **People**, reviewers get a read-only editor, and the last admin can't take a lower role.
