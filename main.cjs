const { app, BrowserWindow, Menu, Tray, Notification, clipboard, dialog, ipcMain, nativeImage, net, powerMonitor, protocol, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { writeAtomic, readNotes, imageFile, idPattern, maxImageBytes, exportBackup, importBackup } = require('./store.cjs');

const iconPath = path.join(__dirname, 'ui', 'moon.png');
const restoreInterval = 30_000;
const notifications = new Set();

let window;
let tray;
let notesPath;
let imagesPath;
let notes;
let reminderTimer;
let quitting = false;
let pendingNote;
let nativeToasts;

app.setName('Moonlight Notes');

protocol.registerSchemesAsPrivileged([
  { scheme: 'moonlight-image', privileges: { standard: true, secure: true } }
]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  app.on('activate', () => showWindow());
  app.on('before-quit', () => { quitting = true; });
  app.whenReady().then(start).catch(error => {
    dialog.showErrorBox('Moonlight Notes', `Не удалось открыть приложение.\n\n${error.message}`);
    app.quit();
  });
}

function start() {
  app.setAppUserModelId(app.isPackaged ? 'Moonlight.Notes' : process.execPath);
  const programs = path.join('Microsoft', 'Windows', 'Start Menu', 'Programs', 'Moonlight Notes.lnk');
  nativeToasts = app.isPackaged && Notification.isSupported() &&
    [app.getPath('appData'), process.env.ProgramData].some(dir => dir && fs.existsSync(path.join(dir, programs)));
  const dataPath = app.getPath('userData');
  notesPath = path.join(dataPath, 'notes.json');
  imagesPath = path.join(dataPath, 'images');
  fs.mkdirSync(imagesPath, { recursive: true });
  notes = readNotes(notesPath);

  protocol.handle('moonlight-image', request => {
    const url = new URL(request.url);
    const id = url.pathname.slice(1);
    if (url.hostname !== 'local' || !idPattern.test(id)) return new Response(null, { status: 404 });
    return net.fetch(pathToFileURL(imageFile(imagesPath, id)).href);
  });
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  Menu.setApplicationMenu(null);

  registerActions();
  createWindow();
  tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 24 }));
  tray.setToolTip('Moonlight Notes');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Открыть Moonlight Notes', click: showWindow },
    { type: 'separator' },
    { label: 'Выйти', click: () => app.quit() }
  ]));
  tray.on('click', showWindow);
  tray.on('balloon-click', () => openNote(pendingNote));
  powerMonitor.on('resume', checkReminders);
  checkReminders();
}

