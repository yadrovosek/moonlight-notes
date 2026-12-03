const api = window.moonlight;
const $ = selector => document.querySelector(selector);
const notes = new Map();
const fields = { title: $('#note-title'), body: $('#note-body') };
const search = $('#search');
const list = $('#notes');
const reminderDialog = $('#reminder-dialog');
const reminderTime = $('#reminder-time');
const imageDialog = $('#image-dialog');
const backupDialog = $('#backup-dialog');
const filters = [...document.querySelectorAll('[data-filter]')];
const filterLabels = { all: 'Все заметки', reminders: 'Напоминания', trash: 'Корзина' };
const emptyLabels = { all: 'Пока нет заметок', reminders: 'Нет напоминаний', trash: 'Корзина пуста' };
let filter = 'all';
const drafts = new Map();
const reminderDate = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
const creationDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
const plurals = new Intl.PluralRules('ru');
let selectedId;
let toastTimer;


function icon(name) {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  const use = document.createElementNS(namespace, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.append(use);
  return svg;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function label(note) {
  return note.title.trim() || 'Без названия';
}

function notesInView() {
  const values = [...notes.values()].filter(note => {
    if (filter === 'trash') return Boolean(note.trashedAt);
    if (note.trashedAt) return false;
    return filter !== 'reminders' || Boolean(note.reminder);
  });
  return values.sort((a, b) => {
    if (filter === 'trash') return b.trashedAt - a.trashedAt;
    if (filter === 'reminders') {
      return Number(a.reminder.fired) - Number(b.reminder.fired) ||
        (a.reminder.fired ? b.reminder.time - a.reminder.time : a.reminder.time - b.reminder.time);
    }
    return Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt;
  });
}

function setFilter(next, id, show = false) {
  filter = next;
  search.value = '';
  for (const button of filters) button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
  $('#list-label').textContent = filterLabels[filter];
  $('#empty-heading').textContent = emptyLabels[filter];
  $('#empty-new').hidden = filter !== 'all';
  selectNote(id || notesInView()[0]?.id, show);
}

function renderList() {
  const query = search.value.trim().toLocaleLowerCase('ru');
  const cards = notesInView().filter(note =>
    !query || (label(note) + '\n' + note.body).toLocaleLowerCase('ru').includes(query));
  $('#note-count').textContent = String(cards.length);
  const items = cards.map(note => {
    const card = element('button', 'note-card');
    card.dataset.id = note.id;
    card.setAttribute('aria-current', String(note.id === selectedId));
    const heading = element('span', 'note-card-heading');
    heading.append(element('strong', '', label(note)));
    if (note.pinned) heading.append(icon('pin'));
    const preview = note.body.trim().replace(/\s+/g, ' ') || (note.images.length ? 'Изображение' : 'Пустая заметка');
    card.append(heading, element('span', 'note-card-preview', preview));
    if (note.reminder && !note.trashedAt && (!note.reminder.fired || filter === 'reminders')) {
      const prefix = note.reminder.fired ? 'Сработало · ' : '';
      card.append(element('span', 'note-card-time', prefix + reminderDate.format(note.reminder.time)));
    }
    return card;
  });
  const focused = list.contains(document.activeElement) ? document.activeElement.dataset.id : null;
  list.replaceChildren(...items);
  if (focused) items.find(item => item.dataset.id === focused)?.focus({ preventScroll: true });
  if (!items.length && query) list.append(element('p', '', 'Ничего не найдено'));
}

function setSaveStatus(text, error = false) {
  const status = $('#save-status');
  status.dataset.error = String(error);
  status.querySelector('span').textContent = text;
}

function selectNote(id, show = true) {
  const note = notes.get(id);
  selectedId = note?.id;
  $('#editor').hidden = !note;
  $('#empty').hidden = Boolean(note);
  if (show) document.body.dataset.view = 'editor';
  if (!note) {
    $('#breadcrumb').textContent = filterLabels[filter];
    renderList();
    return;
  }
  const draft = drafts.get(note.id);
  const trashed = Boolean(note.trashedAt);
  fields.title.value = draft?.title?.value ?? note.title;
  fields.body.value = draft?.body?.value ?? note.body;
  fields.title.readOnly = trashed;
  fields.body.readOnly = trashed;
  $('.tool-group').hidden = trashed;
  $('#edit-actions').hidden = trashed;
  $('#trash-actions').hidden = !trashed;
  $('#note-date').textContent = creationDate.format(note.createdAt);
  $('.writing-area').scrollTop = 0;
  setSaveStatus(draft ? 'Есть несохранённые изменения' : 'Сохранено', Boolean(draft));
  renderNoteDetails(note);
  renderImages(note);
  renderList();
}

function renderNoteDetails(note) {
  $('#breadcrumb').textContent = label(note);
  const pin = $('#pin');
  pin.setAttribute('aria-pressed', String(note.pinned));
  pin.title = note.pinned ? 'Открепить заметку' : 'Закрепить заметку';
  pin.setAttribute('aria-label', pin.title);
  const reminder = note.reminder;
  $('#reminder').dataset.active = String(Boolean(reminder));
  $('#reminder-label').textContent = reminder
    ? reminderDate.format(reminder.time)
    : 'Напомнить';
  $('#due').hidden = Boolean(note.trashedAt) || !reminder?.fired;
  $('#due span').textContent = reminder?.fired ? `Напоминание сработало · ${reminderDate.format(reminder.time)}` : '';
  const count = fields.body.value.trim().match(/\S+/g)?.length || 0;
  const unit = { one: 'слово', few: 'слова' }[plurals.select(count)] || 'слов';
  $('#word-count').textContent = `${count} ${unit}`;
}

function renderImages(note) {
  const images = $('#images');
  images.hidden = !note.images.length;
  images.replaceChildren(...note.images.map((id, index) => {
    const source = `moonlight-image://local/${id}`;
    const card = element('div', 'image-card');
    const view = element('button', 'image-preview');
    view.setAttribute('aria-label', `Открыть изображение ${index + 1}`);
    const img = element('img');
    img.src = source;
    img.loading = 'lazy';
    img.alt = '';
    view.append(img);
    view.addEventListener('click', () => {
      imageDialog.querySelector('img').src = source;
      imageDialog.showModal();
    });
    const remove = element('button', 'icon-button danger');
    remove.setAttribute('aria-label', `Убрать изображение ${index + 1}`);
    remove.title = 'Убрать изображение';
    remove.append(icon('close'));
    remove.addEventListener('click', () => attempt(async () => {
      accept(await api.removeImage(note.id, id));
      toast('Изображение убрано');
    }));
    card.append(view);
    if (!note.trashedAt) card.append(remove);
    return card;
  }));
}

function accept(note, updateImages = true) {
  notes.set(note.id, note);
  if (note.id === selectedId) {
    renderNoteDetails(note);
    if (updateImages) renderImages(note);
  }
  renderList();
}

function toast(message) {
  const node = $('#toast');
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, 3600);
}

async function attempt(action) {
  try {
    await action();
  } catch (error) {
    const message = error.message.split('Error: ').at(-1) || 'Действие не выполнено';
    const box = $('dialog[open] .dialog-error');
    if (box) {
      box.textContent = message;
      box.hidden = false;
    } else toast(message);
  }
}

function createNote() {
  attempt(async () => {
    const note = await api.create();
    notes.set(note.id, note);
    setFilter('all', note.id, true);
    fields.title.focus();
  });
}

function pasteImage() {
  if (!selectedId || notes.get(selectedId).trashedAt) return;
  const id = selectedId;
  attempt(async () => {
    const result = await api.pasteImage(id);
    if (!result) {
      toast('В буфере обмена нет изображения');
      return;
    }
    accept(result);
    toast('Изображение вставлено');
  });
}

function dateInputValue(time) {
  const date = new Date(time);
  return new Date(time - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function showReminderDialog() {
  const note = notes.get(selectedId);
  const nextMinute = (Math.floor(Date.now() / 60_000) + 1) * 60_000;
  reminderDialog.dataset.id = note.id;
  reminderTime.min = dateInputValue(nextMinute);
  reminderTime.value = dateInputValue(note.reminder?.time >= nextMinute ? note.reminder.time : nextMinute + 59 * 60_000);
  $('#clear-reminder').hidden = !note.reminder;
  reminderDialog.querySelector('.dialog-error').hidden = true;
  reminderDialog.showModal();
  reminderTime.focus();
}

async function updateReminder(time) {
  const id = reminderDialog.dataset.id;
  const updated = await api.reminder(id, time);
  reminderDialog.close();
  accept(updated, false);
  if (filter === 'reminders' && !time) selectNote(notesInView()[0]?.id);
  toast(time ? 'Напоминание установлено' : 'Напоминание снято');
}

$('#new-note').addEventListener('click', createNote);
$('#empty-new').addEventListener('click', createNote);
$('#back').addEventListener('click', () => {
  document.body.dataset.view = 'list';
  list.querySelector('[aria-current="true"]')?.focus();
});
search.addEventListener('input', renderList);
filters.forEach(button => button.addEventListener('click', () => setFilter(button.dataset.filter)));
list.addEventListener('click', event => {
  const card = event.target.closest('.note-card');
  if (card) selectNote(card.dataset.id);
});
$('#pin').addEventListener('click', () => attempt(async () => {
  const note = notes.get(selectedId);
  accept(await api.edit(note.id, { pinned: !note.pinned }), false);
}));
$('#delete').addEventListener('click', () => attempt(async () => {
  const id = selectedId;
  await flushDraft(id);
  const updated = await api.trash(id);
  notes.set(id, updated);
  if (selectedId === id) selectNote(notesInView()[0]?.id);
  else renderList();
  toast('Заметка в корзине');
}));
$('#restore-note').addEventListener('click', () => attempt(async () => {
  const updated = await api.restore(selectedId);
  notes.set(updated.id, updated);
  setFilter('all', updated.id, true);
  toast('Заметка восстановлена');
}));
$('#purge-note').addEventListener('click', () => {
  const popup = $('#delete-dialog');
  popup.dataset.id = selectedId;
  popup.returnValue = 'cancel';
  $('#delete-name').textContent = label(notes.get(selectedId));
  popup.showModal();
});
$('#delete-dialog').addEventListener('close', event => {
  const popup = event.currentTarget;
  if (popup.returnValue !== 'delete') return;
  const id = popup.dataset.id;
  attempt(async () => {
    await api.delete(id);
    notes.delete(id);
    if (selectedId === id) selectNote(notesInView()[0]?.id);
    else renderList();
    toast('Заметка удалена навсегда');
  });
});

$('#paste-image').addEventListener('click', pasteImage);
$('#choose-images').addEventListener('click', () => attempt(async () => {
  const updated = await api.chooseImages(selectedId);
  if (updated) accept(updated);
}));
$('#snooze').addEventListener('click', () => attempt(async () => {
  accept(await api.reminder(selectedId, Date.now() + 10 * 60_000), false);
  toast('Напоминание отложено на 10 минут');
}));
$('#backup').addEventListener('click', () => {
  backupDialog.querySelector('.dialog-error').hidden = true;
  backupDialog.showModal();
});
$('#export-backup').addEventListener('click', () => attempt(async () => {
  for (const id of drafts.keys()) await flushDraft(id);
  if (await api.exportBackup()) {
    backupDialog.close();
    toast('Резервная копия сохранена');
  }
}));
$('#import-backup').addEventListener('click', () => attempt(async () => {
  const result = await api.importBackup();
  if (!result) return;
  for (const note of result.notes) notes.set(note.id, note);
  selectNote(selectedId || notesInView()[0]?.id, false);
  backupDialog.close();
  toast(result.added ? 'Заметок загружено: ' + result.added : 'Все заметки из копии уже есть');
}));
$('#reminder').addEventListener('click', showReminderDialog);
$('#clear-reminder').addEventListener('click', () => attempt(() => updateReminder(null)));
$('#reminder-form').addEventListener('submit', event => {
  event.preventDefault();
  attempt(() => updateReminder(new Date(reminderTime.value).getTime()));
});
$('#test-reminder').addEventListener('click', () => attempt(async () => {
  await api.testReminder();
  toast('Тестовое уведомление отправлено');
}));
document.querySelectorAll('[data-close]').forEach(button => {
  button.addEventListener('click', () => button.closest('dialog').close());
});

async function flushDraft(id) {
  const pending = drafts.get(id);
  if (!pending) return;
  const snapshot = Object.entries(pending);
  const patch = Object.fromEntries(snapshot.map(([field, entry]) => [field, entry.value]));
  if (id === selectedId) setSaveStatus('Сохраняется…');
  try {
    const updated = await api.edit(id, patch);
    for (const [field, entry] of snapshot) {
      if (pending[field] === entry) delete pending[field];
    }
    if (!Object.keys(pending).length && drafts.get(id) === pending) drafts.delete(id);
    accept(updated, false);
    if (id === selectedId && !drafts.has(id)) setSaveStatus('Сохранено');
  } catch (error) {
    if (id === selectedId && drafts.has(id)) setSaveStatus('Ошибка сохранения · Ctrl+S для повтора', true);
    throw error;
  }
}

for (const [field, input] of Object.entries(fields)) {
  input.addEventListener('input', () => {
    const id = selectedId;
    if (!drafts.has(id)) drafts.set(id, {});
    drafts.get(id)[field] = { value: input.value };
    attempt(() => flushDraft(id));
  });
}

const editor = $('#editor');
const hasFiles = event => [...event.dataTransfer.types].includes('Files');
document.addEventListener('dragover', event => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  const canDrop = editor.contains(event.target) && selectedId && !notes.get(selectedId).trashedAt;
  editor.dataset.drag = String(Boolean(canDrop));
  event.dataTransfer.dropEffect = canDrop ? 'copy' : 'none';
});
document.addEventListener('dragleave', event => {
  if (!event.relatedTarget || !editor.contains(event.relatedTarget)) editor.dataset.drag = 'false';
});
document.addEventListener('drop', event => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  editor.dataset.drag = 'false';
  const id = selectedId;
  if (!id || !editor.contains(event.target) || notes.get(id).trashedAt) return;
  const files = [...event.dataTransfer.files];
  attempt(async () => {
    if (!files.length || files.length > 10) throw new Error('Можно добавить до 10 изображений за раз.');
    if (files.some(file => file.size > 32 * 1024 * 1024)) throw new Error('Изображение слишком большое.');
    const contents = await Promise.all(files.map(file => file.arrayBuffer()));
    accept(await api.dropImages(id, contents));
  });
});

document.addEventListener('keydown', event => {
  if (!event.ctrlKey || event.altKey || event.repeat || document.querySelector('dialog[open]')) return;
  if (event.code === 'KeyN') {
    event.preventDefault();
    createNote();
  }
  if (event.code === 'KeyS') {
    event.preventDefault();
    attempt(() => flushDraft(selectedId));
  }
  if (event.code === 'KeyF') {
    event.preventDefault();
    document.body.dataset.view = 'list';
    search.focus();
    search.select();
  }
});
document.addEventListener('paste', event => {
  if (!selectedId || notes.get(selectedId).trashedAt || $('#editor').hidden || search === event.target || document.querySelector('dialog[open]')) return;
  if ([...(event.clipboardData?.items || [])].some(item => item.type.startsWith('image/'))) {
    event.preventDefault();
    pasteImage();
  }
});

api.onDue(due => {
  for (const { id, time } of due) {
    const note = notes.get(id);
    if (note?.reminder?.time === time) accept({ ...note, reminder: { time, fired: true } }, false);
  }
});
api.onOpen(id => { if (notes.get(id) && !notes.get(id).trashedAt) setFilter('all', id, true); });

attempt(async () => {
  const saved = await api.list();
  for (const note of saved) notes.set(note.id, note);
  document.body.dataset.view = 'list';
  setFilter('all');
});

