// Reads a guest spreadsheet straight in the browser - no libraries, no upload to
// a third party. Three inputs are supported:
//
//   .csv / .tsv / .txt   Excel's "Save as CSV", Google Sheets' "Download CSV"
//   .xlsx                a real workbook (read out of its zip container)
//   pasted text          cells copied in Excel/Sheets arrive tab separated
//
// The dashboard then maps the rows onto the guest fields, so a host can keep
// their own column order and headings.

import { COUNTRIES, normalizeDialCode } from './config.js';

/** File picker filter for the *Upload* input. */
export const SPREADSHEET_ACCEPT = '.csv,.tsv,.txt,.xlsx';

/** A guest list this long is a party, not a spreadsheet mistake. */
export const MAX_IMPORT_ROWS = 500;

const MAX_FILE_BYTES = 8 * 1024 * 1024;

/** Header used by the downloadable template and understood on import. */
export const GUEST_TEMPLATE_ROWS = [
  ['Name', 'Country code', 'Phone number', 'Invited by', 'People', 'Veg', 'Non-veg', 'Other numbers'],
  ['Aunty Kavita', '+91', '9876543210', 'All three', 4, 3, 1, ''],
  ['Uncle Ramesh', '+91', '9876500000', 'Shivani', 1, 0, 1, '+91 9876500009'],
];

/* ------------------------------ text -> rows ------------------------------ */

const DELIMITERS = [',', ';', '\t', '|'];

/** First line decides the delimiter; Excel in some locales writes ';'. */
function guessDelimiter(text) {
  const firstLine = text.split(/\r?\n/).find((line) => line.trim()) || '';
  let best = ',';
  let bestCount = 0;
  DELIMITERS.forEach((delimiter) => {
    const count = firstLine.split(delimiter).length - 1;
    if (count > bestCount) {
      best = delimiter;
      bestCount = count;
    }
  });
  return best;
}

/**
 * RFC 4180 style parsing: a quoted cell may hold the delimiter, a newline or a
 * doubled quote. Blank lines and trailing empty cells are dropped.
 */
