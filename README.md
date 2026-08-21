# Quotes & Invoices

Plain HTML/CSS/JS, no build step, no framework. A small Python backend persists
shared state in SQLite for clients, catalogue items, quotations and invoices.

## Running it

```
cd invoicing
python3 server.py
```

Then open `http://localhost:8000/index.html`. The SQLite database is created as
`invoicing.db` in this folder.

## What's here

- **Clients tab** — name, email, phone, address, tax ID.
- **Catalogue tab** — products/services with unit price, unit, and an
  optional per-item tax rate override (blank = use the default rate).
- **Quotations tab** — pick a client, add line items (from the catalogue or
  free-text), quantity × unit price with per-line tax, live subtotal/tax/total.
  **Convert** turns a quotation into an invoice in one click — the invoice
  keeps `quotationId` and the quotation keeps `invoiceId`, so the link is
  visible from either side, and a converted quotation locks (no further edits).
- **Invoices tab** — same line-item editor; can also be created directly
  without a quotation. Status is **Draft / Sent / Paid**, and the list/report
  automatically show **Overdue** instead of Sent once the due date has passed
  (the underlying stored status stays Sent until you mark it Paid — Overdue is
  computed, not a separate thing you set).
- **Ageing Report tab** — every unpaid, non-draft invoice, grouped by client,
  bucketed by days past due: Current, 1–30, 31–60, 61–90, 90+, with a total
  owed per client and a grand total row.
- **Settings tab** — company name/address/contact info shown on documents,
  currency symbol, default tax rate, default payment terms (days), and a
  read-only view of the sequential invoice/quotation counters per year.
- **PDF** — each quotation/invoice has a "PDF" action that renders a clean
  document (company header, bill-to, line items, totals, notes) into a hidden
  print-only area and calls the browser's native print dialog — choose "Save
  as PDF" there. No PDF library is vendored; this reuses what every browser
  already has.
- **Email (stretch)** — the invoice list's "Email" action opens a `mailto:`
  link pre-filled with the client's address, a subject, and a note. Browsers
  can't attach files from JavaScript, so you download the PDF first (via the
  PDF button) and attach it yourself in the compose window that opens.

## Numbering (stretch)

Quotations get `QUO-{year}-{seq}` and invoices get `INV-{year}-{seq}`,
assigned automatically the moment they're created, sequential per calendar
year, never reused even if the record is later deleted (the counter only
moves forward). See the Settings tab for the current counters.

## Known limitations

- **Basic local server** — the SQLite API is intended for a local assignment
  or demo deployment. Add authentication and HTTPS before exposing it publicly.
- **No authentication** — anyone with the browser can see and edit everything.
- **Email doesn't actually send or attach anything** — see above; it's a
  `mailto:` convenience link, not real delivery.
