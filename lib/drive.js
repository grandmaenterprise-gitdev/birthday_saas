'use strict';

/**
 * Google Drive folder listings.
 *
 * The hosts keep the photos, the clips and the music in Drive folders and expect
 * the page to pick up whatever is inside them. Drive has no anonymous JSON API for
 * that (the REST API needs an OAuth token or an API key), so this module reads the
 * same little "folder view" page Drive itself uses for a shared folder:
 *
 *   https://drive.google.com/embeddedfolderview?id=<folder id>
 *
 * That page is plain HTML, needs no credentials and no extra npm package, and works
 * for any folder shared as "Anyone with the link" - exactly the permission the
 * individual files already need for their thumbnails to render. If Drive ever
 * changes that page the host can still paste single file links, and `listFolder`
 * throws a readable error instead of quietly returning nothing.
 *
 * Listings are cached for a few minutes (failures for one minute) so a page load
 * hits Drive once per folder instead of once per visitor, and a folder that is not
 * shared cannot slow every request down.
 */

const FOLDER_LINK = /drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([\w-]{10,})/i;
const FOLDER_ID = /^[\w-]{10,}$/;
const FILE_HREF = /\/file\/d\/([\w-]{10,})\/view/i;
const FOLDER_HREF = /\/drive\/(?:u\/\d+\/)?folders\/([\w-]{10,})/i;
const DOCS_HREF = /^https:\/\/docs\.google\.com\//i;
const ANCHOR = /<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
const TITLE = /<title>([\s\S]*?)<\/title>/i;

const CACHE_TTL_MS = 5 * 60 * 1000;
const FAILURE_TTL_MS = 60 * 1000;
const REQUEST_TIMEOUT_MS = 9000;
const DEFAULT_LIMIT = 120;
const DEFAULT_DEPTH = 2;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';

/* extension -> what a section can use the file as */
const KINDS = {
  jpg: 'photo',
  jpeg: 'photo',
  png: 'photo',
  webp: 'photo',
  avif: 'photo',
  heic: 'photo',
  heif: 'photo',
  bmp: 'photo',
  gif: 'gif',
  mp4: 'video',
  m4v: 'video',
  webm: 'video',
  ogv: 'video',
  mov: 'video',
  mp3: 'audio',
  m4a: 'audio',
  aac: 'audio',
  wav: 'audio',
  oga: 'audio',
  ogg: 'audio',
  opus: 'audio',
  flac: 'audio',
};

/** `folderId -> { at, ttl, promise, error }` so a page load never repeats a read. */
const cache = new Map();

function shortText(value, max = 800) {
  return String(value === undefined || value === null ? '' : value)
    .slice(0, max)
    .trim();
}

/** Pulls the folder id out of a folder share link (or a pasted bare id). */
function folderIdFrom(value) {
  const raw = shortText(value);
  if (!raw) return '';
  const link = raw.match(FOLDER_LINK);
  if (link) return link[1];
  return FOLDER_ID.test(raw) ? raw : '';
}

function isFolderLink(value) {
  return FOLDER_LINK.test(shortText(value));
}

/**
 * Pulls a single file id out of any Drive share/download link, or a bare id.
 * Task 15 uses it to delete a platform-uploaded file without trusting a stored
 * `driveId` field (rows written before the field existed still clean up).
 */
function fileIdFrom(value) {
  const raw = shortText(value, 800);
  if (!raw) return '';
  const view = raw.match(FILE_HREF);
  if (view) return view[1];
  if (/google(usercontent)?\.com/i.test(raw)) {
    const query = raw.match(/[?&]id=([\w-]{10,})/);
    if (query) return query[1];
  }
  return FOLDER_ID.test(raw) && !isFolderLink(raw) ? raw : '';
}