export function parseDelimitedRows(text) {
  const raw = String(text === undefined || text === null ? '' : text).replace(/^\uFEFF/, '');
  if (!raw.trim()) return [];

  const delimiter = guessDelimiter(raw);
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;

  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];

    if (quoted) {
      if (char === '"') {
        if (raw[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }

    if (char === '"' && !cell.trim()) {
      quoted = true;
      continue;
    }
    if (char === delimiter) {
      row.push(cell.trim());
      cell = '';
      continue;
    }
    if (char === '\r') continue;
    if (char === '\n') {
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = '';
      continue;
    }
    cell += char;
  }

  row.push(cell.trim());
  rows.push(row);

  while (rows.length && !rows[rows.length - 1].some((value) => value !== '')) rows.pop();
  return rows;
}

/* ---------------------------- rows -> guests ------------------------------ */

const NAME_HEADERS = ['name', 'guest', 'guestname', 'fullname', 'invitee', 'nameofguest', 'naam'];
const CODE_HEADERS = ['countrycode', 'code', 'cc', 'dial', 'dialcode', 'country', 'isd', 'prefix', 'callingcode', 'phonecode'];
const PHONE_HEADERS = [
  'phone',
  'mobile',
  'number',
  'phonenumber',
  'mobilenumber',
  'phoneno',
  'mobileno',
  'whatsapp',
  'contact',
  'tel',
  'telephone',
  'mob',
];
const INVITE_HEADERS = ['invitedby', 'invited', 'for', 'kid', 'birthdaygirl', 'host', 'invite'];
/* Optional "this invite also answers to these numbers" column - one cell, several
   numbers, separated by | , ; or /. The first number stays the guest's own. */
const ALT_PHONE_HEADERS = [
  'othernumbers',
  'othernumber',
  'extranumbers',
  'extranumber',
  'altnumbers',
  'altnumber',
  'alternatenumber',
  'secondnumber',
  'secondphone',
  'phone2',
  'mobile2',
  'sparephone',
];
/* Optional "how many people is this invite for" columns. They only pre-fill the
   guest's RSVP form, so a sheet without them is still a perfectly good import. */
const SEATS_HEADERS = ['people', 'guests', 'guestcount', 'headcount', 'noofguests', 'numberofguests', 'pax', 'persons', 'seats', 'plates', 'members'];
const VEG_HEADERS = ['veg', 'veggie', 'veggies', 'vegetarian', 'vegplates', 'vegcount', 'vegpeople', 'vegguests'];
const NONVEG_HEADERS = ['nonveg', 'nonveggie', 'nonvegetarian', 'nonvegplates', 'nonvegcount', 'nonvegpeople', 'nonvegguests'];

const cellText = (value) => String(value === undefined || value === null ? '' : value).trim();
const headerKey = (value) => cellText(value).toLowerCase().replace(/[^a-z0-9]/g, '');

function findColumn(headers, aliases) {
  const exact = headers.findIndex((header) => header && aliases.includes(header));
  if (exact >= 0) return exact;
  return headers.findIndex((header) => header && aliases.some((alias) => alias.length > 3 && header.includes(alias)));
}

/**
 * Works out which column holds what. Headings are matched loosely ("Mobile no.",
 * "WhatsApp" and "Phone number" all work); a sheet without headings is read as
 * the template order: Name / Country code / Phone number / Invited by / People /
 * Veg / Non-veg. Every column is claimed once, so a "Guests" heading cannot be
 * read as the guest's name as well.
 */
export function guessGuestColumns(headerCells) {
  const headers = (headerCells || []).map(headerKey);
  const claimed = new Set();
  const claim = (aliases, { skip } = {}) => {
    const view = headers.map((header, index) => {
      if (!header || claimed.has(index)) return '';
      if (skip && skip(header)) return '';
      return header;
    });
    const index = findColumn(view, aliases);
    if (index >= 0) claimed.add(index);
    return index;
  };

  const name = claim(NAME_HEADERS);
  const phone = claim(PHONE_HEADERS);
  const countryCode = claim(CODE_HEADERS);
  const invitedBy = claim(INVITE_HEADERS);
  // "Non-veg" contains "veg", so the veg column is only looked for once the
  // non-veg column has taken its own heading.
  const nonVeg = claim(NONVEG_HEADERS);
  const veg = claim(VEG_HEADERS, { skip: (header) => header.includes('non') });
  const seats = claim(SEATS_HEADERS);
  const otherNumbers = claim(ALT_PHONE_HEADERS);
  const hasHeader = name >= 0 || phone >= 0;

  if (hasHeader) {
    return {
      name: name >= 0 ? name : 0,
      phone: phone >= 0 ? phone : name + 1,
      countryCode,
      invitedBy,
      seats,
      veg,
      nonVeg,
      otherNumbers,
      hasHeader: true,
    };
  }

  return {
    name: 0,
    countryCode: 1,
    phone: 2,
    invitedBy: 3,
    seats: 4,
    veg: 5,
    nonVeg: 6,
    otherNumbers: -1,
    hasHeader: false,
  };
}

/** "+91", "91" or "0091" in the second cell means the code column is real. */
function looksLikeDialCode(value) {
  const raw = cellText(value).replace(/[\s()-]/g, '');
  if (!raw) return false;
  return /^\+?\d{1,4}$/.test(raw);
}

/**
 * No headings: the template order is assumed, but "Name, Phone" (the shortest
 * sheet a host is likely to type) still works because a second cell that is not a
 * dial code is taken as the number.
 */
function positionalColumns(cells) {
  if (looksLikeDialCode(cells[1])) {
    return {
      name: 0,
      countryCode: 1,
      phone: 2,
      invitedBy: 3,
      seats: 4,
      veg: 5,
      nonVeg: 6,
      otherNumbers: -1,
    };
  }
  return { name: 0, countryCode: -1, phone: 1, invitedBy: 2, seats: 3, veg: 4, nonVeg: 5, otherNumbers: -1 };
}

function pickCell(cells, index) {
  if (index === undefined || index === null || index < 0) return '';
  return cellText(cells[index]);
}

/** "4", "4 people", "4 pax" -> 4. Anything without a digit is left blank. */
function countCell(value) {
  const digits = cellText(value).replace(/[^\d]/g, '');
  if (!digits) return '';
  const count = Number.parseInt(digits, 10);
  return Number.isFinite(count) ? count : '';
}

/** "|"-separated extra numbers -> [{ countryCode, phone }] for the guest row. */
function splitOtherNumbers(cell, countryCode) {
  return cellText(cell)
    .split(/[|,;/]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const digits = part.replace(/\D/g, '');
      const hasPlus = part.startsWith('+');
      // A number written with its own "+" keeps it; otherwise the row's code applies.
      return hasPlus || !countryCode ? { countryCode: '', phone: digits } : { countryCode, phone: digits };
    })
    .filter((entry) => entry.phone);
}