function createWindow() {
  window = new BrowserWindow({
    title: 'Moonlight Notes', icon: iconPath, width: 1180, height: 790,
    minWidth: 650, minHeight: 540, backgroundColor: '#111019',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#13111b', symbolColor: '#e0d7ef', height: 43 },
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.once('ready-to-show', showWindow);
  window.on('close', event => {
    if (quitting) return;
    event.preventDefault();
    window.hide();
  });
  window.loadFile(path.join(__dirname, 'ui', 'index.html'));
}

function showWindow() {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function openNote(id) {
  showWindow();
  if (notes.some(note => note.id === id && !note.trashedAt)) window.webContents.send('notes:open', id);
}

function save(nextNotes) {
  writeAtomic(notesPath, JSON.stringify(nextNotes));
  notes = nextNotes;
}

function getNote(id, trashed = false) {
  const note = notes.find(entry => entry.id === id);
  if (!note || Boolean(note.trashedAt) !== trashed) throw new Error('Заметка не найдена.');
  return note;
}

function changeNote(note, patch) {
  const updated = { ...note, ...patch, updatedAt: Date.now() };
  save(notes.map(entry => entry.id === note.id ? updated : entry));
  return updated;
}

function deleteImage(id) {
  if (!idPattern.test(id) || notes.some(note => note.images.includes(id))) return;
  try {
    fs.rmSync(imageFile(imagesPath, id), { force: true });
  } catch (error) {
    console.error(error);
  }
}

function registerActions() {
  ipcMain.handle('notes:list', () => notes);
  ipcMain.handle('notes:create', () => {
    const now = Date.now();
    const note = {
      id: randomUUID(), title: '', body: '', images: [], pinned: false, reminder: null,
      createdAt: now, updatedAt: now, trashedAt: null
    };
    save([note, ...notes]);
    return note;
  });
  ipcMain.handle('notes:edit', (_event, id, patch) => {
    const fields = {};
    if (typeof patch.title === 'string') fields.title = patch.title.slice(0, 140);
    if (typeof patch.body === 'string') fields.body = patch.body.slice(0, 200_000);
    if (typeof patch.pinned === 'boolean') fields.pinned = patch.pinned;
    return changeNote(getNote(id), fields);
  });
  ipcMain.handle('notes:trash', (_event, id) => {
    const updated = changeNote(getNote(id), { trashedAt: Date.now() });
    scheduleReminders();
    return updated;
  });
  ipcMain.handle('notes:restore', (_event, id) => {
    const note = getNote(id, true);
    const reminder = note.reminder?.time > Date.now() || note.reminder?.fired ? note.reminder : null;
    const updated = changeNote(note, { trashedAt: null, reminder });
    scheduleReminders();
    return updated;
  });
  ipcMain.handle('notes:delete', (_event, id) => {
    const note = getNote(id, true);
    save(notes.filter(entry => entry.id !== id));
    note.images.forEach(deleteImage);
  });
  ipcMain.handle('notes:paste-image', (_event, id) => {
    const note = getNote(id);
    const image = clipboard.readImage();
    if (image.isEmpty()) return null;
    return attachImages(note, [image]);
  });
  ipcMain.handle('notes:choose-images', async (_event, id) => {
    const result = await dialog.showOpenDialog(window, {
      title: 'Добавить изображения', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Изображения PNG, JPEG', extensions: ['png', 'jpg', 'jpeg'] }]
    });
    if (result.canceled) return null;
    const note = getNote(id);
    checkImageCount(result.filePaths);
    const images = result.filePaths.map(filename => {
      if (fs.statSync(filename).size > maxImageBytes) throw new Error('Изображение слишком большое.');
      return nativeImage.createFromBuffer(fs.readFileSync(filename));
    });
    return attachImages(note, images);
  });
  ipcMain.handle('notes:drop-images', (_event, id, files) => {
    checkImageCount(files);
    return attachImages(getNote(id), files.map(file => {
      if (!(file instanceof ArrayBuffer) || file.byteLength > maxImageBytes) throw new Error('Изображение слишком большое.');
      return nativeImage.createFromBuffer(Buffer.from(file));
    }));
  });
  ipcMain.handle('notes:export', async () => {
    const result = await dialog.showSaveDialog(window, {
      title: 'Сохранить резервную копию', defaultPath: 'Moonlight Notes.moonlight',
      filters: [{ name: 'Резервная копия Moonlight', extensions: ['moonlight'] }]
    });
    if (result.canceled) return false;
    const root = path.dirname(notesPath).toLowerCase() + path.sep;
    if (path.resolve(result.filePath).toLowerCase().startsWith(root)) {
      throw new Error('Выбери папку вне хранилища Moonlight.');
    }
    exportBackup(result.filePath, notes, imagesPath);
    return true;
  });
  ipcMain.handle('notes:import', async () => {
    const result = await dialog.showOpenDialog(window, {
      title: 'Загрузить резервную копию', properties: ['openFile'],
      filters: [{ name: 'Резервная копия Moonlight', extensions: ['moonlight'] }]
    });
    if (result.canceled) return null;
    const added = importBackup(result.filePaths[0], notes, imagesPath, save);
    checkReminders();
    return { added, notes };
  });
  ipcMain.handle('notes:remove-image', (_event, id, imageId) => {
    const note = getNote(id);
    if (!note.images.includes(imageId)) return note;
    const updated = changeNote(note, { images: note.images.filter(image => image !== imageId) });
    deleteImage(imageId);
    return updated;
  });
  ipcMain.handle('notes:reminder', (_event, id, time) => {
    if (time !== null && (!Number.isFinite(time) || time <= Date.now())) {
      throw new Error('Выбери дату и время в будущем.');
    }
    const note = changeNote(getNote(id), { reminder: time === null ? null : { time, fired: false } });
    scheduleReminders();
    return note;
  });
  ipcMain.handle('notes:test-reminder', () => notify({ title: 'Проверка уведомлений', body: 'Напоминания Moonlight работают.' }, false));
}

function checkImageCount(images) {
  if (!Array.isArray(images) || !images.length || images.length > 10) {
    throw new Error('Можно добавить до 10 изображений за раз.');
  }
}
function attachImages(note, images) {
  const ids = [];
  try {
    for (const image of images) {
      if (image.isEmpty()) throw new Error('Не удалось прочитать изображение. Используй PNG или JPEG.');
      const { width, height } = image.getSize();
      if (width * height > 40_000_000) throw new Error('Изображение слишком большое.');
      const png = image.toPNG();
      if (png.length > maxImageBytes) throw new Error('Изображение слишком большое.');
      const id = randomUUID();
      writeAtomic(imageFile(imagesPath, id), png);
      ids.push(id);
    }
    return changeNote(note, { images: [...note.images, ...ids] });
  } catch (error) {
    ids.forEach(deleteImage);
    throw error;
  }
}

function scheduleReminders() {
  clearTimeout(reminderTimer);
  const upcoming = notes.filter(note => !note.trashedAt && note.reminder && !note.reminder.fired);
  if (!upcoming.length) return;
  const next = upcoming.reduce((earliest, note) => Math.min(earliest, note.reminder.time), Infinity);
  reminderTimer = setTimeout(checkReminders, Math.min(restoreInterval, Math.max(0, next - Date.now())));
}

function checkReminders() {
  const now = Date.now();
  const due = notes.filter(note => !note.trashedAt && note.reminder && !note.reminder.fired && note.reminder.time <= now);
  try {
    if (due.length) {
      const dueIds = new Set(due.map(note => note.id));
      save(notes.map(note => dueIds.has(note.id)
        ? { ...note, reminder: { ...note.reminder, fired: true } }
        : note));
      window.webContents.send('notes:due', due.map(note => ({ id: note.id, time: note.reminder.time })));
      due.forEach(note => notify(note));
    }
  } catch (error) {
    console.error(error);
    clearTimeout(reminderTimer);
    reminderTimer = setTimeout(checkReminders, restoreInterval);
    return;
  }
  scheduleReminders();
}

function notify(note, reminder = true) {
  const title = note.title.trim() || 'Без названия';
  const content = note.body.trim().replace(/\s+/g, ' ').slice(0, 180);
  const summary = reminder ? 'Напоминание · Moonlight Notes' : 'Moonlight Notes';
  const body = content ? `${title}\n${content}` : title;
  const showBalloon = () => {
    pendingNote = note.id;
    tray.displayBalloon({ title: summary, content: body, icon: iconPath, iconType: 'custom' });
  };
  if (!nativeToasts) {
    showBalloon();
    return;
  }
  const notification = new Notification({ title: summary, body, icon: iconPath });
  notifications.add(notification);
  const release = () => notifications.delete(notification);
  notification.once('click', () => {
    release();
    openNote(note.id);
  });
  notification.once('close', release);
  notification.once('failed', () => {
    release();
    showBalloon();
  });
  notification.show();
}

