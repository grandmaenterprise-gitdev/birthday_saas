# Placeholder media

These files are generated stand-ins so the invitation looks finished out of the box.

- `photos/shivani.jpg`, `photos/shivangi.jpg`, `photos/shivanshi.jpg` — 800x1000 posters.
- `videos/shivani.mp4`, `videos/shivangi.mp4`, `videos/shivanshi.mp4` — 4s silent clips (720x900).
- `videos/intro.mp4` — 4s silent intro clip (960x540) used by the hero "watch the intro" button.

## Replacing them with real photos and videos

Keep the same file names and the seeded media keeps working:

1. Drop real photos in `photos/` (JPG or PNG works — if you change the extension, update the
   `url` in the admin dashboard → Photos, or in `scripts/seed.js`).
2. Drop real clips in `videos/`. H.264 MP4 plays in every modern browser; WebM also works in
   Chrome/Firefox but not older Safari.
3. Keep files small (photos under ~500 KB, videos under ~10 MB) so guests on mobile data are happy.

Alternative: leave the files alone and paste full `https://` URLs in
**Admin → Photos** — the page renders remote media just as well.

## Regenerating the placeholders

`scripts/make-assets.ps1` draws these posters with `System.Drawing` and encodes the clips with
`ffmpeg` (it expects `C:\ffmpeg\bin\ffmpeg.exe`; change `$ffmpeg` if yours lives elsewhere):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/make-assets.ps1
```

The generated placeholders are committed, so the app looks finished on a fresh clone. Only large
personal media should stay out of git — `public/assets/uploads/` is already ignored for that.

