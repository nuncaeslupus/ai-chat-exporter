# Chrome Web Store description, per language

The dashboard's Description field for each listing language (`<locale>.txt`,
same locale codes as `src/_locales`). `en.txt` is the source; the others are
translations of it with the same sections, emoji and format-name counts, so the
keyword-density rule in `docs/dev/releasing.md` holds in every language.

On a release, update `en.txt` the same way as the versioned listing (line 1,
"What's New", "Version History"), translate only those parts into the other
files, and paste them in the dashboard (the CWS API cannot edit listings).
