# Chrome Web Store description, per language

The dashboard's Description field for each listing language (`<locale>.txt`,
same locale codes as `_locales/`). `en.txt` is the source; the others are
translations of it with the same sections, emoji and format-name counts, so the
keyword-density rule in `docs/dev/releasing.md` holds in every language.

On a release, update `en.txt` the same way as the versioned listing (the
"What's New in vX" heading on line 3 and its bullets, and "Version History";
leave the introduction on line 1 alone), translate only those parts into the other
files, then upload them with `node scripts/cws-listing.mjs` (usage at its top;
the CWS API cannot edit listings, so it drives the signed-in dashboard).
