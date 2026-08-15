const STORAGE_KEY = "todo-items";

const form = document.getElementById("add-form");
const input = document.getElementById("new-item-input");
const list = document.getElementById("item-list");
const emptyState = document.getElementById("empty-state");
const itemCount = document.getElementById("item-count");
const clearCompletedBtn = document.getElementById("clear-completed");

/** @type {{id: string, text: string, completed: boolean}[]} */
let items = loadItems();

function loadItems() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveItems() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch (err) {
    console.error("Failed to save to-do items:", err);
    alert("Your change couldn't be saved (storage may be full or unavailable). It may be lost on reload.");
  }
}

function addItem(text) {
  const trimmed = text.trim();
  if (!trimmed) return;
  items.push({ id: crypto.randomUUID(), text: trimmed, completed: false });
  saveItems();
  render();
}

function updateItem(id, changes) {
  items = items.map((item) => (item.id === id ? { ...item, ...changes } : item));
  saveItems();
  render();
}

function deleteItem(id) {
  items = items.filter((item) => item.id !== id);
  saveItems();
  render();
}

function clearCompleted() {
  items = items.filter((item) => !item.completed);
  saveItems();
  render();
}

function render() {
  list.innerHTML = "";

  for (const item of items) {
    const li = document.createElement("li");
    li.className = "item" + (item.completed ? " completed" : "");
    li.dataset.id = item.id;

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = item.completed;
    checkbox.addEventListener("change", () => {
      updateItem(item.id, { completed: checkbox.checked });
    });

    const text = document.createElement("span");
    text.className = "item-text";
    text.textContent = item.text;
    text.title = "Click to edit";
    text.addEventListener("click", () => startEditing(li, item));

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "delete-btn";
    deleteBtn.type = "button";
    deleteBtn.textContent = "✕";
    deleteBtn.setAttribute("aria-label", "Delete task");
    deleteBtn.addEventListener("click", () => deleteItem(item.id));

    li.append(checkbox, text, deleteBtn);
    list.appendChild(li);
  }

  emptyState.hidden = items.length !== 0;

  const remaining = items.filter((i) => !i.completed).length;
  itemCount.textContent = `${remaining} of ${items.length} remaining`;
}

function startEditing(li, item) {
  const existingInput = li.querySelector(".edit-input");
  if (existingInput) return;

  const textEl = li.querySelector(".item-text");
  const editInput = document.createElement("input");
  editInput.type = "text";
  editInput.className = "edit-input";
  editInput.value = item.text;

  li.replaceChild(editInput, textEl);
  editInput.focus();
  editInput.select();

  let settled = false;

  const commit = () => {
    if (settled) return;
    settled = true;
    const newText = editInput.value.trim();
    if (newText && newText !== item.text) {
      updateItem(item.id, { text: newText });
    } else {
      render();
    }
  };

  const cancel = () => {
    if (settled) return;
    settled = true;
    render();
  };

  editInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") commit();
    if (e.key === "Escape") cancel();
  });
  editInput.addEventListener("blur", () => {
    // Deferred: if focus is leaving because the user clicked another row's
    // checkbox/text/delete button, that click hasn't been dispatched yet.
    // Committing synchronously here would rebuild the whole list right now
    // and detach the element the click is about to target, swallowing it.
    // Deferring to a new task lets the pending click land first.
    setTimeout(commit, 0);
  });
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  addItem(input.value);
  input.value = "";
  input.focus();
});

clearCompletedBtn.addEventListener("click", clearCompleted);

render();
