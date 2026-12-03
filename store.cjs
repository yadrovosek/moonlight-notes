const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const maxImageBytes = 32 * 1024 * 1024;
const maxBackupBytes = 256 * 1024 * 1024;
const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function writeAtomic(filename, content) {
  const temp = path.join(path.dirname(filename), `.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temp, content, { flag: 'wx', flush: true });
    fs.renameSync(temp, filename);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

function normalizeNotes(value) {
  if (!Array.isArray(value)) throw new Error('В файле нет списка заметок.');
  const ids = new Set();
  return value.map(note => {
    if (!note || typeof note.id !== 'string' || !idPattern.test(note.id) || ids.has(note.id) ||
        typeof note.title !== 'string' || note.title.length > 140 ||
        typeof note.body !== 'string' || note.body.length > 200_000 ||
        !Array.isArray(note.images) || !note.images.every(id => typeof id === 'string' && idPattern.test(id)) ||
        typeof note.pinned !== 'boolean' || !validDate(note.createdAt) || !validDate(note.updatedAt) ||
        (note.trashedAt != null && !validDate(note.trashedAt)) ||
        (note.reminder != null && (!validDate(note.reminder.time) || typeof note.reminder.fired !== 'boolean'))) {
      throw new Error('Файл содержит повреждённую заметку.');
    }
    ids.add(note.id);
    return {
      id: note.id,
      title: note.title,
      body: note.body,
      images: [...new Set(note.images)],
      pinned: note.pinned,
      reminder: note.reminder == null ? null : { time: note.reminder.time, fired: note.reminder.fired },
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      trashedAt: note.trashedAt ?? null
    };
  });
}

function validDate(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
}

function readNotes(filename) {
  return fs.existsSync(filename) ? normalizeNotes(JSON.parse(fs.readFileSync(filename, 'utf8'))) : [];
}

function imageFile(imagesDir, id) {
  return path.join(imagesDir, `${id}.png`);
}

function exportBackup(filename, notes, imagesDir) {
  const images = Object.create(null);
  let size = Buffer.byteLength(JSON.stringify(notes));
  for (const id of new Set(notes.flatMap(note => note.images))) {
    const data = fs.readFileSync(imageFile(imagesDir, id));
    size += Math.ceil(data.length / 3) * 4 + 50;
    if (size > maxBackupBytes) throw new Error('Копия превышает 256 МБ.');
    images[id] = data.toString('base64');
  }
  const content = JSON.stringify({ format: 'moonlight-notes', version: 1, notes, images });
  if (Buffer.byteLength(content) > maxBackupBytes) throw new Error('Копия превышает 256 МБ.');
  writeAtomic(filename, content);
}

function importBackup(filename, current, imagesDir, save) {
  if (fs.statSync(filename).size > maxBackupBytes) throw new Error('Копия превышает 256 МБ.');
  let backup;
  try {
    backup = JSON.parse(fs.readFileSync(filename, 'utf8'));
  } catch {
    throw new Error('Не удалось прочитать файл резервной копии.');
  }
  if (backup?.format !== 'moonlight-notes' || backup.version !== 1 || !backup.images || Array.isArray(backup.images) || typeof backup.images !== 'object') {
    throw new Error('Выбери резервную копию Moonlight Notes.');
  }
  const ids = new Set(current.map(note => note.id));
  const incoming = normalizeNotes(backup.notes).filter(note => !ids.has(note.id));
  if (!incoming.length) return 0;
  const remappedImages = new Map();
  const written = [];
  try {
    for (const note of incoming) {
      note.images = note.images.map(id => {
        if (remappedImages.has(id)) return remappedImages.get(id);
        const encoded = backup.images[id];
        if (typeof encoded !== 'string' || encoded.length > Math.ceil(maxImageBytes / 3) * 4) {
          throw new Error('В копии отсутствует вложение или превышен лимит размера.');
        }
        const data = Buffer.from(encoded, 'base64');
        if (data.length < 33 || data.length > maxImageBytes || !data.subarray(0, 8).equals(pngHeader) ||
            data.toString('base64') !== encoded || data.readUInt32BE(16) * data.readUInt32BE(20) > 40_000_000 ||
            !data.readUInt32BE(16) || !data.readUInt32BE(20)) {
          throw new Error('В копии есть повреждённое изображение.');
        }
        const nextId = randomUUID();
        const target = imageFile(imagesDir, nextId);
        writeAtomic(target, data);
        written.push(target);
        remappedImages.set(id, nextId);
        return nextId;
      });
    }
    save([...current, ...incoming]);
  } catch (error) {
    written.forEach(target => {
      try { fs.rmSync(target, { force: true }); } catch (cleanupError) { console.error(cleanupError); }
    });
    throw error;
  }
  return incoming.length;
}

module.exports = { writeAtomic, readNotes, imageFile, idPattern, maxImageBytes, exportBackup, importBackup };
