// Packs parsed docs into one block of bytes that is searched in small pieces. Docs that only change with their version
// (packages, installed plugins, Unity's page list) are packed once into a file shared by all sessions; a search reads
// the few pieces it needs, which the operating system keeps in its file cache. Only the word list stays in memory.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { tokenize } = require('./bm25');

/** Saved files not opened for this long are deleted: their package, plugin or Unity version is gone. */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

/** A hash of this code, part of every file's name, so a changed parser or format never reads an old file. */
const CODE = sha1(fs.readdirSync(__dirname).filter(f => f.endsWith('.js')).sort().map(f => fs.readFileSync(path.join(__dirname, f), 'utf8')).join('\0'));

/**
 * Hashes a text.
 * @param {string} text The text.
 * @returns {string} The SHA-1 in hexadecimal.
 */
function sha1(text) {
  return crypto.createHash('sha1').update(text).digest('hex');
}

/**
 * The folder of the saved files: `$XDG_CACHE_HOME/knowledge-index`, else `~/.cache/knowledge-index`, on every system.
 * @returns {string} The folder path; it may not exist yet.
 */
function cacheDir() {
  return path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'knowledge-index');
}

/**
 * Packs records with the word lists to rank them: a 4-byte length, a JSON header of that length, then the token count of
 * each record, the end of each record, the word lists and the records as JSON.
 * @param {any[]} records What to return for each document; must be JSON values.
 * @param {(record: any, i: number) => string} textOf The text a record is ranked by; not kept.
 * @param {any} [extra] More data to keep in memory with the word list; must be a JSON value.
 * @returns {Buffer} The bytes for {@link Part}.
 */
function pack(records, textOf, extra = null) {
  const lengths = new Int32Array(records.length);
  const ends = new Float64Array(records.length);
  const lists = new Map();
  const counts = new Map();
  let total = 0;
  let end = 0;
  const bodies = records.map((record, i) => {
    const tokens = tokenize(textOf(record, i));
    counts.clear();
    for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
    for (const [t, tf] of counts) {
      let list = lists.get(t);
      if (!list) lists.set(t, (list = []));
      list.push(i, tf);
    }
    lengths[i] = tokens.length;
    total += tokens.length;
    const body = Buffer.from(JSON.stringify(record));
    ends[i] = end += body.length;
    return body;
  });
  const postings = [...lists.values()].map(list => Buffer.from(Int32Array.from(list).buffer));
  const body = Buffer.concat([Buffer.from(lengths.buffer), Buffer.from(ends.buffer), ...postings, ...bodies]);
  const header = Buffer.from(JSON.stringify({ size: records.length, total, bytes: body.length, words: [...lists].map(([t, list]) => [t, list.length]), extra }));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(header.length);
  return Buffer.concat([length, header, body]);
}

/** Packed records, in memory or in an open file. */
class Part {
  /**
   * Reads the header and the token counts; the rest is read when needed.
   * @param {(at: number, length: number) => Buffer} read Returns a copy of some of the bytes {@link pack} made, alone in its memory.
   * @param {number} bytes How many bytes there are. Throws when that is not what the header says.
   */
  constructor(read, bytes) {
    const headerLength = read(0, 4).readUInt32LE(0);
    if (4 + headerLength > bytes) throw new Error('Not a packed index');
    const header = JSON.parse(read(4, headerLength).toString());
    let at = 4 + headerLength;
    if (at + header.bytes !== bytes) throw new Error('Incomplete packed index');
    /** @type {(at: number, length: number) => Buffer} Reads some of the bytes. */
    this.read = read;
    /** @type {number} The number of records. */
    this.size = header.size;
    /** @type {number} The token count of all records. */
    this.total = header.total;
    /** @type {any} What the packer kept next to the records. */
    this.extra = header.extra;
    /** @type {Int32Array} The token count of each record. */
    this.lengths = new Int32Array(read(at, 4 * this.size).buffer);
    at += 4 * this.size;
    /** @type {Float64Array} Where each record ends, from {@link Part#records}. */
    this.ends = new Float64Array(read(at, 8 * this.size).buffer);
    at += 8 * this.size;
    /** @type {Map<string, [number, number]>} Where the list of each token starts, and how many numbers it has. */
    this.words = new Map();
    for (const [token, count] of header.words) {
      this.words.set(token, [at, count]);
      at += 4 * count;
    }
    /** @type {number} Where the records start. */
    this.records = at;
  }

  /**
   * Reads the records a token occurs in.
   * @param {string} token The token.
   * @returns {Int32Array} Record index and term frequency pairs; empty for an unknown token.
   */
  postings(token) {
    const [at, count] = this.words.get(token) ?? [0, 0];
    return new Int32Array(this.read(at, 4 * count).buffer);
  }

  /**
   * Reads one record.
   * @param {number} i The record's index.
   * @returns {any} The record as it was packed.
   */
  record(i) {
    const from = i ? this.ends[i - 1] : 0;
    return JSON.parse(this.read(this.records + from, this.ends[i] - from).toString());
  }

  /** Closes the file, if there is one. The part cannot be used after that. */
  close() {}
}

/**
 * Searches packed bytes in memory.
 * @param {Buffer} data The bytes of {@link pack}.
 * @returns {Part} The part.
 */
function memoryPart(data) {
  return new Part((at, length) => Buffer.from(new Uint8Array(data.subarray(at, at + length)).buffer), data.length);
}

/**
 * Opens a saved file.
 * @param {string} file The file path.
 * @returns {Part|null} The part, or `null` when the file is missing, cut short or damaged at its start.
 */
function openPart(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const part = new Part((at, length) => {
      const out = Buffer.allocUnsafeSlow(length);
      if (length && fs.readSync(fd, out, 0, length, at) !== length) throw new Error(`Cannot read ${file}`);
      return out;
    }, fs.fstatSync(fd).size);
    part.close = () => fs.closeSync(fd);
    return part;
  } catch {
    if (fd !== undefined) fs.closeSync(fd);
    return null;
  }
}

/**
 * Opens the saved file for some docs; packs and saves them first when there is none. When saving fails, for example on
 * a full disk, the part stays in memory.
 * @param {string} key What the docs are made from: any change to them must change it.
 * @param {() => Buffer|Promise<Buffer>} build Packs the docs.
 * @returns {Promise<Part>} The part.
 */
async function savedPart(key, build) {
  const dir = cacheDir();
  const file = path.join(dir, `${sha1(CODE + key)}.idx`);
  const saved = openPart(file);
  if (saved) {
    // The time tells the cleanup below that the file is in use.
    try { fs.utimesSync(file, new Date(), new Date()); } catch { /* Read-only: it is only cleaned up sooner. */ }
    return saved;
  }
  const data = await build();
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (const name of fs.readdirSync(dir)) {
      const old = path.join(dir, name);
      if (/\.(idx|tmp)$/.test(name) && Date.now() - fs.statSync(old).mtimeMs > KEEP_MS) fs.rmSync(old, { force: true });
    }
    fs.writeFileSync(temp, data);
    // Renaming makes the file appear whole or not at all, also when two sessions save it at once.
    fs.renameSync(temp, file);
  } catch {
    try { fs.rmSync(temp, { force: true }); } catch { /* The cleanup gets it later. */ }
  }
  return openPart(file) ?? memoryPart(data);
}

module.exports = { cacheDir, memoryPart, pack, savedPart };
