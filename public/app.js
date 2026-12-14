import { calculateBatch, formatNumber, parseDecimal } from './calculator.js';

const byId = (id) => document.getElementById(id);
const select = byId('recipe-select');
const massField = byId('mass');
const massHelp = byId('mass-help');
const items = byId('recipe-items');
const editor = byId('editor');
const form = byId('recipe-form');
const recipeName = byId('recipe-name');
const rows = byId('ingredients');
const save = byId('save-recipe');
const resolveConflict = byId('resolve-conflict');
const conflictPreview = byId('conflict-preview');
const addIngredient = byId('add-ingredient');
let recipes = [];
let loaded = false;
let draft = null;
let dirty = false;
let busy = false;
let conflict = false;
let latest = null;
let createOnNavigation = false;
let loadSequence = 0;
let canEdit = false;
let editorConfigured = false;
const editNumberFormat = new Intl.NumberFormat('ru-RU', {
  useGrouping: false,
  maximumSignificantDigits: 17,
});

function showMessage(element, message = '') {
  element.textContent = message;
  element.hidden = !message;
}

async function request(path = '', method = 'GET', body, base = '/api/recipes') {
  const options = { method };
  if (body !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  const response = await fetch(base + path, options);
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) {
    const error = new Error(data?.error ?? 'Сервер недоступен. Попробуйте ещё раз.');
    error.status = response.status;
    throw error;
  }
  return data;
}

function updateAccess(status) {
  canEdit = status.canEdit;
  editorConfigured = status.configured;
  byId('editor-login').hidden = canEdit || !editorConfigured;
  byId('editor-logout').hidden = !canEdit;
  byId('add-recipe').hidden = !canEdit;
  renderRecipes();
  syncEditorControls();
}

function showScreen() {
  const screen = location.hash === '#recipes' ? 'recipes' : 'calculator';
  for (const id of ['calculator', 'recipes']) {
    const active = id === screen;
    byId(id).hidden = !active;
    if (active) byId('nav-' + id).setAttribute('aria-current', 'page');
    else byId('nav-' + id).removeAttribute('aria-current');
  }
  if (screen === 'recipes' && createOnNavigation && canEdit) {
    createOnNavigation = false;
    openEditor();
  }
}

function renderCalculation() {
  const recipe = recipes.find(({ id }) => id === Number(select.value));
  const value = massField.value.trim();
  const mass = parseDecimal(value);
  const result = recipe && mass !== null ? calculateBatch(mass, recipe.ingredients) : null;
  const invalid = Boolean(value && mass === null);
  const tooLarge = Boolean(recipe && mass !== null && result === null);
  massField.setAttribute('aria-invalid', String(invalid || tooLarge));
  massHelp.classList.toggle('error', invalid || tooLarge);
  if (invalid) massHelp.textContent = 'Введите массу больше нуля, например 0,5.';
  else if (tooLarge) massHelp.textContent = 'Масса слишком велика для расчёта.';
  else massHelp.textContent = 'Вес пасты до внесения добавок.';
  byId('results').hidden = !result;
  byId('total-line').hidden = !result;
  byId('total-detail').hidden = !result;
  showMessage(byId('total-placeholder'), result ? '' : recipe ? 'Введите массу основы' : 'Выберите рецептуру');
  if (!result) return;
  const resultRows = result.amounts.map(({ name, gramsPerKg, grams }) => {
    const row = document.createElement('tr');
    for (const value of [name, formatNumber(gramsPerKg), formatNumber(grams)]) {
      row.insertCell().textContent = value;
    }
    return row;
  });
  byId('result-rows').replaceChildren(...resultRows);
  byId('total').textContent = formatNumber(result.totalKg);
}

function renderRecipes(preferredId = Number(select.value)) {
  const options = recipes.map(({ id, name }) => new Option(name, String(id)));
  select.replaceChildren(...(options.length ? options : [new Option('Нет рецептур', '')]));
  select.disabled = !options.length;
  if (recipes.some(({ id }) => id === preferredId)) select.value = String(preferredId);
  byId('empty-calculator').hidden = !loaded || recipes.length > 0;
  byId('list-empty').hidden = !loaded || recipes.length > 0;
  const nodes = recipes.map((recipe) => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    const name = document.createElement('span');
    const count = document.createElement('span');
    button.className = 'recipe-link';
    button.type = 'button';
    button.disabled = !canEdit;
    button.setAttribute('aria-pressed', String(draft?.id === recipe.id));
    button.addEventListener('click', () => openEditor(recipe));
    name.textContent = recipe.name;
    count.textContent = 'Добавок: ' + recipe.ingredients.length;
    button.append(name, count);
    item.append(button);
    return item;
  });
  items.replaceChildren(...nodes);
  renderCalculation();
}