/**
 * Spreadsheet matrix -> guest rows for `POST /api/admin/guests/import`.
 * A row that cannot be imported carries `problem`, so the dashboard can show the
 * host exactly which line needs fixing before anything is saved.
 */
export function guestRowsFromTable(matrix) {
  const all = (matrix || []).filter((row) => Array.isArray(row));
  const headerIndex = all.findIndex((row) => row.some((cell) => cellText(cell)));
  if (headerIndex < 0) return { rows: [], columns: null, hasHeader: false };

  const headerColumns = guessGuestColumns(all[headerIndex]);
  const start = headerColumns.hasHeader ? headerIndex + 1 : headerIndex;
  const guests = [];

  for (let index = start; index < all.length; index += 1) {
    const cells = all[index].map(cellText);
    const columns = headerColumns.hasHeader ? headerColumns : positionalColumns(cells);

    const name = pickCell(cells, columns.name);
    const rawCode = pickCell(cells, columns.countryCode);
    const rawPhone = pickCell(cells, columns.phone);
    const invitedBy = pickCell(cells, columns.invitedBy);
    const seats = countCell(pickCell(cells, columns.seats));
    const veg = countCell(pickCell(cells, columns.veg));
    const nonVeg = countCell(pickCell(cells, columns.nonVeg));
    const rawOther = pickCell(cells, columns.otherNumbers);
    const digits = rawPhone.replace(/\D/g, '');

    if (!name && !digits && !rawCode && !invitedBy && !rawOther && seats === '' && veg === '' && nonVeg === '') {
      continue; // blank line
    }

    const countryCode = normalizeDialCode(rawCode);
    let problem = '';
    if (!name) problem = 'No name';
    else if (!digits) problem = 'No phone number';
    else if (digits.length < 6 || digits.length > 15) problem = `Phone number looks wrong (${digits.length} digits)`;
    else if (rawCode && !countryCode) problem = `Country code "${rawCode}" not understood`;

    guests.push({
      line: index + 1,
      name,
      countryCode,
      phone: digits,
      invitedBy,
      seats,
      veg,
      nonVeg,
      phones: splitOtherNumbers(rawOther, countryCode),
      problem,
    });
  }

  return { rows: guests, columns: headerColumns, hasHeader: headerColumns.hasHeader };
}

/* ------------------------------ .xlsx reader ------------------------------ */

