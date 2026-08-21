// Quotes & Invoices — plain state -> render, persisted through the SQLite API.
// No frameworks or build step.
// PDF output is done via the browser's native print-to-PDF (window.print()),
// rendering a clean, hidden document into #print-root.

(function () {
  'use strict';

  const DEFAULT_STATE = {
    clients: [],
    catalogue: [],
    quotations: [],
    invoices: [],
    settings: {
      companyName: 'Your Company',
      companyEmail: '',
      companyPhone: '',
      companyAddress: '',
      currency: '$',
      defaultTaxRate: 0,
      paymentTermsDays: 14,
      quoteCounters: {},
      invoiceCounters: {}
    }
  };

  let state = structuredClone(DEFAULT_STATE);

  async function loadState() {
    const response = await fetch('/api/state');
    if (!response.ok) throw new Error('Unable to load invoicing data');
    const parsed = await response.json();
    state = {
      clients: parsed.clients || [],
      catalogue: parsed.catalogue || [],
      quotations: parsed.quotations || [],
      invoices: parsed.invoices || [],
      settings: Object.assign({}, DEFAULT_STATE.settings, parsed.settings || {})
    };
  }

  function saveState() {
    return fetch('/api/state', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(state)
    }).catch((error) => console.error('Unable to save invoicing data:', error));
  }

  // ---------- Helpers ----------

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function todayISO() {
    return new Date().toISOString().slice(0, 10);
  }

  function addDays(iso, days) {
    const d = new Date(iso + 'T00:00:00');
    d.setDate(d.getDate() + days);
    return d.toISOString().slice(0, 10);
  }

  function formatDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso + 'T00:00:00');
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function formatMoney(amount) {
    const n = Number(amount) || 0;
    return state.settings.currency + n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function escapeHTML(str) {
    return String(str == null ? '' : str).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function getClient(id) {
    return state.clients.find((c) => c.id === id);
  }

  function clientOptionsHTML(selectedId) {
    if (state.clients.length === 0) return '<option value="">No clients yet</option>';
    return '<option value="">Select client…</option>' + state.clients.map((c) =>
      `<option value="${c.id}" ${c.id === selectedId ? 'selected' : ''}>${escapeHTML(c.name)}</option>`
    ).join('');
  }

  function catalogueOptionsHTML(selectedId) {
    return '<option value="">Custom line…</option>' + state.catalogue.map((it) =>
      `<option value="${it.id}" ${it.id === selectedId ? 'selected' : ''}>${escapeHTML(it.name)}</option>`
    ).join('');
  }

  function computeItemTotal(item) {
    const line = (Number(item.qty) || 0) * (Number(item.unitPrice) || 0);
    return line;
  }

  function computeTotals(items) {
    let subtotal = 0;
    let taxTotal = 0;
    items.forEach((item) => {
      const line = computeItemTotal(item);
      const rate = Number(item.taxRate) || 0;
      subtotal += line;
      taxTotal += line * (rate / 100);
    });
    return { subtotal, taxTotal, total: subtotal + taxTotal };
  }

  function nextNumber(kind, dateISO) {
    const year = new Date(dateISO + 'T00:00:00').getFullYear();
    const bucket = kind === 'invoice' ? state.settings.invoiceCounters : state.settings.quoteCounters;
    const n = (bucket[year] || 0) + 1;
    bucket[year] = n;
    const prefix = kind === 'invoice' ? 'INV' : 'QUO';
    return `${prefix}-${year}-${String(n).padStart(4, '0')}`;
  }

  // ---------- Status helpers ----------

  function invoiceEffectiveStatus(inv) {
    if (inv.status === 'Sent' && inv.dueDate && inv.dueDate < todayISO()) return 'Overdue';
    return inv.status;
  }

  function badgeClass(status) {
    return status.toLowerCase();
  }

  function badgeHTML(status) {
    return `<span class="badge ${badgeClass(status)}">${escapeHTML(status)}</span>`;
  }

  // ---------- Modal ----------

  const overlay = document.getElementById('modal-overlay');
  const modalBox = document.getElementById('modal-box');

  function openModal(html, opts) {
    modalBox.className = 'modal-box' + (opts && opts.wide ? ' wide' : '');
    modalBox.innerHTML = html;
    overlay.hidden = false;
  }

  function closeModal() {
    overlay.hidden = true;
    modalBox.innerHTML = '';
  }

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeModal();
  });

  // ---------- Tabs ----------

  const tabsEl = document.getElementById('tabs');
  tabsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.tab-btn');
    if (!btn) return;
    switchView(btn.dataset.view);
  });

  function switchView(view) {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + view));
    renderAll();
    const target = document.getElementById('view-' + view);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ============================================================
  // DASHBOARD
  // ============================================================

  function renderDashboard() {
    const outstanding = state.invoices
      .filter((i) => invoiceEffectiveStatus(i) !== 'Paid' && i.status !== 'Draft')
      .reduce((sum, i) => sum + computeTotals(i.items).total, 0);
    const overdueCount = state.invoices.filter((i) => invoiceEffectiveStatus(i) === 'Overdue').length;
    const draftQuotes = state.quotations.filter((q) => q.status === 'Draft' || q.status === 'Sent').length;
    const paidThisYear = state.invoices
      .filter((i) => i.status === 'Paid' && i.date.slice(0, 4) === String(new Date().getFullYear()))
      .reduce((sum, i) => sum + computeTotals(i.items).total, 0);

    const tiles = [
      { label: 'Outstanding', value: formatMoney(outstanding) },
      { label: 'Overdue invoices', value: overdueCount },
      { label: 'Open quotations', value: draftQuotes },
      { label: 'Paid this year', value: formatMoney(paidThisYear) }
    ];
    document.getElementById('stat-tiles').innerHTML = tiles.map((t) =>
      `<div class="stat-tile"><div class="label">${t.label}</div><div class="value">${t.value}</div></div>`
    ).join('');

    const rows = [];
    state.quotations.forEach((q) => rows.push({
      type: 'Quotation', number: q.number, client: getClient(q.clientId), date: q.date,
      total: computeTotals(q.items).total, status: q.status
    }));
    state.invoices.forEach((i) => rows.push({
      type: 'Invoice', number: i.number, client: getClient(i.clientId), date: i.date,
      total: computeTotals(i.items).total, status: invoiceEffectiveStatus(i)
    }));
    rows.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    const top = rows.slice(0, 10);

    document.getElementById('recent-tbody').innerHTML = top.map((r) => `
      <tr>
        <td>${r.type}</td>
        <td>${escapeHTML(r.number)}</td>
        <td>${escapeHTML(r.client ? r.client.name : '—')}</td>
        <td>${formatDate(r.date)}</td>
        <td>${formatMoney(r.total)}</td>
        <td>${badgeHTML(r.status)}</td>
      </tr>
    `).join('');
    document.getElementById('recent-empty').hidden = top.length > 0;
  }

  // ============================================================
  // CLIENTS
  // ============================================================

  function renderClients() {
    const tbody = document.getElementById('clients-tbody');
    tbody.innerHTML = state.clients.map((c) => `
      <tr>
        <td>${escapeHTML(c.name)}</td>
        <td>${escapeHTML(c.email)}</td>
        <td>${escapeHTML(c.phone)}</td>
        <td>${escapeHTML(c.taxId)}</td>
        <td class="row-actions">
          <button class="btn-text" data-edit-client="${c.id}">Edit</button>
          <button class="btn-danger-text" data-delete-client="${c.id}">Delete</button>
        </td>
      </tr>
    `).join('');
    document.getElementById('clients-empty').hidden = state.clients.length > 0;
  }

  document.getElementById('new-client-btn').addEventListener('click', () => openClientModal());

  document.getElementById('clients-tbody').addEventListener('click', (e) => {
    const editId = e.target.dataset.editClient;
    const delId = e.target.dataset.deleteClient;
    if (editId) openClientModal(state.clients.find((c) => c.id === editId));
    if (delId) {
      const used = state.quotations.some((q) => q.clientId === delId) || state.invoices.some((i) => i.clientId === delId);
      if (used && !confirm('This client has quotations or invoices linked to them. Delete anyway? (records will show "Unknown client")')) return;
      if (!used && !confirm('Delete this client?')) return;
      state.clients = state.clients.filter((c) => c.id !== delId);
      saveState();
      renderAll();
    }
  });

  function openClientModal(client) {
    const isEdit = !!client;
    client = client || { id: uid(), name: '', email: '', phone: '', address: '', taxId: '', notes: '' };
    openModal(`
      <div class="modal-head">
        <h2>${isEdit ? 'Edit client' : 'New client'}</h2>
        <button class="modal-close" id="modal-close-btn">&times;</button>
      </div>
      <form id="client-form">
        <div class="field-group">
          <label class="field-1">Name<input type="text" id="cf-name" required value="${escapeHTML(client.name)}"></label>
          <label class="field-2">Email<input type="email" id="cf-email" value="${escapeHTML(client.email)}"></label>
          <label class="field-3">Phone<input type="text" id="cf-phone" value="${escapeHTML(client.phone)}"></label>
          <label class="field-4">Tax ID<input type="text" id="cf-taxid" value="${escapeHTML(client.taxId)}"></label>
        </div>
        <label class="field-5">Address<textarea id="cf-address" rows="2">${escapeHTML(client.address)}</textarea></label>
        <div class="modal-actions">
          <button type="button" class="btn-secondary" id="modal-cancel-btn">Cancel</button>
          <button type="submit" class="btn-primary">Save client</button>
        </div>
      </form>
    `);
    document.getElementById('modal-close-btn').addEventListener('click', closeModal);
    document.getElementById('modal-cancel-btn').addEventListener('click', closeModal);
    document.getElementById('client-form').addEventListener('submit', (e) => {
      e.preventDefault();
      client.name = document.getElementById('cf-name').value.trim();
      client.email = document.getElementById('cf-email').value.trim();
      client.phone = document.getElementById('cf-phone').value.trim();
      client.taxId = document.getElementById('cf-taxid').value.trim();
      client.address = document.getElementById('cf-address').value.trim();
      if (!isEdit) {
        client.createdAt = todayISO();
        state.clients.push(client);
      }
      saveState();
      closeModal();
      renderAll();
    });
  }

  // ============================================================
  // CATALOGUE
  // ============================================================

  function renderCatalogue() {
    const tbody = document.getElementById('catalogue-tbody');
    tbody.innerHTML = state.catalogue.map((it) => `
      <tr>
        <td>${escapeHTML(it.name)}</td>
        <td>${escapeHTML(it.description)}</td>
        <td>${formatMoney(it.unitPrice)}</td>
        <td>${escapeHTML(it.unit)}</td>
        <td>${it.taxRate == null ? 'default' : it.taxRate + '%'}</td>
        <td class="row-actions">
          <button class="btn-text" data-edit-item="${it.id}">Edit</button>
          <button class="btn-danger-text" data-delete-item="${it.id}">Delete</button>
        </td>
      </tr>
    `).join('');
    document.getElementById('catalogue-empty').hidden = state.catalogue.length > 0;
  }

  document.getElementById('new-item-btn').addEventListener('click', () => openCatalogueModal());

  document.getElementById('catalogue-tbody').addEventListener('click', (e) => {
    const editId = e.target.dataset.editItem;
    const delId = e.target.dataset.deleteItem;
    if (editId) openCatalogueModal(state.catalogue.find((i) => i.id === editId));
    if (delId) {
      if (!confirm('Delete this catalogue item? Existing quotations/invoices keep their own copy of the line.')) return;
      state.catalogue = state.catalogue.filter((i) => i.id !== delId);
      saveState();
      renderAll();
    }
  });

  function openCatalogueModal(item) {
    const isEdit = !!item;
    item = item || { id: uid(), name: '', description: '', unitPrice: 0, unit: 'unit', taxRate: null };
    openModal(`
      <div class="modal-head">
        <h2>${isEdit ? 'Edit item' : 'New catalogue item'}</h2>
        <button class="modal-close" id="modal-close-btn">&times;</button>
      </div>
      <form id="item-form">
        <div class="field-group">
          <label class="field-1">Name<input type="text" id="if-name" required value="${escapeHTML(item.name)}"></label>
          <label class="field-2">Unit price<input type="number" id="if-price" min="0" step="0.01" required value="${item.unitPrice}"></label>
          <label class="field-3">Unit<input type="text" id="if-unit" placeholder="hour, pcs, kg…" value="${escapeHTML(item.unit)}"></label>
          <label class="field-4">Tax % (blank = default)<input type="number" id="if-tax" min="0" step="0.01" value="${item.taxRate == null ? '' : item.taxRate}"></label>
        </div>
        <label class="field-5">Description<textarea id="if-desc" rows="2">${escapeHTML(item.description)}</textarea></label>
        <div class="modal-actions">
          <button type="button" class="btn-secondary" id="modal-cancel-btn">Cancel</button>
          <button type="submit" class="btn-primary">Save item</button>
        </div>
      </form>
    `);
    document.getElementById('modal-close-btn').addEventListener('click', closeModal);
    document.getElementById('modal-cancel-btn').addEventListener('click', closeModal);
    document.getElementById('item-form').addEventListener('submit', (e) => {
      e.preventDefault();
      item.name = document.getElementById('if-name').value.trim();
      item.unitPrice = Number(document.getElementById('if-price').value) || 0;
      item.unit = document.getElementById('if-unit').value.trim() || 'unit';
      const taxVal = document.getElementById('if-tax').value;
      item.taxRate = taxVal === '' ? null : Number(taxVal);
      item.description = document.getElementById('if-desc').value.trim();
      if (!isEdit) state.catalogue.push(item);
      saveState();
      closeModal();
      renderAll();
    });
  }

  // ============================================================
  // LINE ITEM EDITOR (shared by quotations & invoices)
  // ============================================================

  let editingItems = [];

  function blankLineItem() {
    return { id: uid(), catalogueId: '', description: '', qty: 1, unitPrice: 0, taxRate: state.settings.defaultTaxRate };
  }

  function renderItemsEditor() {
    const wrap = document.getElementById('items-editor-body');
    if (!wrap) return;
    wrap.innerHTML = editingItems.map((item, idx) => `
      <tr data-row="${idx}">
        <td class="col-desc">
          <select class="row-catalogue">${catalogueOptionsHTML(item.catalogueId)}</select>
          <input type="text" class="row-desc" placeholder="Description" value="${escapeHTML(item.description)}" style="margin-top:4px;">
        </td>
        <td class="col-num"><input type="number" class="row-qty" min="0" max="99999" step="1" value="${item.qty}"></td>
        <td class="col-num"><input type="number" class="row-price" min="0" step="0.01" value="${item.unitPrice}"></td>
        <td class="col-num"><input type="number" class="row-tax" min="0" step="0.01" value="${item.taxRate}"></td>
        <td class="col-total">${formatMoney(computeItemTotal(item))}</td>
        <td class="col-remove"><button type="button" class="btn-danger-text row-remove">&times;</button></td>
      </tr>
    `).join('');

    const totals = computeTotals(editingItems);
    document.getElementById('items-editor-totals').innerHTML = `
      <div class="totals-row"><span class="totals-label">Subtotal</span><span class="totals-value">${formatMoney(totals.subtotal)}</span></div>
      <div class="totals-row"><span class="totals-label">Tax</span><span class="totals-value">${formatMoney(totals.taxTotal)}</span></div>
      <div class="totals-row totals-grand"><span class="totals-label">Total</span><span class="totals-value">${formatMoney(totals.total)}</span></div>
    `;
  }

  function itemsEditorHTML() {
    return `
      <div class="items-table-wrap">
        <table class="items-table">
          <colgroup>
            <col class="col-desc"><col class="col-num"><col class="col-num"><col class="col-num"><col class="col-total"><col class="col-remove">
          </colgroup>
          <thead><tr><th>Item</th><th>Qty</th><th>Unit price</th><th>Tax %</th><th>Total</th><th></th></tr></thead>
          <tbody id="items-editor-body"></tbody>
        </table>
      </div>
      <button type="button" class="btn-secondary" id="add-row-btn">+ Add line</button>
      <div class="totals-block" id="items-editor-totals"></div>
    `;
  }

  function wireItemsEditor(container) {
    container.querySelector('#add-row-btn').addEventListener('click', () => {
      editingItems.push(blankLineItem());
      renderItemsEditor();
    });
    const body = container.querySelector('#items-editor-body');
    body.addEventListener('change', (e) => {
      const row = e.target.closest('tr');
      if (!row) return;
      const idx = Number(row.dataset.row);
      const item = editingItems[idx];
      if (e.target.classList.contains('row-catalogue')) {
        const cat = state.catalogue.find((c) => c.id === e.target.value);
        item.catalogueId = e.target.value;
        if (cat) {
          item.description = cat.name + (cat.description ? ' — ' + cat.description : '');
          item.unitPrice = cat.unitPrice;
          item.taxRate = cat.taxRate == null ? state.settings.defaultTaxRate : cat.taxRate;
        }
        renderItemsEditor();
        return;
      }
      if (e.target.classList.contains('row-desc')) item.description = e.target.value;
      if (e.target.classList.contains('row-qty')) item.qty = Math.min(99999, Math.max(0, Number(e.target.value) || 0));
      if (e.target.classList.contains('row-price')) item.unitPrice = Number(e.target.value) || 0;
      if (e.target.classList.contains('row-tax')) item.taxRate = Number(e.target.value) || 0;
      renderItemsEditor();
    });
    body.addEventListener('click', (e) => {
      if (e.target.classList.contains('row-remove')) {
        const row = e.target.closest('tr');
        const idx = Number(row.dataset.row);
        editingItems.splice(idx, 1);
        renderItemsEditor();
      }
    });
  }

  // ============================================================
  // QUOTATIONS
  // ============================================================

  function renderQuotations() {
    const tbody = document.getElementById('quotations-tbody');
    const rows = state.quotations.slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    tbody.innerHTML = rows.map((q) => {
      const client = getClient(q.clientId);
      const total = computeTotals(q.items).total;
      const canConvert = q.status !== 'Converted';
      return `
      <tr>
        <td>${escapeHTML(q.number)}</td>
        <td>${escapeHTML(client ? client.name : 'Unknown client')}</td>
        <td>${formatDate(q.date)}</td>
        <td>${formatMoney(total)}</td>
        <td>${badgeHTML(q.status)}</td>
        <td class="row-actions">
          <button class="btn-text" data-view-quote="${q.id}">View</button>
          ${q.status !== 'Converted' ? `<button class="btn-text" data-edit-quote="${q.id}">Edit</button>` : ''}
          ${canConvert ? `<button class="btn-text" data-convert-quote="${q.id}">Convert</button>` : ''}
          <button class="btn-text" data-pdf-quote="${q.id}">PDF</button>
          <button class="btn-danger-text" data-delete-quote="${q.id}">Delete</button>
        </td>
      </tr>`;
    }).join('');
    document.getElementById('quotations-empty').hidden = rows.length > 0;
  }

  document.getElementById('new-quotation-btn').addEventListener('click', () => openQuotationModal());

  document.getElementById('quotations-tbody').addEventListener('click', (e) => {
    const t = e.target;
    if (t.dataset.editQuote) openQuotationModal(state.quotations.find((q) => q.id === t.dataset.editQuote));
    if (t.dataset.viewQuote) openDocumentPreview('quotation', state.quotations.find((q) => q.id === t.dataset.viewQuote));
    if (t.dataset.pdfQuote) printDocument('quotation', state.quotations.find((q) => q.id === t.dataset.pdfQuote));
    if (t.dataset.convertQuote) convertQuoteToInvoice(t.dataset.convertQuote);
    if (t.dataset.deleteQuote) {
      if (!confirm('Delete this quotation?')) return;
      state.quotations = state.quotations.filter((q) => q.id !== t.dataset.deleteQuote);
      saveState();
      renderAll();
    }
  });

  function openQuotationModal(quotation) {
    const isEdit = !!quotation;
    quotation = quotation || {
      id: uid(), number: null, clientId: '', date: todayISO(),
      expiryDate: addDays(todayISO(), 30), items: [], notes: '', status: 'Draft', invoiceId: null
    };
    editingItems = quotation.items.length ? quotation.items.map((i) => Object.assign({}, i)) : [blankLineItem()];

    openModal(`
      <div class="modal-head">
        <h2>${isEdit ? 'Edit quotation ' + escapeHTML(quotation.number || '') : 'New quotation'}</h2>
        <button class="modal-close" id="modal-close-btn">&times;</button>
      </div>
      <form id="quote-form">
        <div class="field-group">
          <label class="field-1">Client
            <select id="qf-client" required>${clientOptionsHTML(quotation.clientId)}</select>
          </label>
          <label class="field-2">Date<input type="date" id="qf-date" required value="${quotation.date}"></label>
          <label class="field-3">Valid until<input type="date" id="qf-expiry" value="${quotation.expiryDate || ''}"></label>
          <label class="field-4">Status
            <select id="qf-status">
              ${['Draft', 'Sent', 'Accepted'].map((s) => `<option value="${s}" ${s === quotation.status ? 'selected' : ''}>${s}</option>`).join('')}
            </select>
          </label>
        </div>
        ${itemsEditorHTML()}
        <label class="field-5" style="margin-top:10px;">Notes<textarea id="qf-notes" rows="2">${escapeHTML(quotation.notes)}</textarea></label>
        <div class="modal-actions">
          <button type="button" class="btn-secondary" id="modal-cancel-btn">Cancel</button>
          <button type="submit" class="btn-primary">Save quotation</button>
        </div>
      </form>
    `, { wide: true });

    wireItemsEditor(modalBox);
    renderItemsEditor();

    document.getElementById('modal-close-btn').addEventListener('click', closeModal);
    document.getElementById('modal-cancel-btn').addEventListener('click', closeModal);
    document.getElementById('quote-form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (state.clients.length === 0) { alert('Add a client first.'); return; }
      const items = editingItems.filter((i) => i.description.trim() !== '');
      if (items.length === 0) { alert('Add at least one line item.'); return; }
      quotation.clientId = document.getElementById('qf-client').value;
      quotation.date = document.getElementById('qf-date').value;
      quotation.expiryDate = document.getElementById('qf-expiry').value;
      quotation.status = document.getElementById('qf-status').value;
      quotation.notes = document.getElementById('qf-notes').value.trim();
      quotation.items = items;
      if (!isEdit) {
        quotation.number = nextNumber('quotation', quotation.date);
        quotation.invoiceId = null;
        state.quotations.push(quotation);
      }
      saveState();
      closeModal();
      renderAll();
    });
  }

  function convertQuoteToInvoice(quoteId) {
    const quote = state.quotations.find((q) => q.id === quoteId);
    if (!quote) return;
    if (quote.status === 'Converted') { alert('Already converted.'); return; }
    if (!confirm(`Convert ${quote.number} into a new invoice?`)) return;
    const date = todayISO();
    const invoice = {
      id: uid(),
      number: nextNumber('invoice', date),
      quotationId: quote.id,
      clientId: quote.clientId,
      date,
      dueDate: addDays(date, state.settings.paymentTermsDays),
      items: quote.items.map((i) => Object.assign({}, i)),
      notes: quote.notes,
      status: 'Draft',
      createdAt: date
    };
    state.invoices.push(invoice);
    quote.status = 'Converted';
    quote.invoiceId = invoice.id;
    saveState();
    renderAll();
    switchView('invoices');
    openInvoiceModal(invoice);
  }

  // ============================================================
  // INVOICES
  // ============================================================

  function renderInvoices() {
    const tbody = document.getElementById('invoices-tbody');
    const rows = state.invoices.slice().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    tbody.innerHTML = rows.map((inv) => {
      const client = getClient(inv.clientId);
      const total = computeTotals(inv.items).total;
      const status = invoiceEffectiveStatus(inv);
      return `
      <tr>
        <td>${escapeHTML(inv.number)}</td>
        <td>${escapeHTML(client ? client.name : 'Unknown client')}</td>
        <td>${formatDate(inv.date)}</td>
        <td>${formatDate(inv.dueDate)}</td>
        <td>${formatMoney(total)}</td>
        <td>${badgeHTML(status)}</td>
        <td class="row-actions">
          <button class="btn-text" data-view-inv="${inv.id}">View</button>
          <button class="btn-text" data-edit-inv="${inv.id}">Edit</button>
          ${inv.status === 'Draft' ? `<button class="btn-text" data-mark-inv="${inv.id}" data-status="Sent">Mark sent</button>` : ''}
          ${inv.status !== 'Paid' ? `<button class="btn-text" data-mark-inv="${inv.id}" data-status="Paid">Mark paid</button>` : ''}
          <button class="btn-text" data-pdf-inv="${inv.id}">PDF</button>
          <button class="btn-text" data-email-inv="${inv.id}">Email</button>
          <button class="btn-danger-text" data-delete-inv="${inv.id}">Delete</button>
        </td>
      </tr>`;
    }).join('');
    document.getElementById('invoices-empty').hidden = rows.length > 0;
  }

  document.getElementById('new-invoice-btn').addEventListener('click', () => openInvoiceModal());

  document.getElementById('invoices-tbody').addEventListener('click', (e) => {
    const t = e.target;
    if (t.dataset.editInv) openInvoiceModal(state.invoices.find((i) => i.id === t.dataset.editInv));
    if (t.dataset.viewInv) openDocumentPreview('invoice', state.invoices.find((i) => i.id === t.dataset.viewInv));
    if (t.dataset.pdfInv) printDocument('invoice', state.invoices.find((i) => i.id === t.dataset.pdfInv));
    if (t.dataset.emailInv) emailInvoice(state.invoices.find((i) => i.id === t.dataset.emailInv));
    if (t.dataset.markInv) {
      const inv = state.invoices.find((i) => i.id === t.dataset.markInv);
      inv.status = t.dataset.status;
      if (inv.status === 'Paid') inv.paidDate = todayISO();
      saveState();
      renderAll();
    }
    if (t.dataset.deleteInv) {
      if (!confirm('Delete this invoice? (linked quotation will be unlinked)')) return;
      const inv = state.invoices.find((i) => i.id === t.dataset.deleteInv);
      if (inv && inv.quotationId) {
        const q = state.quotations.find((q) => q.id === inv.quotationId);
        if (q) { q.status = 'Accepted'; q.invoiceId = null; }
      }
      state.invoices = state.invoices.filter((i) => i.id !== t.dataset.deleteInv);
      saveState();
      renderAll();
    }
  });

  function openInvoiceModal(invoice) {
    const isEdit = !!invoice;
    invoice = invoice || {
      id: uid(), number: null, quotationId: null, clientId: '', date: todayISO(),
      dueDate: addDays(todayISO(), state.settings.paymentTermsDays), items: [], notes: '', status: 'Draft', createdAt: todayISO()
    };
    editingItems = invoice.items.length ? invoice.items.map((i) => Object.assign({}, i)) : [blankLineItem()];

    openModal(`
      <div class="modal-head">
        <h2>${isEdit ? 'Edit invoice ' + escapeHTML(invoice.number || '') : 'New invoice'}</h2>
        <button class="modal-close" id="modal-close-btn">&times;</button>
      </div>
      ${invoice.quotationId ? `<p class="hint">Linked to quotation ${escapeHTML((state.quotations.find(q=>q.id===invoice.quotationId)||{}).number || '')}</p>` : ''}
      <form id="invoice-form">
        <div class="field-group">
          <label class="field-1">Client
            <select id="if-client" required>${clientOptionsHTML(invoice.clientId)}</select>
          </label>
          <label class="field-2">Date<input type="date" id="if-date" required value="${invoice.date}"></label>
          <label class="field-3">Due date<input type="date" id="if-due" required value="${invoice.dueDate}"></label>
          <label class="field-4">Status
            <select id="if-status">
              ${['Draft', 'Sent', 'Paid'].map((s) => `<option value="${s}" ${s === invoice.status ? 'selected' : ''}>${s}</option>`).join('')}
            </select>
          </label>
        </div>
        ${itemsEditorHTML()}
        <label class="field-5" style="margin-top:10px;">Notes<textarea id="if-notes" rows="2">${escapeHTML(invoice.notes)}</textarea></label>
        <div class="modal-actions">
          <button type="button" class="btn-secondary" id="modal-cancel-btn">Cancel</button>
          <button type="submit" class="btn-primary">Save invoice</button>
        </div>
      </form>
    `, { wide: true });

    wireItemsEditor(modalBox);
    renderItemsEditor();

    document.getElementById('modal-close-btn').addEventListener('click', closeModal);
    document.getElementById('modal-cancel-btn').addEventListener('click', closeModal);
    document.getElementById('invoice-form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (state.clients.length === 0) { alert('Add a client first.'); return; }
      const items = editingItems.filter((i) => i.description.trim() !== '');
      if (items.length === 0) { alert('Add at least one line item.'); return; }
      const wasPaid = invoice.status === 'Paid';
      invoice.clientId = document.getElementById('if-client').value;
      invoice.date = document.getElementById('if-date').value;
      invoice.dueDate = document.getElementById('if-due').value;
      invoice.status = document.getElementById('if-status').value;
      invoice.notes = document.getElementById('if-notes').value.trim();
      invoice.items = items;
      if (invoice.status === 'Paid' && !wasPaid) invoice.paidDate = todayISO();
      if (!isEdit) {
        invoice.number = nextNumber('invoice', invoice.date);
        state.invoices.push(invoice);
      }
      saveState();
      closeModal();
      renderAll();
    });
  }

  function emailInvoice(invoice) {
    if (!invoice) return;
    const client = getClient(invoice.clientId);
    if (!client || !client.email) { alert('This client has no email address on file.'); return; }
    const total = computeTotals(invoice.items).total;
    const subject = `Invoice ${invoice.number} from ${state.settings.companyName}`;
    const body = `Hi ${client.name},\n\nPlease find invoice ${invoice.number} for ${formatMoney(total)}, due ${formatDate(invoice.dueDate)}.\n\n` +
      `This link opens your email client with the message pre-filled — download the PDF first (the "PDF" button) and attach it manually, since browsers can't attach files automatically.\n\n` +
      `Thank you,\n${state.settings.companyName}`;
    window.location.href = `mailto:${encodeURIComponent(client.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  }

  // ============================================================
  // AGEING REPORT
  // ============================================================

  function renderAgeing() {
    const buckets = { current: 0, b1: 0, b2: 0, b3: 0, b4: 0 };
    const byClient = new Map();

    state.invoices.forEach((inv) => {
      const status = invoiceEffectiveStatus(inv);
      if (status === 'Paid' || inv.status === 'Draft') return;
      const total = computeTotals(inv.items).total;
      const daysPastDue = Math.floor((new Date(todayISO()) - new Date(inv.dueDate)) / 86400000);
      const client = getClient(inv.clientId);
      const name = client ? client.name : 'Unknown client';
      if (!byClient.has(name)) byClient.set(name, { current: 0, b1: 0, b2: 0, b3: 0, b4: 0, total: 0 });
      const row = byClient.get(name);
      let key;
      if (daysPastDue <= 0) key = 'current';
      else if (daysPastDue <= 30) key = 'b1';
      else if (daysPastDue <= 60) key = 'b2';
      else if (daysPastDue <= 90) key = 'b3';
      else key = 'b4';
      row[key] += total;
      row.total += total;
      buckets[key] += total;
    });

    const tbody = document.getElementById('ageing-tbody');
    const names = Array.from(byClient.keys()).sort();
    tbody.innerHTML = names.map((name) => {
      const r = byClient.get(name);
      return `<tr>
        <td>${escapeHTML(name)}</td>
        <td>${formatMoney(r.current)}</td>
        <td>${formatMoney(r.b1)}</td>
        <td>${formatMoney(r.b2)}</td>
        <td>${formatMoney(r.b3)}</td>
        <td>${formatMoney(r.b4)}</td>
        <td>${formatMoney(r.total)}</td>
      </tr>`;
    }).join('');

    const grandTotal = buckets.current + buckets.b1 + buckets.b2 + buckets.b3 + buckets.b4;
    document.getElementById('ageing-tfoot').innerHTML = names.length ? `
      <tr>
        <td>Total</td>
        <td>${formatMoney(buckets.current)}</td>
        <td>${formatMoney(buckets.b1)}</td>
        <td>${formatMoney(buckets.b2)}</td>
        <td>${formatMoney(buckets.b3)}</td>
        <td>${formatMoney(buckets.b4)}</td>
        <td>${formatMoney(grandTotal)}</td>
      </tr>` : '';

    document.getElementById('ageing-empty').hidden = names.length > 0;
  }

  // ============================================================
  // SETTINGS
  // ============================================================

  function renderSettings() {
    const s = state.settings;
    document.getElementById('set-company-name').value = s.companyName;
    document.getElementById('set-company-email').value = s.companyEmail;
    document.getElementById('set-company-phone').value = s.companyPhone;
    document.getElementById('set-currency').value = s.currency;
    document.getElementById('set-tax-rate').value = s.defaultTaxRate;
    document.getElementById('set-payment-terms').value = s.paymentTermsDays;
    document.getElementById('set-company-address').value = s.companyAddress;

    const years = new Set([...Object.keys(s.quoteCounters), ...Object.keys(s.invoiceCounters)]);
    if (years.size === 0) years.add(String(new Date().getFullYear()));
    const rows = Array.from(years).sort().map((y) => `
      <div class="status-row">
        <span class="status-name">${y}</span>
        <span class="status-detail">Quotes: ${s.quoteCounters[y] || 0} · Invoices: ${s.invoiceCounters[y] || 0}</span>
      </div>
    `).join('');
    document.getElementById('counters-block').innerHTML = rows;
  }

  document.getElementById('settings-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const s = state.settings;
    s.companyName = document.getElementById('set-company-name').value.trim() || 'Your Company';
    s.companyEmail = document.getElementById('set-company-email').value.trim();
    s.companyPhone = document.getElementById('set-company-phone').value.trim();
    s.currency = document.getElementById('set-currency').value.trim() || '$';
    s.defaultTaxRate = Number(document.getElementById('set-tax-rate').value) || 0;
    s.paymentTermsDays = Number(document.getElementById('set-payment-terms').value) || 0;
    s.companyAddress = document.getElementById('set-company-address').value.trim();
    saveState();
    renderAll();
    alert('Settings saved.');
  });

  // ============================================================
  // DOCUMENT RENDER (quotation / invoice) — shared preview & print
  // ============================================================

  function renderDocumentHTML(type, entity) {
    const client = getClient(entity.clientId);
    const totals = computeTotals(entity.items);
    const s = state.settings;
    const isInvoice = type === 'invoice';
    const title = isInvoice ? 'INVOICE' : 'QUOTATION';
    const status = isInvoice ? invoiceEffectiveStatus(entity) : entity.status;

    return `
      <div class="doc">
        <div class="doc-head">
          <div>
            <h2>${title}</h2>
            <div class="doc-company">${escapeHTML(s.companyName)}${s.companyAddress ? '\n' + escapeHTML(s.companyAddress) : ''}${s.companyEmail ? '\n' + escapeHTML(s.companyEmail) : ''}${s.companyPhone ? '\n' + escapeHTML(s.companyPhone) : ''}</div>
          </div>
          <div class="doc-meta">
            <div class="doc-number">${escapeHTML(entity.number || 'DRAFT')}</div>
            <div>Date: ${formatDate(entity.date)}</div>
            <div>${isInvoice ? 'Due: ' + formatDate(entity.dueDate) : 'Valid until: ' + formatDate(entity.expiryDate)}</div>
            <div>Status: ${escapeHTML(status)}</div>
          </div>
        </div>
        <div class="doc-parties">
          <div>
            <h3>Bill to</h3>
            <div>${client ? escapeHTML(client.name) : 'Unknown client'}${client && client.address ? '<br>' + escapeHTML(client.address).replace(/\n/g, '<br>') : ''}${client && client.email ? '<br>' + escapeHTML(client.email) : ''}${client && client.taxId ? '<br>Tax ID: ' + escapeHTML(client.taxId) : ''}</div>
          </div>
        </div>
        <table>
          <thead><tr><th>Description</th><th class="num">Qty</th><th class="num">Unit price</th><th class="num">Tax</th><th class="num">Line total</th></tr></thead>
          <tbody>
            ${entity.items.map((i) => `
              <tr>
                <td>${escapeHTML(i.description)}</td>
                <td class="num">${i.qty}</td>
                <td class="num">${formatMoney(i.unitPrice)}</td>
                <td class="num">${Number(i.taxRate) || 0}%</td>
                <td class="num">${formatMoney(computeItemTotal(i))}</td>
              </tr>`).join('')}
          </tbody>
        </table>
        <div class="doc-totals">
          <table>
            <tr><td>Subtotal</td><td class="num">${formatMoney(totals.subtotal)}</td></tr>
            <tr><td>Tax</td><td class="num">${formatMoney(totals.taxTotal)}</td></tr>
            <tr class="grand"><td>Total</td><td class="num">${formatMoney(totals.total)}</td></tr>
          </table>
        </div>
        ${entity.notes ? `<div class="doc-notes">${escapeHTML(entity.notes)}</div>` : ''}
        <div class="doc-footer">Generated with Quotes &amp; Invoices — ${formatDate(todayISO())}</div>
      </div>
    `;
  }

  function openDocumentPreview(type, entity) {
    if (!entity) return;
    openModal(`
      <div class="modal-head">
        <h2>Preview</h2>
        <button class="modal-close" id="modal-close-btn">&times;</button>
      </div>
      ${renderDocumentHTML(type, entity)}
      <div class="modal-actions">
        <button type="button" class="btn-secondary" id="modal-cancel-btn">Close</button>
        <button type="button" class="btn-primary" id="modal-print-btn">Download PDF</button>
      </div>
    `, { wide: true });
    document.getElementById('modal-close-btn').addEventListener('click', closeModal);
    document.getElementById('modal-cancel-btn').addEventListener('click', closeModal);
    document.getElementById('modal-print-btn').addEventListener('click', () => printDocument(type, entity));
  }

  function printDocument(type, entity) {
    if (!entity) return;
    document.getElementById('print-root').innerHTML = renderDocumentHTML(type, entity);
    window.print();
  }

  // ============================================================
  // GLOBAL RENDER
  // ============================================================

  function renderAll() {
    renderDashboard();
    renderClients();
    renderCatalogue();
    renderQuotations();
    renderInvoices();
    renderAgeing();
    renderSettings();
  }

  loadState().then(renderAll).catch((error) => {
    document.querySelector('main').insertAdjacentHTML('afterbegin', `<p class="hint">${escapeHTML(error.message)}. Start server.py to connect to SQLite.</p>`);
  });
})();