async function loadRecipes(preferredId) {
  const sequence = ++loadSequence;
  byId('load-error').hidden = true;
  try {
    const records = await request();
    if (sequence !== loadSequence) return false;
    recipes = records;
    loaded = true;
  } catch {
    if (sequence !== loadSequence) return false;
    byId('load-error').hidden = false;
  }
  renderRecipes(preferredId);
  return byId('load-error').hidden;
}

function setBusy(next) {
  busy = next;
  byId('editor-fields').disabled = next;
  syncEditorControls();
}

function syncEditorControls() {
  save.disabled = conflict || !canEdit;
  byId('delete-recipe').disabled = conflict || !canEdit;
  addIngredient.disabled = rows.childElementCount >= 100;
  for (const row of rows.children) {
    row.querySelector('button').disabled = rows.childElementCount === 1;
  }
}

function addRow({ name = '', gramsPerKg } = {}, focus = false) {
  const row = document.createElement('div');
  row.className = 'ingredient-row';
  const ingredient = document.createElement('input');
  ingredient.type = 'text';
  ingredient.required = true;
  ingredient.maxLength = 120;
  ingredient.value = name;
  ingredient.setAttribute('aria-label', 'Название добавки');
  const amount = document.createElement('input');
  amount.type = 'text';
  amount.inputMode = 'decimal';
  amount.required = true;
  amount.value = gramsPerKg === undefined ? '' : editNumberFormat.format(gramsPerKg);
  amount.setAttribute('aria-label', 'Норма добавки, граммов на килограмм');
  const remove = document.createElement('button');
  remove.className = 'button secondary';
  remove.type = 'button';
  remove.setAttribute('aria-label', 'Удалить строку добавки');
  remove.textContent = '×';
  remove.addEventListener('click', () => {
    const sibling = row.nextElementSibling ?? row.previousElementSibling;
    row.remove();
    dirty = true;
    syncEditorControls();
    sibling?.querySelector('input').focus();
  });
  row.append(ingredient, amount, remove);
  rows.append(row);
  if (focus) ingredient.focus();
}

function openEditor(recipe) {
  if (!canEdit || busy || (recipe && draft?.id === recipe.id)) return;
  if (dirty && !window.confirm('Закрыть черновик без сохранения?')) return;
  draft = recipe ? { id: recipe.id, version: recipe.version } : {};
  dirty = false;
  conflict = false;
  latest = null;
  resolveConflict.hidden = true;
  conflictPreview.hidden = true;
  editor.hidden = false;
  byId('editor-title').textContent = recipe ? 'Редактировать рецептуру' : 'Новая рецептура';
  byId('delete-recipe').hidden = !recipe;
  recipeName.value = recipe?.name ?? '';
  rows.replaceChildren();
  for (const ingredient of recipe?.ingredients ?? [{}]) addRow(ingredient);
  showMessage(byId('editor-error'));
  showMessage(byId('recipe-notice'));
  syncEditorControls();
  renderRecipes();
  recipeName.focus();
}

function closeEditor() {
  editor.hidden = true;
  draft = null;
  dirty = false;
  conflict = false;
  latest = null;
}

function editorFailure(error) {
  showMessage(byId('editor-error'), error instanceof TypeError
    ? 'Нет связи с сервером. Введённые данные сохранены в форме. Повторите попытку.'
    : error.message);
  if (error.status === 409) {
    conflict = true;
    resolveConflict.hidden = false;
    conflictPreview.hidden = true;
  }
  if (error.status === 401) updateAccess({ configured: editorConfigured, canEdit: false });
}

async function mutateDraft(method, payload) {
  if (!canEdit || busy || conflict) return;
  setBusy(true);
  showMessage(byId('editor-error'));
  try {
    const updated = await request(draft.id ? '/' + draft.id : '', method, { ...payload, version: draft.version });
    if (updated) {
      const current = recipes.findIndex(({ id }) => id === updated.id);
      if (current === -1) recipes.push(updated);
      else recipes[current] = updated;
    } else {
      recipes = recipes.filter(({ id }) => id !== draft.id);
    }
    closeEditor();
    showMessage(byId('recipe-notice'), updated ? 'Рецептура сохранена.' : 'Рецептура удалена.');
    await loadRecipes(updated?.id);
    byId('add-recipe').focus();
  } catch (error) {
    editorFailure(error);
  } finally {
    setBusy(false);
  }
}