function readUint(bytes, offset, length) {
  let value = 0;
  for (let index = length - 1; index >= 0; index -= 1) value = value * 256 + bytes[offset + index];
  return value;
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

/** Central directory of a .xlsx (a plain zip) - name, method, size, offset. */
function zipEntries(bytes) {
  let end = -1;
  const stop = Math.max(0, bytes.length - 22 - 65535);
  for (let index = bytes.length - 22; index >= stop; index -= 1) {
    if (readUint(bytes, index, 4) === EOCD_SIGNATURE) {
      end = index;
      break;
    }
  }
  if (end < 0) throw new Error('That file is not a valid .xlsx workbook - save it again from Excel, or use CSV.');

  const count = readUint(bytes, end + 10, 2);
  let offset = readUint(bytes, end + 16, 4);
  const entries = [];

  for (let index = 0; index < count; index += 1) {
    if (readUint(bytes, offset, 4) !== CENTRAL_SIGNATURE) break;
    const method = readUint(bytes, offset + 10, 2);
    const compressedSize = readUint(bytes, offset + 20, 4);
    const nameLength = readUint(bytes, offset + 28, 2);
    const extraLength = readUint(bytes, offset + 30, 2);
    const commentLength = readUint(bytes, offset + 32, 2);
    const localOffset = readUint(bytes, offset + 42, 4);
    const name = new TextDecoder('utf-8').decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    entries.push({ name, method, compressedSize, localOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

async function unzipEntry(bytes, entry) {
  const local = entry.localOffset;
  if (readUint(bytes, local, 4) !== LOCAL_SIGNATURE) throw new Error('That .xlsx is damaged - save it again from Excel.');
  const nameLength = readUint(bytes, local + 26, 2);
  const extraLength = readUint(bytes, local + 28, 2);
  const start = local + 30 + nameLength + extraLength;
  const data = bytes.subarray(start, start + entry.compressedSize);

  if (entry.method === 0) return data;
  if (typeof DecompressionStream !== 'function') {
    throw new Error(
      'This browser cannot unzip .xlsx files - in Excel use Save As -> CSV (Comma delimited) and upload that, or paste the rows below.'
    );
  }

  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/* ---------------------------- tiny xml helpers ---------------------------- */

const XML_ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };

function safeCodePoint(code) {
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
}

function decodeXml(value) {
  return String(value)
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex) => safeCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, dec) => safeCodePoint(Number.parseInt(dec, 10)))
    .replace(/&(lt|gt|quot|apos|amp);/g, (_match, name) => XML_ENTITIES[name]);
}

function attributeOf(attributes, name) {
  const match = new RegExp(`\\b${name}="([^"]*)"`).exec(attributes || '');
  return match ? decodeXml(match[1]) : '';
}

/** Bodies of every `<tag ...>...</tag>` element inside `xml`. */
function textOfTags(xml, tag) {
  const pattern = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g');
  const texts = [];
  let match = pattern.exec(xml);
  while (match) {
    texts.push(decodeXml(match[1]));
    match = pattern.exec(xml);
  }
  return texts;
}

/** Attributes + body of every `<tag ...>...</tag>` element inside `xml`. */
function elementsOf(xml, tag) {
  const pattern = new RegExp(`<${tag}((?:\\s[^>]*)?)>([\\s\\S]*?)</${tag}>`, 'g');
  const found = [];
  let match = pattern.exec(xml);
  while (match) {
    found.push({ attributes: match[1] || '', body: match[2] });
    match = pattern.exec(xml);
  }
  return found;
}

/** `<si>` blocks -> the strings a worksheet refers to by index. */
function parseSharedStrings(xml) {
  if (!xml) return [];
  return elementsOf(xml, 'si').map((element) => textOfTags(element.body, 't').join(''));
}

/** 'A1' -> 0, 'AB12' -> 27. */
function columnIndex(reference) {
  const letters = String(reference === undefined || reference === null ? '' : reference)
    .replace(/[^A-Za-z]/g, '')
    .toUpperCase();
  if (!letters) return -1;
  let index = 0;
  for (const char of letters) index = index * 26 + (char.charCodeAt(0) - 64);
  return index - 1;
}

/** worksheet XML (+ shared strings) -> matrix of trimmed text cells. */
export function sheetXmlToRows(xml, sharedStrings) {
  const strings = sharedStrings || [];
  const source = String(xml === undefined || xml === null ? '' : xml);
  const rows = [];

  elementsOf(source, 'row').forEach((rowElement, fallbackIndex) => {
    const declared = Number.parseInt(attributeOf(rowElement.attributes, 'r'), 10);
    const rowNumber = Number.isFinite(declared) && declared > 0 ? declared - 1 : fallbackIndex;

    const cells = [];
    elementsOf(rowElement.body, 'c').forEach((cell) => {
      const index = columnIndex(attributeOf(cell.attributes, 'r'));
      const target = index >= 0 ? index : cells.length;
      const type = attributeOf(cell.attributes, 't');
      let value = '';

      if (type === 's') {
        const shared = textOfTags(cell.body, 'v')[0];
        value = shared ? strings[Number(shared)] || '' : '';
      } else if (type === 'inlineStr') {
        value = textOfTags(cell.body, 't').join('');
      } else {
        value = textOfTags(cell.body, 'v')[0] || '';
      }

      cells[target] = String(value).trim();
    });

    for (let index = 0; index < cells.length; index += 1) {
      if (cells[index] === undefined) cells[index] = '';
    }
    while (rows.length < rowNumber) rows.push([]);
    rows[rowNumber] = cells;
  });

  while (rows.length && !rows[rows.length - 1].some((cell) => cell)) rows.pop();
  return rows;
}

/** .xlsx ArrayBuffer -> matrix (the first worksheet only). */
export async function readXlsxRows(buffer) {
  const bytes = new Uint8Array(buffer);
  const entries = zipEntries(bytes);
  const sheet =
    entries.find((entry) => /^xl\/worksheets\/sheet1\.xml$/i.test(entry.name)) ||
    entries.find((entry) => /^xl\/worksheets\/[^/]+\.xml$/i.test(entry.name));
  if (!sheet) throw new Error('That workbook has no worksheet in it.');
  const shared = entries.find((entry) => /^xl\/sharedStrings\.xml$/i.test(entry.name));

  const decoder = new TextDecoder('utf-8');
  const sheetXml = decoder.decode(await unzipEntry(bytes, sheet));
  const sharedXml = shared ? decoder.decode(await unzipEntry(bytes, shared)) : '';
  return sheetXmlToRows(sheetXml, parseSharedStrings(sharedXml));
}

/** File from the picker -> matrix of cells. */
export async function readSpreadsheetFile(file) {
  if (!file) return [];
  if (file.size > MAX_FILE_BYTES) {
    throw new Error('That file is bigger than 8 MB - keep the guest sheet small, or paste just the rows.');
  }

  const name = String(file.name || '').toLowerCase();
  if (name.endsWith('.xls')) {
    throw new Error('Old .xls files cannot be read here - open it in Excel, then Save As -> .xlsx or CSV.');
  }
  if (name.endsWith('.xlsx') || name.endsWith('.xlsm')) {
    return readXlsxRows(await file.arrayBuffer());
  }
  return parseDelimitedRows(await file.text());
}

/* --------------------------- writing a workbook ---------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let value = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    value = CRC_TABLE[(value ^ bytes[index]) & 0xff] ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

function uint16(value) {
  const bytes = new Uint8Array(2);
  new DataView(bytes.buffer).setUint16(0, value, true);
  return bytes;
}

function uint32(value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value >>> 0, true);
  return bytes;
}

function concatBytes(chunks) {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const bytes = new Uint8Array(total);
  let offset = 0;
  chunks.forEach((chunk) => {
    bytes.set(chunk, offset);
    offset += chunk.length;
  });
  return bytes;
}

/** A tiny zip writer using stored entries - enough for an .xlsx workbook. */
function zipStore(files) {
  const encoder = new TextEncoder();
  const chunks = [];
  const entries = [];
  let offset = 0;

  files.forEach((file) => {
    const name = encoder.encode(file.name);
    const data = encoder.encode(file.text);
    const crc = crc32(data);
    const localOffset = offset;
    const header = concatBytes([
      uint32(0x04034b50),
      uint16(20),
      uint16(0x0800),
      uint16(0),
      uint16(0),
      uint16(0),
      uint32(crc),
      uint32(data.length),
      uint32(data.length),
      uint16(name.length),
      uint16(0),
    ]);
    chunks.push(header, name, data);
    offset += header.length + name.length + data.length;
    entries.push({ name, data, crc, localOffset });
  });

  const centralOffset = offset;
  entries.forEach((entry) => {
    const header = concatBytes([
      uint32(0x02014b50),
      uint16(20),
      uint16(20),
      uint16(0x0800),
      uint16(0),
      uint16(0),
      uint16(0),
      uint32(entry.crc),
      uint32(entry.data.length),
      uint32(entry.data.length),
      uint16(entry.name.length),
      uint16(0),
      uint16(0),
      uint16(0),
      uint16(0),
      uint32(0),
      uint32(entry.localOffset),
    ]);
    chunks.push(header, entry.name);
    offset += header.length + entry.name.length;
  });

  const end = concatBytes([
    uint32(0x06054b50),
    uint16(0),
    uint16(0),
    uint16(entries.length),
    uint16(entries.length),
    uint32(offset - centralOffset),
    uint32(centralOffset),
    uint16(0),
  ]);
  chunks.push(end);
  return concatBytes(chunks);
}

function xmlEscape(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function columnName(index) {
  let value = index + 1;
  let name = '';
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

/**
 * Rows -> a real .xlsx workbook (first sheet only). Cells are stored as inline
 * strings, so a phone number keeps its leading zero and no library is needed.
 */
export function rowsToXlsx(rows, options = {}) {
  const matrix = Array.isArray(rows) ? rows : [];
  const sheetName =
    String((options && options.sheetName) || 'Sheet1')
      .split('')
      .map((char) => ('\\/?*[]:'.includes(char) ? ' ' : char))
      .join('')
      .slice(0, 31) || 'Sheet1';
  const width = matrix.reduce((max, row) => Math.max(max, Array.isArray(row) ? row.length : 0), 0);
  const sheetRows = matrix
    .map((row, rowIndex) => {
      const cells = (Array.isArray(row) ? row : [])
        .map(
          (value, columnIndex) =>
            `<c r="${columnName(columnIndex)}${rowIndex + 1}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(
              value
            )}</t></is></c>`
        )
        .join('');
      return `<row r="${rowIndex + 1}">${cells}</row>`;
    })
    .join('');
  const cols =
    width > 0
      ? `<cols>${Array.from({ length: width }, (_unused, index) => `<col min="${index + 1}" max="${
          index + 1
        }" width="22" customWidth="1"/>`).join('')}</cols>`
      : '';
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${cols}<sheetData>${sheetRows}</sheetData></worksheet>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xmlEscape(
    sheetName
  )}" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
  const packageRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`;

  return zipStore([
    { name: '[Content_Types].xml', text: contentTypes },
    { name: '_rels/.rels', text: packageRels },
    { name: 'xl/workbook.xml', text: workbook },
    { name: 'xl/_rels/workbook.xml.rels', text: workbookRels },
    { name: 'xl/worksheets/sheet1.xml', text: sheet },
  ]);
}

/** Convenience wrapper: file -> { rows, columns, hasHeader }. */
export async function guestRowsFromFile(file) {
  return guestRowsFromTable(await readSpreadsheetFile(file));
}

/** Dial codes, longest first - handy when a number arrives without its code. */
export const DIAL_CODES_BY_LENGTH = COUNTRIES.map((country) => country.dial).sort((a, b) => b.length - a.length);