/** File name -> 'photo' | 'gif' | 'video' | 'audio' | '' ('' = not media). */
function kindOfFile(name) {
  const match = shortText(name, 400).match(/\.([a-z0-9]{2,5})(?:[?#].*)?$/i);
  if (!match) return '';
  return KINDS[match[1].toLowerCase()] || '';
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

/** Anchor label -> the file name Drive shows (strips the icon markup). */
function anchorLabel(inner) {
  const text = decodeEntities(String(inner || '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
  return shortText(text, 180);
}


/**
 * Turns Drive's folder-view HTML into entries. Exported so the smoke test can
 * check the markup assumptions without hitting the network.
 * @returns {{ name: string, entries: Array<{ id: string, name: string, type: 'file'|'folder' }> }}
 */
function parseFolderPage(html) {
  const titleMatch = String(html || '').match(TITLE);
  const name = titleMatch ? decodeEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() : '';

  const entries = [];
  const seen = new Set();
  ANCHOR.lastIndex = 0;
  let match = ANCHOR.exec(String(html || ''));
  while (match) {
    const href = decodeEntities(match[1] || '');
    const label = anchorLabel(match[2]);

    const folder = href.match(FOLDER_HREF);
    if (folder) {
      if (!seen.has(folder[1])) {
        seen.add(folder[1]);
        entries.push({ id: folder[1], name: label || 'Folder', type: 'folder' });
      }
      match = ANCHOR.exec(String(html || ''));
      continue;
    }

    // Google Docs/Sheets/Slides are not photos or clips, and Drive has to export
    // them - a file link this app renders cannot point at them.
    if (DOCS_HREF.test(href)) {
      match = ANCHOR.exec(String(html || ''));
      continue;
    }

    const file = href.match(FILE_HREF);
    if (file && !seen.has(file[1])) {
      seen.add(file[1]);
      entries.push({ id: file[1], name: label || 'Untitled', type: 'file' });
    }
    match = ANCHOR.exec(String(html || ''));
  }

  if (!entries.length && (!name || /^(Google Drive|Sign in|Meet Google Drive|Error 404)/i.test(name))) {
    // An empty folder and a permission wall look alike; Drive's wall answers with
    // its own page title instead of the folder name.
    throw new Error(
      'Google Drive would not show what is inside that folder. Open the link, click Share and choose "Anyone with the link".'
    );
  }

  return { name: name || 'Drive folder', entries };
}

/**
 * Reads one folder page and returns the entries it lists.
 * @returns {Promise<{ name: string, entries: Array<{ id: string, name: string, type: 'file'|'folder' }> }>}
 */
async function fetchFolderPage(folderId) {
  const url = `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}`;

  let res;
  try {
    res = await fetch(url, {
      headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml' },
      redirect: 'follow',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    const timeout = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new Error(
      timeout
        ? 'Google Drive took too long to list that folder. Try again in a minute.'
        : `Could not reach Google Drive to list that folder (${err.message}).`
    );
  }

  if (res.status === 404) {
    throw new Error(
      'Google Drive could not open that folder (404). Open the link, click Share and choose "Anyone with the link", then paste it again.'
    );
  }
  if (!res.ok) {
    throw new Error(
      `Google Drive refused to list that folder (HTTP ${res.status}). Share it as "Anyone with the link" and try again.`
    );
  }

  const html = await res.text();
  return parseFolderPage(html);
}

async function walk(folderId, depth, budget, visited, files) {
  const page = await fetchFolderPage(folderId);
  for (const entry of page.entries) {
    if (budget.left <= 0) break;
    if (entry.type === 'folder') {
      if (depth > 1 && !visited.has(entry.id)) {
        visited.add(entry.id);
        // A sub folder that is not shared must not sink the whole listing.
        await walk(entry.id, depth - 1, budget, visited, files).catch(() => {});
      }
      continue;
    }
    const kind = kindOfFile(entry.name);
    if (!kind) continue;
    budget.left -= 1;
    files.push({
      id: entry.id,
      name: entry.name,
      kind,
      url: `https://drive.google.com/file/d/${entry.id}/view`,
    });
  }
  return page.name;
}

async function readFolder(folderId, { limit = DEFAULT_LIMIT, depth = DEFAULT_DEPTH } = {}) {
  const budget = { left: Math.max(1, limit) };
  const files = [];
  const name = await walk(folderId, Math.max(1, depth), budget, new Set([folderId]), files);
  return { id: folderId, name, files, truncated: budget.left <= 0 };
}

/**
 * Lists the media files inside a shared Drive folder (photos, GIFs, clips, audio).
 * Sub folders are followed one level deeper, so "Photos/2025" still shows up.
 * Results are cached for 5 minutes; a failed read is remembered for one minute.
 */
async function listFolder(folderId, options = {}) {
  const id = folderIdFrom(folderId);
  if (!id) throw new Error('That link has no Google Drive folder id in it.');

  // Options change the result, so they belong in the key. Without this, a
  // dashboard preview (50 items) would poison the public page's 20-item read.
  const limit = Math.max(1, Number(options.limit) || DEFAULT_LIMIT);
  const depth = Math.max(1, Number(options.depth) || DEFAULT_DEPTH);
  const key = `${id}|${limit}|${depth}`;

  const now = Date.now();
  const hit = cache.get(key);
  if (hit && now - hit.at < hit.ttl) {
    if (hit.error) throw hit.error;
    return hit.promise;
  }

  const record = { at: now, ttl: CACHE_TTL_MS, promise: null, error: null };
  record.promise = readFolder(id, { limit, depth });
  cache.set(key, record);

  try {
    return await record.promise;
  } catch (err) {
    record.error = err;
    record.ttl = FAILURE_TTL_MS;
    record.at = Date.now();
    record.promise = null;
    throw err;
  }
}

/** Drops the cache (the dashboard's "refresh folder" button and the tests use it). */
function clearFolderCache(folderId) {
  const id = folderIdFrom(folderId);
  if (!id) {
    cache.clear();
    return;
  }
  [...cache.keys()].forEach((key) => {
    if (key === id || key.startsWith(`${id}|`)) cache.delete(key);
  });
}

module.exports = {
  folderIdFrom,
  fileIdFrom,
  isFolderLink,
  kindOfFile,
  parseFolderPage,
  listFolder,
  clearFolderCache,
};