select.addEventListener('change', renderCalculation);
massField.addEventListener('input', renderCalculation);
byId('retry-load').addEventListener('click', () => loadRecipes());
byId('editor-login').addEventListener('submit', async (event) => {
  event.preventDefault();
  const password = byId('editor-password');
  const submit = event.currentTarget.querySelector('button');
  submit.disabled = true;
  try {
    updateAccess(await request('', 'POST', { password: password.value }, '/api/editor'));
    password.value = '';
    showMessage(byId('access-notice'));
    showScreen();
    if (draft) save.focus();
    else byId('add-recipe').focus();
  } catch (error) {
    showMessage(byId('access-notice'), error instanceof TypeError ? 'Нет связи с сервером.' : error.message);
  } finally {
    submit.disabled = false;
  }
});
byId('editor-logout').addEventListener('click', async () => {
  if (busy || (dirty && !window.confirm('Выйти и закрыть черновик без сохранения?'))) return;
  setBusy(true);
  try {
    const status = await request('', 'DELETE', {}, '/api/editor');
    closeEditor();
    updateAccess(status);
    showMessage(byId('access-notice'));
    byId('editor-password').focus();
  } catch {
    showMessage(byId('access-notice'), 'Не удалось выйти. Повторите попытку.');
  } finally {
    setBusy(false);
  }
});
window.addEventListener('hashchange', showScreen);
byId('create-from-calc').addEventListener('click', () => { createOnNavigation = true; });
byId('add-recipe').addEventListener('click', () => openEditor());
form.addEventListener('input', () => { dirty = true; });
addIngredient.addEventListener('click', () => {
  addRow({}, true);
  dirty = true;
  syncEditorControls();
});
byId('cancel-edit').addEventListener('click', () => {
  if (dirty && !window.confirm('Закрыть черновик без сохранения?')) return;
  closeEditor();
  renderRecipes();
  byId('add-recipe').focus();
});
byId('delete-recipe').addEventListener('click', () => {
  const recipe = recipes.find(({ id }) => id === draft.id);
  if (window.confirm(`Удалить рецептуру «${recipe?.name ?? recipeName.value}»?`)) mutateDraft('DELETE');
});
form.addEventListener('submit', (event) => {
  event.preventDefault();
  const name = recipeName.value.trim();
  const ingredients = Array.from(rows.children, (row) => {
    const [label, amount] = row.querySelectorAll('input');
    return { name: label.value.trim(), gramsPerKg: parseDecimal(amount.value) };
  });
  const invalid = ingredients.findIndex((item) => !item.name || item.gramsPerKg === null);
  if (!name || invalid !== -1) {
    showMessage(byId('editor-error'), !name
      ? 'Введите название рецептуры.'
      : `Укажите название и положительную норму в строке ${invalid + 1}.`);
    const target = !name ? recipeName : rows.children[invalid].querySelectorAll('input')[ingredients[invalid].name ? 1 : 0];
    target.focus();
    return;
  }
  mutateDraft(draft.id ? 'PUT' : 'POST', { name, ingredients });
});
resolveConflict.addEventListener('click', async () => {
  setBusy(true);
  try {
    if (!await loadRecipes()) return;
    latest = recipes.find(({ id }) => id === draft.id);
    byId('conflict-detail').textContent = latest
      ? `Актуальная версия — «${latest.name}». ${latest.ingredients.map(({ name, gramsPerKg }) => `${name} — ${formatNumber(gramsPerKg)} г/кг`).join(', ')}.`
      : 'Рецептура удалена. Если оставить черновик, его можно сохранить как новую рецептуру.';
    conflictPreview.hidden = false;
    resolveConflict.hidden = true;
  } finally {
    setBusy(false);
    if (!conflictPreview.hidden) byId('keep-draft').focus();
  }
});
byId('keep-draft').addEventListener('click', () => {
  draft = latest ? { id: latest.id, version: latest.version } : {};
  byId('delete-recipe').hidden = !latest;
  if (!latest) byId('editor-title').textContent = 'Новая рецептура';
  conflict = false;
  conflictPreview.hidden = true;
  showMessage(byId('editor-error'), latest ? 'При сохранении ваш черновик заменит показанную версию.' : '');
  syncEditorControls();
  save.focus();
});

const copyrightYear = new Intl.DateTimeFormat('ru-RU', {
  year: 'numeric',
  timeZone: 'Asia/Novosibirsk',
}).format(new Date());
byId('copyright-year').textContent = copyrightYear;
byId('copyright-year').dateTime = copyrightYear;

showScreen();
loadRecipes();
request('', 'GET', undefined, '/api/editor').then((status) => {
  updateAccess(status);
  if (!status.configured) showMessage(byId('access-notice'), 'Редактирование пока не настроено.');
}).catch(() => showMessage(byId('access-notice'), 'Не удалось проверить доступ к редактированию. Обновите страницу.'));
